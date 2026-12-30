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
const { cargarDocumentosSIA, consultarContratoEnSia } = require('../playwright/sia-upload');
const {
  extraerTextosDocumentosClaveExpediente,
  cotejarInformacionBasicaSiaConDocumentos
} = require('../v2/application/CotejarSiaObservaDocumentosService');
const {
  resolverSecuenciaCobros,
  validarRequisitosSiaObserva
} = require('../v2/application/ValidarRequisitosSiaObservaService');
const {
  auditarCruzadoSiaVsSecop,
  cargarDocumentosSecopParaAuditoria
} = require('../v2/application/AuditoriaCruzadaSiaSecopService');
const database = require('../config/database');
const queueManager = require('../queues/queue-manager');
const { evaluateSiaAccess } = require('../config/integration-controls');
const {
  evaluarGateCargaSia,
  createSharedRepositoryFromDatabaseModule,
  resolveSolicitudDownloadDir,
  parseCuentaSolicitada,
  assertExternalAccessPolicy,
  OPERATIONAL_STATUS
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');

async function ejecutarVerificacionExistenciaSia(job, deps = {}) {
  const { solicitudId, contrato } = job.data;
  const solicitudesRepo = deps.solicitudes || database.solicitudes;
  const auditoriaRepo = deps.auditoria || database.auditoria;
  const siaVerifRepo = deps.siaVerificaciones || database.siaVerificaciones;
  const consultarFn = deps.consultarContratoEnSia || consultarContratoEnSia;
  const expedienteRepository = deps.expedienteRepository
    || createSharedRepositoryFromDatabaseModule(database);

  const solicitud = solicitudesRepo.obtener(solicitudId);
  const codigoContrato = String(contrato || solicitud?.contrato || '').trim();
  const cuentasSolicitadas = job.data.cuentasSolicitadas ?? solicitud?.numero_pago ?? null;
  const downloadsRoot = deps.downloadsRoot || path.resolve(__dirname, '../../downloads');
  const downloadDir = resolveSolicitudDownloadDir({
    downloadsRoot,
    solicitudId,
    contrato: codigoContrato,
    numeroCuentaSolicitada: parseCuentaSolicitada(cuentasSolicitadas),
    fallbackLegacy: true
  });
  const siaDownloadsDir = path.join(downloadDir, '_sia_observa');
  const historialContrato = typeof solicitudesRepo.listarPorContrato === 'function'
    ? solicitudesRepo.listarPorContrato(codigoContrato).filter(s => Number(s.id) !== Number(solicitudId))
    : [];
  const secuenciaPrevia = resolverSecuenciaCobros({
    cuentasSolicitadas,
    historialCobros: historialContrato
  });

  const reportProgress = async (pct, detalle) => {
    if (typeof job.updateProgress === 'function') {
      await job.updateProgress({ solicitudId, fase: 'consulta_sia', pct, detalle }).catch(() => {});
    }
    if (typeof queueManager.emitirEvento === 'function') {
      queueManager.emitirEvento('stage:progress', { solicitudId, fase: 'consulta_sia', pct, detalle });
    }
  };

  await reportProgress(20, 'Consultando SIA Observa...');

  try {
    const siaRes = await consultarFn(codigoContrato, {
      headless: true,
      incluirInformacionBasica: true,
      descargarContenidoEjecucion: true,
      siaDownloadsDir
    });
    let cotejo = null;
    let estadoCotejo = siaRes.existe ? 'EXISTE_SIN_COTEJO' : 'NO_EXISTE_EN_SIA';
    let snap = null;

    if (siaRes.existe && siaRes.informacionBasica && expedienteRepository) {
      await reportProgress(55, 'Cotejando Información Básica...');
      const persisted = (await expedienteRepository.obtenerAnalisisPorSolicitud(solicitudId)) || null;
      snap = persisted?.analysisSnapshot || null;
      if (snap) {
        const docsTexto = await extraerTextosDocumentosClaveExpediente(snap, { maxOcrPages: 4 });
        cotejo = cotejarInformacionBasicaSiaConDocumentos({
          informacionBasica: siaRes.informacionBasica,
          expedienteSnapshot: snap,
          documentosTexto: docsTexto
        });
        estadoCotejo = cotejo.estadoGlobal;
      }
    }

    await reportProgress(75, 'Validando secuencia de cobros en SIA...');
    const validacionRequisitosSia = validarRequisitosSiaObserva({
      codigoContrato,
      contratoExisteEnSia: Boolean(siaRes.existe),
      siaIdc: siaRes.contrato?.siaIdc || null,
      cuentasSolicitadas,
      historialCobros: historialContrato,
      documentosLegalidadAnexados: siaRes.documentosLegalidadAnexados || []
    });

    let auditoriaCruzadaSiaSecop = null;
    if (siaRes.existe) {
      await reportProgress(90, 'Auditando SIA Observa vs SECOP II...');
      const documentosSecop = await cargarDocumentosSecopParaAuditoria(downloadDir, snap);
      auditoriaCruzadaSiaSecop = auditarCruzadoSiaVsSecop({
        codigoContrato,
        siaIdc: siaRes.contrato?.siaIdc || null,
        documentosLegalidadAnexados: siaRes.documentosLegalidadAnexados || [],
        documentosSecop
      });
    }

    if (siaVerifRepo && typeof siaVerifRepo.guardar === 'function') {
      siaVerifRepo.guardar({
        solicitudId,
        codigoContrato,
        existe: Boolean(siaRes.existe),
        siaIdc: siaRes.contrato?.siaIdc || null,
        estadoCotejo,
        resumen: {
          contrato: siaRes.contrato || null,
          informacionBasica: siaRes.informacionBasica || null,
          cotejo,
          documentosLegalidadAnexados: siaRes.documentosLegalidadAnexados || [],
          validacionRequisitosSia,
          auditoriaCruzadaSiaSecop
        }
      });
    }

    auditoriaRepo.registrar(
      solicitudId,
      'CONSULTA_SIA',
      siaRes.existe ? 'SIA_CONTRACT_EXISTS' : 'SIA_CONTRACT_NOT_FOUND',
      siaRes.existe
        ? `Contrato ${codigoContrato} EXISTE en SIA Observa (idc=${siaRes.contrato?.siaIdc || 'N/A'}, cotejo=${estadoCotejo}, requisitosSia=${validacionRequisitosSia.estado}, auditoriaCruzada=${auditoriaCruzadaSiaSecop?.estadoGlobal || 'N/A'})`
        : `Contrato ${codigoContrato} NO existe en SIA Observa (requisitosSia=${validacionRequisitosSia.estado})`,
      siaRes.existe && validacionRequisitosSia.estado === 'CUMPLE' ? 'success' : 'warn'
    );

    await reportProgress(100, siaRes.existe ? `Existe · ${validacionRequisitosSia.estado}` : 'No existe en SIA');
    return {
      exito: true,
      accion: 'verificar_existencia_sia',
      codigoContrato,
      existe: Boolean(siaRes.existe),
      siaIdc: siaRes.contrato?.siaIdc || null,
      estadoCotejo,
      cotejo,
      validacionRequisitosSia,
      auditoriaCruzadaSiaSecop
    };
  } catch (err) {
    if (siaVerifRepo && typeof siaVerifRepo.guardar === 'function') {
      siaVerifRepo.guardar({
        solicitudId,
        codigoContrato,
        existe: false,
        estadoCotejo: 'ERROR_CONSULTA',
        errorMensaje: err.message
      });
    }
    auditoriaRepo.registrar(
      solicitudId,
      'CONSULTA_SIA',
      'SIA_CONTRACT_CHECK_ERROR',
      `Error consultando ${codigoContrato} en SIA Observa: ${err.message}`,
      'error'
    );
    return {
      exito: false,
      accion: 'verificar_existencia_sia',
      codigoContrato,
      error: err.message
    };
  }
}

async function procesarCargaSIA(job, deps = {}) {
  if (job?.data?.accion === 'verificar_existencia_sia') {
    return ejecutarVerificacionExistenciaSia(job, deps);
  }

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

  // Registrar inicio de operación remota ANTES de ejecutar escritura (trazabilidad ante caída o pérdida de conexión)
  expedienteRepository.registrarOperacionCarga({
    expedienteId: gate.expedienteId,
    versionConcurrencia: gate.versionConcurrencia,
    claveIdempotencia: gate.uploadIdempKey,
    estadoOperacion: 'EN_CURSO',
    resultado: {
      iniciadaEn: new Date().toISOString(),
      autorizadoPor: gate.autorizacion?.responsable || null,
      confirmadoPor: job.data.confirmadoPor || job.data.disparadoPor || null
    }
  });

  let resultado;
  try {
    resultado = await uploadFn(contrato || solicitud?.contrato, archivosParaSia, {
      headless: true,
      expedienteId: gate.expedienteId,
      numeroCuenta: cuentaObjetivo,
      versionConcurrencia: gate.versionConcurrencia,
      trazabilidadArchivos: gate.archivosAutorizados
    });
  } catch (err) {
    // Protección crítica RC3: ante error tras iniciar escritura o resultado ambiguo/timeout,
    // JAMÁS reintentar automáticamente una escritura remota de estado incierto.
    const esAmbiguo = Boolean(
      err.outcomeAmbiguous
      || err.code === 'SIA_UPLOAD_OUTCOME_AMBIGUOUS'
      || /timeout|disconnect|network|ECONNRESET|ETIMEDOUT|Target closed/i.test(String(err.message || ''))
    );

    if (esAmbiguo) {
      expedienteRepository.registrarOperacionCarga({
        expedienteId: gate.expedienteId,
        versionConcurrencia: gate.versionConcurrencia,
        claveIdempotencia: gate.uploadIdempKey,
        estadoOperacion: 'AMBIGUA_REQUIERE_VERIFICACION',
        resultado: {
          error: err.message,
          detectadoEn: new Date().toISOString(),
          requiereVerificacionRemota: true
        }
      });

      auditoriaRepo.registrar(
        solicitudId,
        'CARGA_SIA',
        'SIA_UPLOAD_OUTCOME_AMBIGUOUS',
        `Resultado ambiguo o pérdida de conexión durante carga SIA para ${gate.expedienteId} (v${gate.versionConcurrencia}). Se detiene sin reintento automático: verifique el estado en SIA Observa antes de reintentar.`,
        'error',
        null,
        { expedienteId: gate.expedienteId, versionConcurrencia: gate.versionConcurrencia, error: err.message }
      );

      await transicionarFn(solicitudId, 'requiere_correccion_documentos');

      return {
        exito: false,
        bloqueado: true,
        resultadoAmbiguo: true,
        estadoOperacional: 'UPLOAD_OUTCOME_AMBIGUOUS_VERIFY_BEFORE_RETRY',
        expedienteId: gate.expedienteId,
        versionConcurrencia: gate.versionConcurrencia,
        motivosBloqueo: ['SIA_UPLOAD_OUTCOME_AMBIGUOUS_VERIFY_BEFORE_RETRY']
      };
    }

    throw err;
  }

  // Si SIA retornó modo DRY_RUN / solo navegación, JAMÁS marcar carga_completada
  if (resultado && (resultado.dryRun || resultado.navegacionSoloLectura)) {
    expedienteRepository.registrarOperacionCarga({
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia,
      claveIdempotencia: gate.uploadIdempKey,
      estadoOperacion: 'DRY_RUN_SOLO_LECTURA',
      resultado: {
        dryRun: true,
        navegacionExitosa: Boolean(resultado.navegacionExitosa),
        evidencias: resultado.screenshots || []
      }
    });
    auditoriaRepo.registrar(
      solicitudId,
      'CARGA_SIA',
      'SIA_DRY_RUN_COMPLETED',
      `Navegación SIA Observa en modo DRY_RUN verificada para ${gate.expedienteId} (0 archivos cargados)`,
      'info'
    );
    await transicionarFn(solicitudId, 'integracion_deshabilitada', null, {
      faseOverride: 'carga_sia',
      progresoOverride: 55
    });
    return {
      ...resultado,
      exito: false,
      bloqueado: true,
      dryRun: true,
      estadoOperacional: 'SIA_DRY_RUN_SOLO_LECTURA',
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia
    };
  }

  if (resultado && resultado.exito) {
    expedienteRepository.registrarOperacionCarga({
      expedienteId: gate.expedienteId,
      versionConcurrencia: gate.versionConcurrencia,
      claveIdempotencia: gate.uploadIdempKey,
      estadoOperacion: 'COMPLETADA',
      resultado: {
        documentosCargados: resultado.documentosCargados,
        totalDocumentos: resultado.totalDocumentos,
        verificacionPosteriorOk: resultado.verificacionPosteriorOk ?? null,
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

  // Si quedó parcial (p.ej. 2/4 cargados), marcar como AMBIGUA para no repetir ciegamente
  expedienteRepository.registrarOperacionCarga({
    expedienteId: gate.expedienteId,
    versionConcurrencia: gate.versionConcurrencia,
    claveIdempotencia: gate.uploadIdempKey,
    estadoOperacion: 'AMBIGUA_REQUIERE_VERIFICACION',
    resultado: {
      documentosCargados: resultado?.documentosCargados || 0,
      totalDocumentos: resultado?.totalDocumentos || 3,
      detalle: resultado?.detalle || null
    }
  });
  await transicionarFn(solicitudId, 'requiere_correccion_documentos');
  return {
    exito: false,
    bloqueado: true,
    resultadoAmbiguo: true,
    estadoOperacional: 'UPLOAD_OUTCOME_AMBIGUOUS_VERIFY_BEFORE_RETRY',
    expedienteId: gate.expedienteId,
    versionConcurrencia: gate.versionConcurrencia,
    motivosBloqueo: [`SIA_PARTIAL_UPLOAD:${resultado?.documentosCargados || 0}/${resultado?.totalDocumentos || 3}`]
  };
}

module.exports = { procesarCargaSIA };
