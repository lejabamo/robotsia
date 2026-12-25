/**
 * Worker: Descarga desde SECOP II (Solo lectura, con controles granulares Fail-Closed)
 */
const { descargarDocumentosSecop } = require('../playwright/secop-download');
const { solicitudes, auditoria } = require('../config/database');
const { transicionar } = require('../queues/queue-manager');
const { evaluateSecopAccess } = require('../config/integration-controls');
const {
  resolveSolicitudDownloadDir,
  parseCuentaSolicitada
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');
const path = require('path');

async function procesarDescargaSecop(job, deps = {}) {
  const { solicitudId, contrato } = job.data;
  const solicitudesRepo = deps.solicitudes || solicitudes;
  const auditoriaRepo = deps.auditoria || auditoria;
  const transicionarFn = deps.transicionar || transicionar;
  const descargarFn = deps.descargarDocumentosSecop || descargarDocumentosSecop;
  const downloadsRoot = deps.downloadsRoot || path.resolve(__dirname, '../../downloads');

  // Control granular Fail-Closed (BLOCK_EXTERNAL_INTEGRATIONS prevalece sobre ENABLE_SECOP_INTEGRATION)
  const secopAccess = evaluateSecopAccess();
  if (!secopAccess.allowed) {
    if (auditoriaRepo && typeof auditoriaRepo.registrar === 'function') {
      auditoriaRepo.registrar(
        solicitudId,
        'DESCARGA',
        'INTEGRACION_DESHABILITADA',
        `Descarga SECOP II bloqueada (${secopAccess.code}): ${secopAccess.reason}. Incorpore los PDFs manualmente desde el expediente.`,
        'warn'
      );
    }
    await transicionarFn(solicitudId, 'integracion_deshabilitada', null, {
      faseOverride: 'descarga',
      progresoOverride: 20
    });
    return {
      exito: false,
      bloqueado: true,
      integracionDeshabilitada: true,
      faseBloqueo: 'descarga',
      progresoBloqueo: 20,
      motivo: `EXTERNAL_INTEGRATION_DISABLED:SECOP_II:${secopAccess.code}`
    };
  }

  await transicionarFn(solicitudId, 'descargando_secop');

  // Resolver carpeta aislada por solicitud/contrato/cuenta para encadenamiento limpio con pdf-worker V2
  let outputDir = path.join(downloadsRoot, contrato);
  let numeroCuentaSolicitada = parseCuentaSolicitada(job.data.numeroCuentaSolicitada ?? null);
  try {
    const solicitud = solicitudesRepo && typeof solicitudesRepo.obtener === 'function'
      ? solicitudesRepo.obtener(solicitudId)
      : null;
    if (solicitud) {
      numeroCuentaSolicitada = parseCuentaSolicitada(
        job.data.numeroCuentaSolicitada ?? solicitud.numero_pago ?? null
      );
      outputDir = resolveSolicitudDownloadDir({
        downloadsRoot,
        solicitudId,
        contrato: contrato || solicitud.contrato,
        numeroCuentaSolicitada,
        createIfMissing: true,
        fallbackLegacy: false
      });
    }
  } catch (_e) {
    // Mantener fallback seguro dentro de downloadsRoot
  }

  const hasUpdateProgress = typeof job?.updateProgress === 'function';
  const emitSecopProgress = async (pct, detalle) => {
    if (!hasUpdateProgress) return;
    try {
      await job.updateProgress({ solicitudId, fase: 'descarga', pct, detalle });
    } catch (_e) {}
  };
  await emitSecopProgress(10, 'Iniciando SECOP II');

  const downloadOpts = hasUpdateProgress
    ? { readOnly: true, onProgress: emitSecopProgress }
    : { readOnly: true };
  const resultado = await descargarFn(contrato, outputDir, downloadOpts);

  if (resultado.exito) {
    await emitSecopProgress(100, 'Completado');
    // Encadenar a pdf-validation deteniendo tras el análisis V2 para supervisión/aprobación humana obligatoria
    await transicionarFn(solicitudId, 'descarga_completada', {
      downloadDir: outputDir,
      numeroCuentaSolicitada,
      detenerTrasAnalisis: true
    });
  } else {
    throw new Error(`Descarga incompleta: ${resultado.descargasExitosas}/${resultado.totalDocumentos || 4} documentos`);
  }

  return resultado;
}

module.exports = { procesarDescargaSecop };
