/**
 * Worker: Descarga desde SECOP II
 */
const { descargarDocumentosSecop } = require('../playwright/secop-download');
const { solicitudes, auditoria } = require('../config/database');
const { transicionar } = require('../queues/queue-manager');
const path = require('path');

async function procesarDescargaSecop(job) {
  const { solicitudId, contrato } = job.data;

  // Diferenciar integración deshabilitada por configuración (0 reintentos automáticos BullMQ)
  if (process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true') {
    if (auditoria && typeof auditoria.registrar === 'function') {
      auditoria.registrar(
        solicitudId,
        'DESCARGA',
        'INTEGRACION_DESHABILITADA',
        'Descarga SECOP II deshabilitada por configuración (BLOCK_EXTERNAL_INTEGRATIONS=true). Incorpore los PDFs manualmente desde el expediente.',
        'warn'
      );
    }
    await transicionar(solicitudId, 'integracion_deshabilitada');
    return {
      exito: false,
      bloqueado: true,
      integracionDeshabilitada: true,
      motivo: 'EXTERNAL_INTEGRATION_DISABLED:SECOP_II'
    };
  }

  await transicionar(solicitudId, 'descargando_secop');

  const outputDir = path.join(__dirname, '../../downloads', contrato);
  const resultado = await descargarDocumentosSecop(contrato, outputDir, { headless: true });

  if (resultado.exito) {
    await transicionar(solicitudId, 'descarga_completada');
  } else {
    throw new Error(`Descarga incompleta: ${resultado.descargasExitosas}/${resultado.totalDocumentos || 4} documentos`);
  }

  return resultado;
}

module.exports = { procesarDescargaSecop };
