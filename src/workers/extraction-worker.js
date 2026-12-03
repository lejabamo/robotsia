/**
 * Worker: Consolidación y Entrega de Datos Contractuales (Puente Controlado V1–V2)
 *
 * Garantías AGENT-01.5:
 * - Eliminados completamente los datos quemados legados, búsquedas por nombre de archivo
 *   y fallbacks ficticios de SIMULATION_MODE.
 * - Consume EXCLUSIVAMENTE datosContratoConsolidados del expediente persistido en SqliteExpedienteRepository.
 * - Valida snapshot vigente, contrato/cuenta y estado VERIFIED antes de actualizar solicitudes.
 * - Nunca sobrescribe campos verificados con valores nulos, contradictorios o no acreditados.
 */
const database = require('../config/database');
const queueManager = require('../queues/queue-manager');
const {
  createSharedRepositoryFromDatabaseModule,
  mapConsolidatedV2ToLegacyV1,
  parseCuentaSolicitada,
  OPERATIONAL_STATUS
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');
const { normalizeContractCode } = require('../v2/infrastructure/classification/CuentaPeriodoResolver');

async function procesarExtraccionDatos(job, deps = {}) {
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
  const expedienteRepository = deps.expedienteRepository
    || createSharedRepositoryFromDatabaseModule(database);

  await transicionarFn(solicitudId, 'extrayendo_datos');

  const solicitud = solicitudesRepo.obtener(solicitudId);
  if (!solicitud) {
    throw new Error(`SOLICITUD_NOT_FOUND:${solicitudId}`);
  }

  const cuentaObjetivo = parseCuentaSolicitada(
    numeroCuentaSolicitada ?? solicitud.numero_pago ?? null
  );
  const contratoEsperado = normalizeContractCode(contrato || solicitud.contrato);

  // 1. Consumir exclusivamente el expediente persistido (única fuente de verdad)
  const persisted = expedienteId
    ? await expedienteRepository.obtenerAnalisisPorExpedienteId(expedienteId)
    : await expedienteRepository.obtenerAnalisisPorSolicitud(solicitudId, cuentaObjetivo);

  if (!persisted || !persisted.analysisSnapshot) {
    auditoriaRepo.registrar(
      solicitudId,
      'EXTRACCION',
      'EXTRACTION_BLOCKED_NO_EXPEDIENTE',
      `No existe expediente persistido para solicitud #${solicitudId}`,
      'warn'
    );
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL,
      errores: ['EXPEDIENTE_NOT_FOUND']
    };
  }

  // 2. Validar coincidencia contractual, cuenta y vigencia de snapshot (rechazar obsoletos)
  const validationErrors = [];
  if (contratoEsperado && normalizeContractCode(persisted.codigoContrato) !== contratoEsperado) {
    validationErrors.push(`CONTRACT_MISMATCH_EXPEDIENTE:expected=${contratoEsperado}:persisted=${persisted.codigoContrato}`);
  }
  if (cuentaObjetivo !== null && persisted.numeroCuenta !== cuentaObjetivo) {
    validationErrors.push(`ACCOUNT_MISMATCH_EXPEDIENTE:expected=${cuentaObjetivo}:persisted=${persisted.numeroCuenta}`);
  }
  if (versionConcurrencia !== null && versionConcurrencia !== undefined && persisted.versionConcurrencia !== versionConcurrencia) {
    validationErrors.push(`STALE_SNAPSHOT_VERSION:expected=${versionConcurrencia}:actual=${persisted.versionConcurrencia}`);
  }
  if (snapshotHash && persisted.snapshotHash && persisted.snapshotHash !== snapshotHash) {
    validationErrors.push('STALE_SNAPSHOT_HASH_MISMATCH');
  }

  if (validationErrors.length > 0) {
    auditoriaRepo.registrar(
      solicitudId,
      'EXTRACCION',
      'EXTRACTION_BLOCKED_CONTEXT_OR_STALE',
      `Bloqueo en extracción para ${persisted.expediente.id}: ${validationErrors.join(', ')}`,
      'warn'
    );
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE,
      expedienteId: persisted.expediente.id,
      versionConcurrencia: persisted.versionConcurrencia,
      errores: validationErrors
    };
  }

  // 3. Adaptar explícitamente campos V2 VERIFIED -> contrato legado V1 (sin sobrescribir verificados con nulos)
  let existingDatos = null;
  if (solicitud.datos_contrato_json) {
    try {
      existingDatos = JSON.parse(solicitud.datos_contrato_json);
    } catch (_) {
      existingDatos = null;
    }
  }

  const mapped = mapConsolidatedV2ToLegacyV1({
    analysisSnapshot: persisted.analysisSnapshot,
    versionConcurrencia: persisted.versionConcurrencia,
    snapshotHash: persisted.snapshotHash,
    solicitud,
    existingDatos
  });

  if (!mapped.valido) {
    auditoriaRepo.registrar(
      solicitudId,
      'EXTRACCION',
      'EXTRACTION_BLOCKED_UNVERIFIED_FIELDS',
      `Datos consolidados insuficientes o contradictorios en ${persisted.expediente.id}: ${mapped.errores.join(', ')}`,
      'warn'
    );
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL,
      expedienteId: persisted.expediente.id,
      versionConcurrencia: persisted.versionConcurrencia,
      errores: mapped.errores
    };
  }

  // 4. Persistir datos verificados en solicitudes manteniendo trazabilidad V2
  solicitudesRepo.actualizarDatos(solicitudId, mapped.datosV1);
  auditoriaRepo.registrar(
    solicitudId,
    'EXTRACCION',
    'CONSOLIDATED_DATA_APPLIED',
    `Metadatos consolidados V2 aplicados desde ${persisted.expediente.id} (v${persisted.versionConcurrencia})`,
    'success',
    null,
    {
      expedienteId: persisted.expediente.id,
      versionConcurrencia: persisted.versionConcurrencia,
      tipoPersona: mapped.datosV1.tipo
    }
  );

  await transicionarFn(solicitudId, 'datos_extraidos', {
    expedienteId: persisted.expediente.id,
    numeroCuentaSolicitada: cuentaObjetivo,
    versionConcurrencia: persisted.versionConcurrencia,
    snapshotHash: persisted.snapshotHash
  });

  return mapped.datosV1;
}

module.exports = { procesarExtraccionDatos };
