/**
 * Worker: Envío de correos (firma y contratista)
 */
const { enviarCorreo } = require('../services/email-service');
const { solicitudes, auditoria } = require('../config/database');
const { transicionar } = require('../queues/queue-manager');
const { evaluateEmailSmtpAccess } = require('../config/integration-controls');
const config = require('../config/env');

async function procesarEnvioFirma(job, deps = {}) {
  const { solicitudId } = job.data;
  const solicitudesRepo = deps.solicitudes || solicitudes;
  const auditoriaRepo = deps.auditoria || auditoria;
  const enviarFn = deps.enviarCorreo || enviarCorreo;
  const transicionarFn = deps.transicionar || transicionar;
  const solicitud = solicitudesRepo.obtener(solicitudId);

  const destino = process.env.CORREO_FIRMA || config.correoFirma;
  const smtpAccess = evaluateEmailSmtpAccess(destino);
  if (!smtpAccess.allowed) {
    if (auditoriaRepo && typeof auditoriaRepo.registrar === 'function') {
      auditoriaRepo.registrar(
        solicitudId,
        'EMAIL_SMTP',
        'INTEGRACION_DESHABILITADA',
        `Envío a firma bloqueado (${smtpAccess.code}): ${smtpAccess.reason}`,
        'warn'
      );
    }
    return { enviado: false, bloqueado: true, integracionDeshabilitada: true, motivo: smtpAccess.code };
  }

  await enviarFn({
    to: destino,
    subject: `Solicitud firma certificado — Contrato ${solicitud.contrato}`,
    body: `<p>Se adjunta certificado SIA Observa para firma.</p>
           <p><strong>Contrato:</strong> ${solicitud.contrato}<br>
           <strong>Contratista:</strong> ${solicitud.contratista}<br>
           <strong>Pago:</strong> ${solicitud.numero_pago}</p>
           <p>Favor agregar anexos y firmar.</p>`,
    html: true,
    adjuntos: solicitud.ruta_certificado ? [{
      nombre: `Certificado_${solicitud.contrato}.docx`,
      ruta: solicitud.ruta_certificado,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    }] : []
  });

  await transicionarFn(solicitudId, 'enviado_firma');
  return { enviado: true, destino };
}

async function procesarEnvioContratista(job, deps = {}) {
  const { solicitudId } = job.data;
  const solicitudesRepo = deps.solicitudes || solicitudes;
  const auditoriaRepo = deps.auditoria || auditoria;
  const enviarFn = deps.enviarCorreo || enviarCorreo;
  const transicionarFn = deps.transicionar || transicionar;
  const solicitud = solicitudesRepo.obtener(solicitudId);

  const destino = solicitud.correo_solicitante;
  const smtpAccess = evaluateEmailSmtpAccess(destino);
  if (!smtpAccess.allowed) {
    if (auditoriaRepo && typeof auditoriaRepo.registrar === 'function') {
      auditoriaRepo.registrar(
        solicitudId,
        'EMAIL_SMTP',
        'INTEGRACION_DESHABILITADA',
        `Envío a contratista bloqueado (${smtpAccess.code}): ${smtpAccess.reason}`,
        'warn'
      );
    }
    return { enviado: false, bloqueado: true, integracionDeshabilitada: true, motivo: smtpAccess.code };
  }

  await enviarFn({
    to: destino,
    subject: `Certificado SIA Observa — Contrato ${solicitud.contrato}`,
    body: `<p>Estimado/a <strong>${solicitud.contratista}</strong>,</p>
           <p>Adjunto encontrará el certificado SIA Observa firmado correspondiente al pago ${solicitud.numero_pago} del contrato ${solicitud.contrato}.</p>
           <p>Cordialmente,<br>${config.funcionario}<br>Gobernación del Cauca</p>`,
    html: true,
    adjuntos: solicitud.ruta_certificado ? [{
      nombre: `Certificado_Firmado_${solicitud.contrato}.pdf`,
      ruta: solicitud.ruta_certificado
    }] : []
  });

  await transicionarFn(solicitudId, 'finalizado');
  return { enviado: true, destino };
}

module.exports = { procesarEnvioFirma, procesarEnvioContratista };
