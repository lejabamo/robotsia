/**
 * ============================================
 * Servicio de Correo — Dual Mode
 * ============================================
 * Soporta dos modos de operación según el entorno:
 *
 * 1. SMTP_HOST=mailpit (default en dev/pruebas)
 *    → Envía correos a Mailpit (capturable en http://localhost:8025)
 *    → Para leer correos entrantes usa polling de la carpeta de pruebas
 *
 * 2. SMTP_HOST=smtp.gmail.com (producción Gmail)
 *    → Usa nodemailer con OAuth2 o App Password de Gmail
 *    → Para leer correos usa Gmail API (imap/googleapis)
 *
 * Principio SOLID: Abierto/Cerrado — se puede agregar un nuevo
 * proveedor de correo sin modificar los workers.
 */

const nodemailer = require('nodemailer');
// googleapis se carga de forma lazy solo en modo producción Gmail
const path = require('path');
const fs = require('fs');
const config = require('../config/env');
const { evaluateEmailSmtpAccess, evaluateEmailImapAccess } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('EMAIL');

// ==========================================
// Transporte SMTP (Mailpit en dev, Gmail en prod)
// ==========================================
let transporter = null;

/**
 * Crea o reutiliza el transporte SMTP configurado.
 * Se configura automáticamente según SMTP_HOST del entorno.
 */
function getTransporter() {
  if (transporter) return transporter;

  const smtpAuthMode = String(process.env.SMTP_AUTH_MODE || 'password').trim().toLowerCase();
  if (smtpAuthMode !== 'password' && smtpAuthMode !== 'none') {
    throw new Error(`SMTP_AUTH_MODE_NOT_SUPPORTED: Modo SMTP "${smtpAuthMode}" no implementado en RC2 (use "password" o "none")`);
  }

  let smtpHost = process.env.SMTP_HOST || 'localhost';
  if (smtpHost === 'mailpit' && !fs.existsSync('/.dockerenv')) {
    smtpHost = 'localhost';
  }
  const smtpPort = parseInt(process.env.SMTP_PORT || '587', 10);
  const smtpUser = process.env.SMTP_USER || process.env.IMAP_USER || '';
  const smtpPass = process.env.SMTP_PASS || process.env.IMAP_PASS || '';
  const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;
  const smtpTlsReject = process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false';

  if (process.env.BLOCK_EXTERNAL_INTEGRATIONS !== 'false' && smtpHost !== 'mailpit' && smtpHost !== 'localhost') {
    throw new Error(`Envío SMTP externo bloqueado por interruptor maestro (host: ${smtpHost})`);
  }

  if (smtpHost === 'mailpit' || smtpHost === 'localhost') {
    log.info(`📧 Correo configurado en modo LOCAL → ${smtpHost}:${smtpPort}`);
    transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: false,
      ignoreTLS: true,
    });
  } else {
    log.info(`📧 Correo configurado en modo SMTP (${smtpHost}:${smtpPort}, secure=${smtpSecure}, authMode=${smtpAuthMode})`);
    transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      requireTLS: process.env.SMTP_TLS !== 'false' && !smtpSecure,
      tls: { rejectUnauthorized: smtpTlsReject },
      auth: (smtpAuthMode === 'password' && smtpUser) ? { user: smtpUser, pass: smtpPass } : undefined,
    });
  }

  return transporter;
}

function resetTransporter() {
  transporter = null;
}

// ==========================================
// Función principal: Enviar correo
// ==========================================

/**
 * Envía un correo electrónico.
 *
 * @param {Object} options
 * @param {string} options.to - Destinatario
 * @param {string} options.subject - Asunto
 * @param {string} options.body - Cuerpo del correo (HTML o texto plano)
 * @param {boolean} options.html - Si es true, el cuerpo se envía como HTML
 * @param {Array}  options.adjuntos - Archivos adjuntos [{nombre, ruta, mimeType}]
 * @returns {Promise<Object>} Resultado del envío
 */
async function enviarCorreo(options = {}) {
  const to = options.to || options.para;
  const subject = options.subject || options.asunto;
  const body = options.body || options.cuerpo || '';
  const html = options.html || false;
  const adjuntos = options.adjuntos || options.attachments || [];

  const smtpDecision = evaluateEmailSmtpAccess(to);
  if (!smtpDecision.allowed) {
    log.warn(`🚫 Envío SMTP bloqueado (${smtpDecision.code}): ${smtpDecision.reason}`);
    const err = new Error(`SMTP_BLOCKED:${smtpDecision.code} — ${smtpDecision.reason}`);
    err.code = smtpDecision.code;
    err.blocked = true;
    throw err;
  }

  log.info(`Enviando correo autorizado a ${smtpDecision.targets.join(', ')}: "${subject}"`);

  // Modo simulador completo (sin red), a menos que estemos usando Mailpit localmente
  const smtpHost = process.env.SMTP_HOST || 'localhost';
  if (process.env.SIMULATION_MODE === 'true' && smtpHost !== 'mailpit' && smtpHost !== 'localhost') {
    log.info(`[SIMULADOR] Correo simulado a destinatario en lista blanca`);
    return { exito: true, simulado: true, messageId: `sim-${Date.now()}`, to, subject };
  }

  const mail = getTransporter();
  const from = process.env.SMTP_FROM || process.env.SMTP_USER || process.env.IMAP_USER || process.env.GMAIL_USER || 'no-reply@sia.local';

  try {
    const mailOptions = {
      from: `"RobotSIA Observa" <${from}>`,
      to,
      subject,
      [html ? 'html' : 'text']: body,
      attachments: adjuntos
        .map(adj => {
          let rutaFisica = adj.ruta;
          if (rutaFisica.startsWith('/storage') || rutaFisica.startsWith('\\storage')) {
            rutaFisica = path.join(process.cwd(), rutaFisica);
          }
          return {
            filename: adj.nombre || path.basename(rutaFisica),
            path: rutaFisica,
            contentType: adj.mimeType || 'application/octet-stream',
          };
        })
        .filter(adj => fs.existsSync(adj.path)),
    };

    const info = await mail.sendMail(mailOptions);
    log.info(`✅ Correo enviado exitosamente a ${to} (ID: ${info.messageId})`);

    return { exito: true, messageId: info.messageId, to, subject };
  } catch (error) {
    log.error(`Error enviando correo a ${to}: ${error.message}`);
    throw error;
  }
}

// ==========================================
// Lectura de correos entrantes
// ==========================================

/**
 * Lee correos de la bandeja de entrada.
 *
 * En modo Mailpit: lee el API REST de Mailpit (http://mailpit:8025/api)
 * En modo Gmail:   usa googleapis para leer con IMAP/Gmail API
 *
 * @param {Object} filtros
 * @param {string} filtros.query  - (Gmail) Filtro de búsqueda ej: "subject:certificado is:unread"
 * @param {number} filtros.maxResults - Máximo de correos a leer
 * @returns {Promise<Array>} Lista de correos
 */
async function leerCorreos({ query = null, maxResults = 10 } = {}) {
  const imapDecision = evaluateEmailImapAccess();
  if (!imapDecision.allowed) {
    log.warn(`🚫 Lectura de correo bloqueada (${imapDecision.code}): ${imapDecision.reason}`);
    return [];
  }

  if (process.env.SIMULATION_MODE === 'true') {
    log.info('[SIMULADOR] Sin correos entrantes (modo simulador activo)');
    return [];
  }

  const imapHost = process.env.IMAP_HOST || '';
  const smtpHost = process.env.SMTP_HOST || '';

  if (!imapHost && (smtpHost === 'mailpit' || smtpHost === 'localhost')) {
    return leerCorreosMailpit(maxResults);
  }

  // Lectura IMAP estándar agnóstica de proveedor (solo lectura por defecto)
  return leerCorreosImap({ query: query || process.env.IMAP_SEARCH_CRITERIA || 'UNSEEN', maxResults });
}

/**
 * Lectura de correos capturados en Mailpit via REST API.
 * Mailpit expone: GET http://mailpit:8025/api/v1/messages
 */
async function leerCorreosMailpit(maxResults = 10) {
  const host = process.env.SMTP_HOST || 'mailpit';
  const webPort = 8025;
  const url = `http://${host}:${webPort}/api/v1/messages`;

  log.info(`Leyendo correos desde Mailpit: ${url}`);

  try {
    // Usamos fetch nativo (Node 18+)
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Mailpit respondió con status ${response.status}`);

    const data = await response.json();
    const mensajes = data.messages || [];

    log.info(`${mensajes.length} correo(s) en Mailpit`);

    return mensajes.slice(0, maxResults).map(m => ({
      id: m.ID,
      subject: m.Subject || '',
      from: m.From?.Address || '',
      date: m.Date || '',
      snippet: m.Snippet || '',
      body: '', // Mailpit requiere llamada adicional para el body completo
      adjuntos: [],
    }));
  } catch (error) {
    log.error(`Error leyendo Mailpit: ${error.message}`);
    return [];
  }
}

/**
 * Lectura IMAP agnóstica de proveedor (Microsoft 365/Exchange, Google Workspace, Zimbra o IMAP estándar).
 * Por defecto abre el buzón en modo SOLO LECTURA (IMAP_READ_ONLY !== 'false'):
 * JAMÁS elimina, mueve ni marca mensajes como leídos (\Seen).
 */
async function leerCorreosImap({ query = 'UNSEEN', maxResults = 10 }) {
  const imapDecision = evaluateEmailImapAccess();
  if (!imapDecision.allowed || process.env.SIMULATION_MODE === 'true') {
    log.warn(`🚫 Lectura IMAP bloqueada (${imapDecision.code || 'SIMULATION_MODE'})`);
    return [];
  }

  const authMode = String(process.env.IMAP_AUTH_MODE || 'password').trim().toLowerCase();
  if (authMode !== 'password') {
    throw new Error(`IMAP_AUTH_MODE_NOT_SUPPORTED: Modo IMAP "${authMode}" no implementado en RC2 (autenticación soportada: "password"; para OAuth2/XOAUTH2 se requiere extensión futura)`);
  }

  const imap = require('imap-simple');
  const simpleParser = require('mailparser').simpleParser;

  const imapHost = String(process.env.IMAP_HOST || '').trim();
  const imapPort = parseInt(process.env.IMAP_PORT || '993', 10);
  const imapTls = process.env.IMAP_TLS !== 'false';
  const mailbox = String(process.env.IMAP_MAILBOX || 'INBOX').trim() || 'INBOX';
  const readOnly = process.env.IMAP_READ_ONLY !== 'false';

  const imapConfig = {
    imap: {
      user: process.env.IMAP_USER,
      password: process.env.IMAP_PASS,
      host: imapHost,
      port: imapPort,
      tls: imapTls,
      tlsOptions: { rejectUnauthorized: process.env.IMAP_REJECT_UNAUTHORIZED === 'false' ? false : true },
      authTimeout: parseInt(process.env.IMAP_AUTH_TIMEOUT_MS || '30000', 10)
    }
  };

  if (!imapConfig.imap.host || !imapConfig.imap.user || !imapConfig.imap.password) {
    log.warn('Parámetros IMAP incompletos (IMAP_HOST, IMAP_USER o IMAP_PASS). Omitiendo lectura.');
    return [];
  }

  let connection;
  try {
    connection = await imap.connect(imapConfig);
    await connection.openBox(mailbox, readOnly);

    const searchCriteria = [query || 'UNSEEN'];
    const fromFilter = String(process.env.IMAP_FROM_FILTER || '').trim();
    const subjectFilter = String(process.env.IMAP_SUBJECT_FILTER || '').trim();
    if (fromFilter) searchCriteria.push(['FROM', fromFilter]);
    if (subjectFilter) searchCriteria.push(['SUBJECT', subjectFilter]);

    const fetchOptions = {
      bodies: [''],
      markSeen: false,
      struct: true
    };

    const messages = await connection.search(searchCriteria, fetchOptions);
    log.info(`${messages.length} correo(s) encontrados en IMAP (${imapHost}/${mailbox}, readOnly=${readOnly})`);

    const correos = [];
    const limit = Math.min(messages.length, maxResults);

    for (let i = 0; i < limit; i++) {
      const msg = messages[i];
      const all = msg.parts.find(part => part.which === '');
      const parsed = await simpleParser(all.body);

      correos.push({
        id: msg.attributes.uid,
        messageId: parsed.messageId || null,
        mailbox,
        subject: parsed.subject || '',
        from: parsed.from?.value?.[0]?.address || '',
        date: parsed.date || new Date(),
        body: parsed.text || '',
        adjuntos: []
      });
    }

    return correos;
  } catch (error) {
    log.error(`Error leyendo correos IMAP (${imapHost}): ${error.message}`);
    return [];
  } finally {
    if (connection) {
      try { connection.end(); } catch (_e) {}
    }
  }
}

/**
 * Marca un correo como leído ÚNICAMENTE si IMAP_READ_ONLY='false' de forma explícita.
 * En pruebas iniciales institucionales (IMAP_READ_ONLY=true por defecto), jamás altera el buzón.
 */
async function marcarComoLeido(messageId) {
  const imapDecision = evaluateEmailImapAccess();
  if (!imapDecision.allowed || process.env.SIMULATION_MODE === 'true') {
    return { modified: false, reason: 'IMAP_DISABLED' };
  }
  if (process.env.IMAP_READ_ONLY !== 'false') {
    log.info(`🔒 IMAP_READ_ONLY=true: no se marca como leído el mensaje UID ${messageId} (buzón intacto)`);
    return { modified: false, reason: 'IMAP_READ_ONLY_ACTIVE' };
  }

  const imapHost = String(process.env.IMAP_HOST || '').trim();
  if (!imapHost || !process.env.IMAP_USER || !process.env.IMAP_PASS) {
    return { modified: false, reason: 'IMAP_CONFIG_INCOMPLETE' };
  }

  const imap = require('imap-simple');
  const mailbox = String(process.env.IMAP_MAILBOX || 'INBOX').trim() || 'INBOX';
  const imapConfig = {
    imap: {
      user: process.env.IMAP_USER,
      password: process.env.IMAP_PASS,
      host: imapHost,
      port: parseInt(process.env.IMAP_PORT || '993', 10),
      tls: process.env.IMAP_TLS !== 'false',
      tlsOptions: { rejectUnauthorized: process.env.IMAP_REJECT_UNAUTHORIZED === 'false' ? false : true },
      authTimeout: parseInt(process.env.IMAP_AUTH_TIMEOUT_MS || '30000', 10)
    }
  };

  let connection;
  try {
    connection = await imap.connect(imapConfig);
    await connection.openBox(mailbox, false);
    await connection.addFlags(messageId, '\\Seen');
    log.info(`Correo UID ${messageId} marcado como leído en ${mailbox}`);
    return { modified: true };
  } catch (error) {
    log.error(`Error al marcar como leído (IMAP): ${error.message}`);
    return { modified: false, error: error.message };
  } finally {
    if (connection) {
      try { connection.end(); } catch (_e) {}
    }
  }
}

/**
 * Verificación bajo demanda de conectividad IMAP o SMTP (sin enviar correos ni modificar buzón).
 */
async function verificarConectividadCorreo({ tipo = 'imap' } = {}) {
  if (tipo === 'imap') {
    const decision = evaluateEmailImapAccess();
    if (!decision.allowed) return { ok: false, bloqueado: true, code: decision.code, reason: decision.reason };
    const authMode = String(process.env.IMAP_AUTH_MODE || 'password').trim().toLowerCase();
    if (authMode !== 'password') {
      return { ok: false, code: 'IMAP_AUTH_MODE_NOT_SUPPORTED', reason: `Modo "${authMode}" no implementado en RC2` };
    }
    const imap = require('imap-simple');
    const host = String(process.env.IMAP_HOST || '').trim();
    const mailbox = String(process.env.IMAP_MAILBOX || 'INBOX').trim() || 'INBOX';
    if (!host || !process.env.IMAP_USER || !process.env.IMAP_PASS) {
      return { ok: false, code: 'IMAP_CONFIG_INCOMPLETE', reason: 'Faltan IMAP_HOST, IMAP_USER o IMAP_PASS' };
    }
    let conn;
    try {
      conn = await imap.connect({
        imap: {
          user: process.env.IMAP_USER,
          password: process.env.IMAP_PASS,
          host,
          port: parseInt(process.env.IMAP_PORT || '993', 10),
          tls: process.env.IMAP_TLS !== 'false',
          tlsOptions: { rejectUnauthorized: process.env.IMAP_REJECT_UNAUTHORIZED === 'false' ? false : true },
          authTimeout: parseInt(process.env.IMAP_AUTH_TIMEOUT_MS || '15000', 10)
        }
      });
      const box = await conn.openBox(mailbox, true);
      return { ok: true, tipo: 'imap', host, mailbox, readOnly: true, totalMensajes: box?.messages?.total ?? null };
    } finally {
      if (conn) { try { conn.end(); } catch (_e) {} }
    }
  }

  if (tipo === 'smtp') {
    const { evaluateIntegrationPolicy } = require('../config/integration-controls');
    const policy = evaluateIntegrationPolicy();
    if (policy.efectivo.bloqueoMaestro) {
      return { ok: false, bloqueado: true, code: 'MASTER_KILL_SWITCH:BLOCK_EXTERNAL_INTEGRATIONS' };
    }
    if (!policy.efectivo.emailSmtp) {
      return { ok: false, bloqueado: true, code: 'EMAIL_SMTP_DISABLED' };
    }
    resetTransporter();
    const mail = getTransporter();
    await mail.verify();
    return {
      ok: true,
      tipo: 'smtp',
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      destinatariosPermitidosCount: policy.efectivo.destinatariosPermitidosCount
    };
  }

  throw new Error(`Tipo de verificación no soportado: ${tipo}`);
}

module.exports = {
  enviarCorreo,
  leerCorreos,
  marcarComoLeido,
  verificarConectividadCorreo,
  resetTransporter,
};
