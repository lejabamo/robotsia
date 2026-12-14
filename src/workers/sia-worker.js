/**
 * Worker: Carga en SIA Observa (Puente Controlado V1–V2 con Gate Fail-Closed)
 *
 * Garantías AGENT-01.5:
 * - Cero búsquedas por nombre de archivo (eliminados 'Supervisor', 'Contratista', 'Pago', includes/regex).
 * - Consume EXCLUSIVAMENTE la selección activa persistida en SqliteExpedienteRepository.
 * - Aplica Gate Fail-Closed de 10 controles (existencia, contrato, cuenta, snapshot no obsoleto,
 *   completitud, conflictos, alertas, autorización humana explícita, integridad/SHA-256 en disco, tamaño).
 * - Bloqueos funcionales no generan reintentos infinitos ni llamadas al adaptador SIA.
 * - Impide llamadas externas reales en modo aislado/pruebas.
 */
const path = require('path');
const { cargarDocumentosSIA } = require('../playwright/sia-upload');
const database = require('../config/database');
const queueManager = require('../queues/queue-manager');
const { evaluateSiaAccess } = require('../config/integration-controls');
const {
  evaluarGateCargaSia,
  createSharedRepositoryFromDatabaseModule,
  parseCuentaSolicitada,
  assertExternalAccessPolicy,
  OPERATIONAL_STATUS
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');

async function procesarCargaSIA(job, deps = {}) {
  const {
    solicitudId,
    contrato,
    expedienteId = null,
    numeroCuentaSolicitada = null,
    versionConcurrencia = null,
    snapshotHash = null
  } = job.data;

  const solicitudesRepo = deps.solicitudes || database.solicitudes;
  const auditoriaRepo = deps.auditoria || database.auditoria;
  const transicionarFn = deps.transicionar || queueManager.transicionar;
  const uploadsAdapter = deps.cargarDocumentosSIA || null;
  const downloadsRoot = deps.downloadsRoot || path.resolve(__dirname, '../../downloads');
  const expedienteRepository = deps.expedienteRepository
    || createSharedRepositoryFromDatabaseModule(database);

  await transicionarFn(solicitudId, 'cargando_sia');

  const solicitud = solicitudesRepo.obtener(solicitudId);
  const cuentaObjetivo = parseCuentaSolicitada(
    numeroCuentaSolicitada ?? solicitud?.numero_pago ?? null
  );

  // 1. Ejecutar Gate Fail-Closed sobre el expediente persistido (única fuente de verdad)
  const gate = await evaluarGateCargaSia({
    solicitudId,
    codigoContrato: contrato || solicitud?.contrato,
    numeroCuentaSolicitada: cuentaObjetivo,
    expedienteId,
    expectedVersion: versionConcurrencia,
    expectedSnapshotHash: snapshotHash,
    allowedRootDir: downloadsRoot,
    maxSizeBytes: deps.maxSizeBytes,
    repository: expedienteRepository,
    autorizacionPrueba: deps.autorizacionPrueba || null
  });

  // 2. Reentrega idempotente de job ya completado -> NO duplicar carga
  if (gate.yaCargado) {
    auditoriaRepo.registrar(
      solicitudId,
      'CARGA_SIA',
      'SIA_UPLOAD_IDEMPOTENT_SKIP',
      `Carga ya ejecutada para ${gate.expedienteId} (v${gate.versionConcurrencia}) — NO-OP`,
      'info'
    );
    return {
      exito: true,
      bloqueado: false,
      idempotentNoOp: true,
      estadoOperacional: gate.estadoOperacional,
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia,
      resultadoPrevio: gate.resultadoPrevio
    };
  }

  // 3. Bloqueo fail-closed: JAMÁS invocar adaptador SIA ni simular éxito ni generar retry infinito
  if (!gate.permitido) {
    auditoriaRepo.registrar(
      solicitudId,
      'CARGA_SIA',
      'SIA_GATE_BLOCKED',
      `Gate Fail-Closed bloqueó carga para solicitud #${solicitudId}: ${gate.motivosBloqueo.join(', ')}`,
      'warn',
      null,
      {
        expedienteId: gate.expedienteId || expedienteId,
        versionConcurrencia: gate.versionConcurrencia ?? versionConcurrencia,
        estadoOperacional: gate.estadoOperacional,
        motivosBloqueo: gate.motivosBloqueo
      }
    );

    await transicionarFn(solicitudId, 'requiere_correccion_documentos');

    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: gate.estadoOperacional,
      expedienteId: gate.expedienteId || expedienteId,
      versionConcurrencia: gate.versionConcurrencia ?? versionConcurrencia,
      motivosBloqueo: gate.motivosBloqueo
    };
  }

  // 4. Control granular Fail-Closed de acceso a SIA Observa:
  //    - BLOCK_EXTERNAL_INTEGRATIONS prevalece sobre todo.
  //    - ENABLE_SIA_INTEGRATION (navegación) NO autoriza carga real.
  //    - SIA_DRY_RUN=true impide cualquier mutación remota y jamás marca carga_completada.
  //    - Solo ENABLE_SIA_INTEGRATION=true + ENABLE_SIA_UPLOAD=true + SIA_DRY_RUN=false + BLOCK_EXTERNAL_INTEGRATIONS=false permite carga real.
  if (!uploadsAdapter) {
    const siaAccess = evaluateSiaAccess({ requireRealUpload: true });
    if (!siaAccess.allowed) {
      const eventoAuditoria = siaAccess.code === 'SIA_DRY_RUN_ACTIVE'
        ? 'SIA_DRY_RUN_BLOCKED_UPLOAD'
        : 'INTEGRACION_DESHABILITADA';
      auditoriaRepo.registrar(
        solicitudId,
        'CARGA_SIA',
        eventoAuditoria,
        `Expediente ${gate.expedienteId} (v${gate.versionConcurrencia}) autorizado por ${gate.autorizacion?.responsable || 'supervisor'}, pero la carga remota en SIA Observa está bloqueada (${siaAccess.code}): ${siaAccess.reason}`,
        'warn',
        null,
        {
          expedienteId: gate.expedienteId,
          versionConcurrencia: gate.versionConcurrencia,
          dryRun: siaAccess.dryRun,
          motivo: `EXTERNAL_INTEGRATION_DISABLED:SIA_OBSERVA:${siaAccess.code}`
        }
      );
      await transicionarFn(solicitudId, 'integracion_deshabilitada', null, {
        faseOverride: 'carga_sia',
        progresoOverride: 55
      });
      return {
        exito: false,
        bloqueado: true,
        integracionDeshabilitada: true,
        dryRun: siaAccess.dryRun,
        faseBloqueo: 'carga_sia',
        progresoBloqueo: 55,
        estadoOperacional: siaAccess.code === 'SIA_DRY_RUN_ACTIVE'
          ? 'SIA_DRY_RUN_SOLO_LECTURA'
          : 'INTEGRACION_EXTERNA_DESHABILITADA',
        expedienteId: gate.expedienteId,
        versionConcurrencia: gate.versionConcurrencia,
        motivosBloqueo: [`EXTERNAL_INTEGRATION_DISABLED:SIA_OBSERVA:${siaAccess.code}`]
      };
    }
  }

  assertExternalAccessPolicy('SIA_OBSERVA', { injectedAdapter: uploadsAdapter });
  const uploadFn = uploadsAdapter || cargarDocumentosSIA;

  const archivosParaSia = {
    informe_supervisor: gate.archivosAutorizados.informe_supervisor.ruta,
    informe_contratista: gate.archivosAutorizados.informe_contratista.ruta,
    comprobante_egreso: gate.archivosAutorizados.comprobante_egreso.ruta,
    factura: gate.archivosAutorizados.informe_contratista.ruta
  };

  const resultado = await uploadFn(contrato || solicitud?.contrato, archivosParaSia, {
    headless: true,
    expedienteId: gate.expedienteId,
    versionConcurrencia: gate.versionConcurrencia,
    trazabilidadArchivos: gate.archivosAutorizados
  });

  if (resultado && resultado.exito) {
    expedienteRepository.registrarOperacionCarga({
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia,
      claveIdempotencia: gate.uploadIdempKey,
      estadoOperacion: 'COMPLETADA',
      resultado: {
        documentosCargados: resultado.documentosCargados,
        totalDocumentos: resultado.totalDocumentos,
        simulado: Boolean(resultado.simulado)
      }
    });

    auditoriaRepo.registrar(
      solicitudId,
      'CARGA_SIA',
      'SIA_UPLOAD_EXECUTED',
      `Carga ejecutada para ${gate.expedienteId} (v${gate.versionConcurrencia})`,
      'success',
      null,
      {
        expedienteId: gate.expedienteId,
        versionConcurrencia: gate.versionConcurrencia,
        autorizadoPor: gate.autorizacion?.responsable || null
      }
    );

    await transicionarFn(solicitudId, 'carga_completada', {
      expedienteId: gate.expedienteId,
      numeroCuentaSolicitada: cuentaObjetivo,
      versionConcurrencia: gate.versionConcurrencia,
      snapshotHash: gate.snapshotHash
    });

    return {
      ...resultado,
      bloqueado: false,
      estadoOperacional: OPERATIONAL_STATUS.AUTORIZADO_PARA_CARGA,
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia,
      archivosAutorizados: gate.archivosAutorizados
    };
  }

  throw new Error(`Carga SIA incompleta: ${resultado?.documentosCargados || 0}/${resultado?.totalDocumentos || 3}`);
}

module.exports = { procesarCargaSIA };
