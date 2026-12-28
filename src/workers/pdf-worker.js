/**
 * Worker: Validación física de PDFs y punto único de despacho del Cerebro Documental (V2)
 *
 * Responsabilidad estricta:
 * - Valida rutas (anti path-traversal), integridad física y compresión NO destructiva (_derived/).
 * - Invoca UNA sola vez el Cerebro Documental V2 (AnalizarExpedienteDocumentalUseCase via DocumentBrainBridge).
 * - No contiene reglas de clasificación documental ni selección de archivos.
 * - Ante bloqueos funcionales o fallos de compresión, detiene limpiamente sin ciclos infinitos de reintento.
 */
const path = require('path');
const fs = require('fs');
const { validarYComprimirPDFs } = require('../utils/pdf-validator');
const database = require('../config/database');
const queueManager = require('../queues/queue-manager');
const { evaluateSiaAccess } = require('../config/integration-controls');
const {
  analizarExpedienteDesdeDirectorio,
  createSharedRepositoryFromDatabaseModule,
  validatePathWithinRoot,
  resolveSolicitudDownloadDir,
  parseCuentaSolicitada,
  OPERATIONAL_STATUS
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');

async function procesarValidacionPdf(job, deps = {}) {
  const { solicitudId, contrato } = job.data;
  const solicitudesRepo = deps.solicitudes || database.solicitudes;
  const auditoriaRepo = deps.auditoria || database.auditoria;
  const transicionarFn = deps.transicionar || queueManager.transicionar;
  const validarPdfsFn = deps.validarYComprimirPDFs || validarYComprimirPDFs;
  const downloadsRoot = deps.downloadsRoot || path.resolve(__dirname, '../../downloads');
  const solicitudPre = solicitudesRepo.obtener(solicitudId);
  const numeroCuentaPre = parseCuentaSolicitada(
    job.data.numeroCuentaSolicitada ?? solicitudPre?.numero_pago ?? null
  );
  const downloadDir = deps.downloadDir
    || job.data.downloadDir
    || resolveSolicitudDownloadDir({
      downloadsRoot,
      solicitudId,
      contrato: contrato || solicitudPre?.contrato,
      numeroCuentaSolicitada: numeroCuentaPre,
      fallbackLegacy: true
    });

  await transicionarFn(solicitudId, 'validando_pdfs');

  const hasUpdateProgress = typeof job?.updateProgress === 'function';
  const emitAnalisisProgress = async (pct, detalle) => {
    if (!hasUpdateProgress) return;
    try {
      await job.updateProgress({ solicitudId, fase: 'validacion', pct, detalle });
    } catch (_e) {}
  };
  await emitAnalisisProgress(5, 'Iniciando validación');

  // 1. Validar ruta contra path traversal
  const safeDownloadDir = validatePathWithinRoot(downloadDir, downloadsRoot);
  if (!fs.existsSync(safeDownloadDir)) {
    auditoriaRepo.registrar(solicitudId, 'VALIDACION', 'INVENTORY_DIR_MISSING', `Directorio no encontrado para solicitud #${solicitudId}`, 'error');
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE,
      motivosBloqueo: ['INVENTORY_DIRECTORY_NOT_FOUND']
    };
  }

  // Leer exclusivamente PDFs originales de primer nivel (jamás _derived/)
  const archivos = fs.readdirSync(safeDownloadDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
    .map(e => validatePathWithinRoot(path.join(safeDownloadDir, e.name), safeDownloadDir))
    .sort((a, b) => a.localeCompare(b));

  // 2. Validación física y compresión NO destructiva (originales intactos, derivados en _derived/)
  const resultadoPdf = await validarPdfsFn(archivos, {
    maxSizeBytes: deps.maxSizeBytes,
    compressorFn: deps.compressorFn,
    onProgress: hasUpdateProgress
      ? (actual, total) => emitAnalisisProgress(
          5 + Math.round((actual / Math.max(1, total)) * 20),
          `PDF ${actual}/${total}`
        )
      : null
  });

  // 3. Invocar punto único del Cerebro Documental V2 sobre originales inmutables
  const solicitud = solicitudesRepo.obtener(solicitudId);
  const numeroCuentaSolicitada = parseCuentaSolicitada(
    job.data.numeroCuentaSolicitada ?? solicitud?.numero_pago ?? null
  );

  const expedienteRepository = deps.expedienteRepository
    || createSharedRepositoryFromDatabaseModule(database);

  const dbInstance = deps.db || (typeof database.getDb === 'function' ? database.getDb() : null);
  const brainResult = await analizarExpedienteDesdeDirectorio({
    solicitudId,
    codigoContrato: contrato,
    numeroCuentaSolicitada,
    cuentasSolicitadas: job.data.cuentasSolicitadas ?? solicitud?.numero_pago ?? numeroCuentaSolicitada,
    downloadDir: safeDownloadDir,
    allowedRootDir: downloadsRoot,
    derivados: resultadoPdf.detalleArchivos || [],
    db: dbInstance,
    expedienteRepository,
    pdfParseFn: deps.pdfParseFn || null,
    ocrAdapter: deps.ocrAdapter || null,
    enableOcr: deps.enableOcr,
    expectedVersion: job.data.expectedVersion ?? null,
    onProgress: hasUpdateProgress
      ? (pct, detalle) => emitAnalisisProgress(
          Math.min(95, Math.max(25, Math.round(25 + ((Number(pct) || 0) / 100) * 70))),
          detalle
        )
      : null
  });
  await emitAnalisisProgress(100, 'Análisis listo');

  if (Array.isArray(brainResult.ocrResumen) && brainResult.ocrResumen.length > 0) {
    auditoriaRepo.registrar(
      solicitudId,
      'VALIDACION',
      'OCR_LOCAL_PROCESADO',
      `AGENT-03 OCR local aplicado a ${brainResult.ocrResumen.length} PDF(s) sin capa de texto (${brainResult.ocrResumen.filter(r => r.fromCache).length} desde caché)`,
      'info',
      null,
      { ocrResumen: brainResult.ocrResumen.map(r => ({ hash: r.hashFisico.slice(0, 12), calidad: r.calidadOcr, confianza: r.confianzaPromedio, paginas: r.paginasProcesadas, fromCache: r.fromCache })) }
    );
  }

  const evalEstado = brainResult.analysisResult.evaluacionEstado;
  const operationalContract = {
    solicitudId,
    contrato,
    expedienteId: brainResult.expedienteId,
    numeroCuentaSolicitada: brainResult.numeroCuentaSolicitada,
    inventarioVersion: brainResult.inventarioVersion,
    versionConcurrencia: brainResult.versionConcurrencia,
    snapshotHash: brainResult.snapshotHash
  };

  // 4. Si falló la generación de derivados técnicamente válidos (< 4 MB) -> requiere_reescaneo (sin retry infinito)
  if (resultadoPdf.requiereIntervencion) {
    auditoriaRepo.registrar(
      solicitudId,
      'VALIDACION',
      'PDF_DERIVED_FAILED',
      `Expediente ${brainResult.expedienteId}: ${resultadoPdf.fallidos} archivo(s) exceden límite sin compresión válida`,
      'warn',
      null,
      { expedienteId: brainResult.expedienteId, versionConcurrencia: brainResult.versionConcurrencia }
    );
    await transicionarFn(solicitudId, 'requiere_reescaneo');
    return {
      exito: false,
      bloqueado: true,
      requiereIntervencion: true,
      estadoOperacional: OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL,
      ...operationalContract,
      resultadoPdf,
      motivosBloqueo: ['PDF_COMPRESSION_FAILED_REQUIRES_RESCAN']
    };
  }

  async function encolarVerificacionSiaSiAplica() {
    try {
      if (process.env.NODE_ENV === 'test' || process.env.SIMULATION_MODE === 'true') return;
      if (!evaluateSiaAccess({ requireRealUpload: false }).allowed) return;
      if (typeof queueManager.agregarJob !== 'function') return;
      const cto = contrato || solicitudPre?.contrato;
      if (!cto) return;
      await queueManager.agregarJob(
        'sia-upload',
        { solicitudId, contrato: cto, accion: 'verificar_existencia_sia', disparadoPor: 'auto_post_analisis' },
        { jobId: `sia-check-sol${solicitudId}-${Date.now()}` }
      );
    } catch (_) {
      // No interrumpir el análisis documental si falla el encolado de verificación SIA
    }
  }

  // 5. Si el Cerebro Documental determina bloqueo/faltantes/conflictos -> detener limpiamente (0 despacho a SIA)
  if (!evalEstado.completitudFinal.completo || evalEstado.completitudFinal.bloqueado || !evalEstado.aptitudCargaSia.aptoTecnicoParaCarga) {
    const motivos = evalEstado.completitudFinal.motivosBloqueo;
    auditoriaRepo.registrar(
      solicitudId,
      'VALIDACION',
      'EXPEDIENTE_BLOQUEADO_DOCUMENTAL',
      `Expediente ${brainResult.expedienteId} (v${brainResult.versionConcurrencia}) bloqueado: ${motivos.join(', ')}`,
      'warn',
      null,
      {
        expedienteId: brainResult.expedienteId,
        versionConcurrencia: brainResult.versionConcurrencia,
        coberturaPorTipo: evalEstado.coberturaRequisitos.porcentajeCoberturaPorTipo,
        motivosBloqueo: motivos
      }
    );
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    await encolarVerificacionSiaSiAplica();
    return {
      exito: false,
      bloqueado: true,
      estadoOperacional: OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL,
      ...operationalContract,
      resultadoPdf,
      evaluacionEstado: evalEstado,
      motivosBloqueo: motivos
    };
  }

  // 6. Validación técnica + análisis documental aptos -> despachar siguiente etapa con contrato operacional exacto
  auditoriaRepo.registrar(
    solicitudId,
    'VALIDACION',
    'EXPEDIENTE_APTO_TECNICO',
    `Expediente ${brainResult.expedienteId} (v${brainResult.versionConcurrencia}) apto técnicamente`,
    'success',
    null,
    { expedienteId: brainResult.expedienteId, versionConcurrencia: brainResult.versionConcurrencia }
  );
  await encolarVerificacionSiaSiAplica();

  const nextTransitionOpts = job.data.detenerTrasAnalisis ? { skipNextQueue: true } : undefined;
  const transitionPayload = {
    expedienteId: brainResult.expedienteId,
    numeroCuentaSolicitada: brainResult.numeroCuentaSolicitada,
    inventarioVersion: brainResult.inventarioVersion,
    versionConcurrencia: brainResult.versionConcurrencia,
    snapshotHash: brainResult.snapshotHash
  };
  if (nextTransitionOpts) {
    await transicionarFn(solicitudId, 'pdfs_validados', transitionPayload, nextTransitionOpts);
  } else {
    await transicionarFn(solicitudId, 'pdfs_validados', transitionPayload);
  }

  return {
    exito: true,
    bloqueado: false,
    estadoOperacional: OPERATIONAL_STATUS.APTO_TECNICO_SIN_AUTORIZACION,
    ...operationalContract,
    resultadoPdf,
    evaluacionEstado: evalEstado
  };
}

module.exports = { procesarValidacionPdf };
