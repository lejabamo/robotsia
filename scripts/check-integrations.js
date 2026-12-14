#!/usr/bin/env node
/**
 * Herramienta de diagnóstico bajo demanda para ingenieros de despliegue (RobotSIA 2.1 RC2).
 * Nunca expone contraseñas ni secretos en salida estándar.
 *
 * Modos:
 *   status              -> Verifica política efectiva Fail-Closed, SQLite y estado general (solo lectura)
 *   test-imap           -> Prueba conectividad y autenticación IMAP en modo SOLO LECTURA (MAIL-01)
 *   test-smtp           -> Prueba conectividad y autenticación SMTP sin enviar correo (MAIL-01)
 *   send-test <destino> -> Envía un correo de prueba restringido a ALLOWED_EMAIL_RECIPIENTS (MAIL-03)
 */
'use strict';

const Database = require('better-sqlite3');
const { getIntegrationStatus, evaluateEmailSmtpAccess } = require('../src/config/integration-controls');
const { verificarConectividadCorreo, enviarCorreo } = require('../src/services/email-service');

async function main() {
  const mode = process.argv[2] || 'status';

  if (mode === 'status') {
    const status = getIntegrationStatus();
    const dbPath = process.env.DB_PATH || '/storage/auditoria_preprod.db';
    let dbReport = { ok: false, path: dbPath };
    try {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      dbReport = {
        ok: db.pragma('integrity_check', { simple: true }) === 'ok',
        path: dbPath,
        solicitudes: db.prepare('SELECT count(*) c FROM solicitudes').get().c,
        expedientes: db.prepare('SELECT count(*) c FROM expedientes_sia').get().c,
        usuarios: db.prepare('SELECT count(*) c FROM usuarios').get().c,
        auditoria: db.prepare('SELECT count(*) c FROM auditoria').get().c
      };
      db.close();
    } catch (err) {
      dbReport = { ok: false, path: dbPath, error: err.message };
    }

    console.log(JSON.stringify({
      entorno: status.entorno,
      integraciones: status,
      configuracionCorreo: {
        imapHostConfigurado: Boolean(process.env.IMAP_HOST),
        imapPort: process.env.IMAP_PORT || '993',
        imapMailbox: process.env.IMAP_MAILBOX || 'INBOX',
        imapReadOnly: process.env.IMAP_READ_ONLY !== 'false',
        imapAuthMode: process.env.IMAP_AUTH_MODE || 'password',
        smtpHostConfigurado: Boolean(process.env.SMTP_HOST),
        smtpPort: process.env.SMTP_PORT || '587',
        smtpAuthMode: process.env.SMTP_AUTH_MODE || 'password',
        allowlistCount: status.destinatariosPermitidosCount
      },
      configuracionSecop: {
        urlConfigurada: Boolean(process.env.SECOP_URL),
        usuarioConfigurado: Boolean(process.env.SECOP_USER),
        entidad: process.env.SECOP_ENTITY_NAME || 'GOBERNACIÓN DEL CAUCA'
      },
      configuracionSia: {
        urlConfigurada: Boolean(process.env.SIA_URL),
        usuarioConfigurado: Boolean(process.env.SIA_USER),
        dryRun: status.siaDryRun
      },
      database: dbReport
    }, null, 2));
    return;
  }

  if (mode === 'test-imap') {
    const res = await verificarConectividadCorreo({ tipo: 'imap' });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (mode === 'test-smtp') {
    const res = await verificarConectividadCorreo({ tipo: 'smtp' });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (mode === 'send-test') {
    const destino = process.argv[3] || '';
    const check = evaluateEmailSmtpAccess(destino);
    if (!check.allowed) {
      console.log(JSON.stringify({ ok: false, bloqueado: true, code: check.code, reason: check.reason }, null, 2));
      process.exitCode = 1;
      return;
    }
    const sent = await enviarCorreo({
      to: destino,
      subject: '[RobotSIA 2.1 RC2 PREPROD] Prueba controlada de envio SMTP (MAIL-03)',
      body: 'Mensaje de prueba tecnica generado manualmente desde el script de diagnostico de RobotSIA 2.1 RC2 (PREPROD). Destinatario verificado en lista blanca.'
    });
    console.log(JSON.stringify({ ok: true, result: sent }, null, 2));
    return;
  }

  console.error('Uso: node scripts/check-integrations.js [status|test-imap|test-smtp|send-test <correo>]');
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
  process.exitCode = 1;
});
