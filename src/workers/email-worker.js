/**
 * Worker: Revisión controlada de correos entrantes (agnóstico de proveedor)
 *
 * Garantías DELIVERY-01:
 * - Solo corre cuando BLOCK_EXTERNAL_INTEGRATIONS=false y ENABLE_EMAIL_IMAP=true.
 * - Deduplica mensajes mediante tabla SQLite `correos_procesados` sin marcar \Seen ni modificar el buzón.
 * - Crea solicitudes en estado `pendiente_aprobacion` (jamás inicia SECOP, SIA ni responde a contratistas).
 */
const crypto = require('crypto');
const { leerCorreos, marcarComoLeido } = require('../services/email-service');
const { extraerDatosCorreo, esSolicitudCertificado } = require('../ai/extractor');
const { solicitudes, auditoria, correosProcesados } = require('../config/database');
const { emitirEvento } = require('../queues/queue-manager');
const { evaluateEmailImapAccess } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('WF-01-EMAIL');

function computeCorreoFingerprint(correo) {
  const mailbox = String(correo.mailbox || process.env.IMAP_MAILBOX || 'INBOX');
  const rawKey = correo.messageId
    ? `${mailbox}|MSGID|${String(correo.messageId).trim().toLowerCase()}`
    : `${mailbox}|UID|${String(correo.id || '')}|${String(correo.from || '').toLowerCase()}|${String(correo.subject || '').trim()}`;
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

async function procesarRevisionCorreo(job, deps = {}) {
  const auditoriaRepo = deps.auditoria || auditoria;
  const solicitudesRepo = deps.solicitudes || solicitudes;
  const correosRepo = deps.correosProcesados || correosProcesados;
  const leerCorreosFn = deps.leerCorreos || leerCorreos;
  const marcarLeidoFn = deps.marcarComoLeido || marcarComoLeido;
  const extraerDatosFn = deps.extraerDatosCorreo || extraerDatosCorreo;
  const esSolicitudFn = deps.esSolicitudCertificado || esSolicitudCertificado;
  const emitirFn = deps.emitirEvento || emitirEvento;

  const imapAccess = evaluateEmailImapAccess();
  if (!imapAccess.allowed) {
    log.warn(`🚫 Revisión de correo bloqueada (${imapAccess.code}): ${imapAccess.reason}`);
    if (auditoriaRepo && typeof auditoriaRepo.registrar === 'function') {
      auditoriaRepo.registrar(
        null,
        'EMAIL_IMAP',
        'INTEGRACION_DESHABILITADA',
        `Lectura IMAP bloqueada (${imapAccess.code}): ${imapAccess.reason}`,
        'warn'
      );
    }
    return { procesados: 0, bloqueado: true, integracionDeshabilitada: true, motivo: imapAccess.code };
  }

  log.info('Revisando correos nuevos en modo controlado...');

  const correos = await leerCorreosFn({
    query: process.env.IMAP_SEARCH_CRITERIA || 'UNSEEN',
    maxResults: parseInt(process.env.IMAP_MAX_RESULTS || '10', 10) || 10
  });

  if (correos.length === 0) {
    log.info('No hay correos nuevos de solicitud');
    return { procesados: 0, duplicadosOmitidos: 0, totalRevisados: 0 };
  }

  let procesados = 0;
  let duplicadosOmitidos = 0;

  for (const correo of correos) {
    const mailbox = String(correo.mailbox || process.env.IMAP_MAILBOX || 'INBOX');
    const fingerprint = computeCorreoFingerprint(correo);

    // Deduplicación idempotente local sin modificar el buzón institucional
    if (correosRepo && typeof correosRepo.yaProcesado === 'function' && correosRepo.yaProcesado(mailbox, fingerprint)) {
      duplicadosOmitidos++;
      continue;
    }

    if (!esSolicitudFn(correo.subject, correo.body)) {
      continue;
    }

    log.info(`Procesando solicitud entrante de: ${correo.from} — "${correo.subject}"`);

    try {
      const datos = await extraerDatosFn(correo.subject, correo.body, correo.from);

      if (datos.confianza < 50) {
        log.warn(`Confianza baja (${datos.confianza}%). Correo registrado para revisión manual.`);
        auditoriaRepo.registrar(
          null,
          'WF-01',
          'CONFIANZA_BAJA',
          `Correo de ${correo.from}: confianza ${datos.confianza}%`,
          'warn'
        );
        if (correosRepo && typeof correosRepo.registrar === 'function') {
          correosRepo.registrar({
            mailbox,
            uid: correo.id,
            messageIdHash: fingerprint,
            remitente: correo.from,
            asunto: correo.subject,
            solicitudId: null
          });
        }
        continue;
      }

      // Crear solicitud exclusivamente en pendiente_aprobacion (sin activar SECOP, SIA ni respuestas automáticas)
      const id = solicitudesRepo.crear({
        contrato: datos.contrato,
        contratista: datos.contratista,
        correo: datos.correo,
        numeroPago: datos.numeroPago,
        numeroActa: datos.numeroActa,
        origenDocumental: 'SECOP'
      });

      if (correosRepo && typeof correosRepo.registrar === 'function') {
        correosRepo.registrar({
          mailbox,
          uid: correo.id,
          messageIdHash: fingerprint,
          remitente: correo.from,
          asunto: correo.subject,
          solicitudId: id
        });
      }

      // Solo marcar leído si explícitamente IMAP_READ_ONLY='false' (por defecto NO altera el buzón)
      if (process.env.IMAP_READ_ONLY === 'false') {
        await marcarLeidoFn(correo.id);
      }

      emitirFn('solicitud:nueva', {
        solicitudId: id,
        contrato: datos.contrato,
        contratista: datos.contratista,
        confianza: datos.confianza
      });

      log.info(`✅ Solicitud #${id} creada en pendiente_aprobacion (contrato: ${datos.contrato})`);
      procesados++;
    } catch (error) {
      log.error(`Error procesando correo de ${correo.from}: ${error.message}`);
    }
  }

  return { procesados, duplicadosOmitidos, totalRevisados: correos.length };
}

module.exports = { procesarRevisionCorreo, computeCorreoFingerprint };
