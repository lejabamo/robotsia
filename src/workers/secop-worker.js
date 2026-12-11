/**
 * Worker: Descarga desde SECOP II
 */
const { descargarDocumentosSecop } = require('../playwright/secop-download');
const { solicitudes, auditoria } = require('../config/database');
const { transicionar } = require('../queues/queue-manager');
const path = require('path');

async function procesarDescargaSecop(job, deps = {}) {
  const { solicitudId, contrato } = job.data;
  const auditoriaRepo = deps.auditoria || auditoria;
  const transicionarFn = deps.transicionar || transicionar;
  const descargarFn = deps.descargarDocumentosSecop || descargarDocumentosSecop;

  // Diferenciar integración deshabilitada por configuración (0 reintentos automáticos BullMQ)
  if (process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true') {
    if (auditoriaRepo && typeof auditoriaRepo.registrar === 'function') {
      auditoriaRepo.registrar(
        solicitudId,
        'DESCARGA',
        'INTEGRACION_DESHABILITADA',
        'Descarga SECOP II deshabilitada por configuración (BLOCK_EXTERNAL_INTEGRATIONS=true). Incorpore los PDFs manualmente desde el expediente.',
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
      motivo: 'EXTERNAL_INTEGRATION_DISABLED:SECOP_II'
    };
  }

  await transicionarFn(solicitudId, 'descargando_secop');

  const outputDir = path.join(__dirname, '../../downloads', contrato);
  const resultado = await descargarFn(contrato, outputDir, { headless: true });

  if (resultado.exito) {
    await transicionarFn(solicitudId, 'descarga_completada');
  } else {
    throw new Error(`Descarga incompleta: ${resultado.descargasExitosas}/${resultado.totalDocumentos || 4} documentos`);
  }

  return resultado;
}

module.exports = { procesarDescargaSecop };
