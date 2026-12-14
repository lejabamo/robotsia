/**
 * Pruebas unitarias y de contrato — PREPROD-01 Controles Granulares Fail-Closed
 */
const {
  evaluateIntegrationPolicy,
  getIntegrationStatus,
  evaluateEmailImapAccess,
  evaluateEmailSmtpAccess,
  evaluateSecopAccess,
  evaluateSiaAccess
} = require('../../config/integration-controls');
const { enviarCorreo, leerCorreos } = require('../../services/email-service');
const { procesarRevisionCorreo } = require('../../workers/email-worker');
const { procesarEnvioFirma, procesarEnvioContratista } = require('../../workers/notification-worker');
const { procesarDescargaSecop } = require('../../workers/secop-worker');
const { descargarDocumentosSecop } = require('../../playwright/secop-download');
const { cargarDocumentosSIA } = require('../../playwright/sia-upload');

describe('PREPROD-01 — Controles Granulares de Integración (Fail-Closed)', () => {
  test('01. Valores ausentes o vacíos aplican Fail-Closed (todo bloqueado y DRY_RUN activo)', () => {
    const status = getIntegrationStatus({});
    expect(status.bloqueoMaestro).toBe(true);
    expect(status.emailImap).toBe(false);
    expect(status.emailSmtp).toBe(false);
    expect(status.secop).toBe(false);
    expect(status.siaNavegacion).toBe(false);
    expect(status.siaCargaReal).toBe(false);
    expect(status.siaDryRun).toBe(true);
    expect(status.destinatariosPermitidosCount).toBe(0);
  });

  test('02. BLOCK_EXTERNAL_INTEGRATIONS=true prevalece sobre TODOS los permisos individuales', () => {
    const env = {
      APP_ENV: 'preprod',
      BLOCK_EXTERNAL_INTEGRATIONS: 'true',
      ENABLE_EMAIL_IMAP: 'true',
      DISABLE_EMAIL_POLLING: 'false',
      ENABLE_EMAIL_SMTP: 'true',
      ENABLE_SECOP_INTEGRATION: 'true',
      ENABLE_SIA_INTEGRATION: 'true',
      ENABLE_SIA_UPLOAD: 'true',
      SIA_DRY_RUN: 'false',
      ALLOWED_EMAIL_RECIPIENTS: 'piloto@cauca.gov.co'
    };
    const status = getIntegrationStatus(env);
    expect(status.bloqueoMaestro).toBe(true);
    expect(status.emailImap).toBe(false);
    expect(status.emailSmtp).toBe(false);
    expect(status.secop).toBe(false);
    expect(status.siaNavegacion).toBe(false);
    expect(status.siaCargaReal).toBe(false);

    expect(evaluateEmailImapAccess(env).allowed).toBe(false);
    expect(evaluateEmailSmtpAccess('piloto@cauca.gov.co', env).allowed).toBe(false);
    expect(evaluateSecopAccess(env).allowed).toBe(false);
    expect(evaluateSiaAccess({ requireRealUpload: false }, env).allowed).toBe(false);
    expect(evaluateSiaAccess({ requireRealUpload: true }, env).allowed).toBe(false);
  });

  test('03. Configuraciones inválidas o contradictorias fallan cerrado (Fail-Closed)', () => {
    const invalidEnv = {
      BLOCK_EXTERNAL_INTEGRATIONS: 'no',
      ENABLE_SECOP_INTEGRATION: '1',
      ENABLE_SIA_INTEGRATION: 'yes',
      ENABLE_SIA_UPLOAD: 'true',
      SIA_DRY_RUN: '0',
      ALLOWED_EMAIL_RECIPIENTS: 'correo-invalido'
    };
    const policy = evaluateIntegrationPolicy(invalidEnv);
    expect(policy.efectivo.bloqueoMaestro).toBe(true);
    expect(policy.efectivo.secop).toBe(false);
    expect(policy.efectivo.siaNavegacion).toBe(false);
    expect(policy.efectivo.siaCargaReal).toBe(false);
    expect(policy.efectivo.siaDryRun).toBe(true);
    expect(policy.efectivo.configWarnings.length).toBeGreaterThanOrEqual(4);

    // Contradicción: ENABLE_SIA_UPLOAD=true sin ENABLE_SIA_INTEGRATION=true
    const uploadWithoutNav = evaluateIntegrationPolicy({
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_SIA_INTEGRATION: 'false',
      ENABLE_SIA_UPLOAD: 'true',
      SIA_DRY_RUN: 'false'
    });
    expect(uploadWithoutNav.efectivo.siaCargaReal).toBe(false);
    expect(uploadWithoutNav.efectivo.configWarnings).toContain('CONTRADICTION:ENABLE_SIA_UPLOAD_REQUIRES_ENABLE_SIA_INTEGRATION');

    // Contradicción: ENABLE_SIA_UPLOAD=true con SIA_DRY_RUN=true -> DRY_RUN gana
    const uploadWithDryRun = evaluateSiaAccess({ requireRealUpload: true }, {
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_SIA_INTEGRATION: 'true',
      ENABLE_SIA_UPLOAD: 'true',
      SIA_DRY_RUN: 'true'
    });
    expect(uploadWithDryRun.allowed).toBe(false);
    expect(uploadWithDryRun.code).toBe('SIA_DRY_RUN_ACTIVE');
    expect(uploadWithDryRun.dryRun).toBe(true);
  });

  test('04. Navegación SIA está estrictamente separada de carga real SIA', () => {
    const navOnlyEnv = {
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_SIA_INTEGRATION: 'true',
      ENABLE_SIA_UPLOAD: 'false',
      SIA_DRY_RUN: 'true'
    };
    expect(evaluateSiaAccess({ requireRealUpload: false }, navOnlyEnv).allowed).toBe(true);
    expect(evaluateSiaAccess({ requireRealUpload: true }, navOnlyEnv).allowed).toBe(false);
    expect(evaluateSiaAccess({ requireRealUpload: true }, navOnlyEnv).code).toBe('SIA_DRY_RUN_ACTIVE');

    const realUploadEnv = {
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_SIA_INTEGRATION: 'true',
      ENABLE_SIA_UPLOAD: 'true',
      SIA_DRY_RUN: 'false'
    };
    expect(evaluateSiaAccess({ requireRealUpload: true }, realUploadEnv).allowed).toBe(true);
  });

  test('05. Lista blanca ALLOWED_EMAIL_RECIPIENTS bloquea envíos fuera de lista o con lista vacía', () => {
    const emptyAllowlist = {
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_EMAIL_SMTP: 'true',
      ALLOWED_EMAIL_RECIPIENTS: ''
    };
    expect(evaluateEmailSmtpAccess('cualquiera@cauca.gov.co', emptyAllowlist)).toMatchObject({
      allowed: false,
      code: 'EMAIL_ALLOWLIST_EMPTY'
    });

    const restricted = {
      BLOCK_EXTERNAL_INTEGRATIONS: 'false',
      ENABLE_EMAIL_SMTP: 'true',
      ALLOWED_EMAIL_RECIPIENTS: 'piloto1@cauca.gov.co, piloto2@gmail.com'
    };
    expect(evaluateEmailSmtpAccess('piloto1@cauca.gov.co', restricted).allowed).toBe(true);
    expect(evaluateEmailSmtpAccess('externo@otrodominio.com', restricted)).toMatchObject({
      allowed: false,
      code: 'RECIPIENT_NOT_IN_ALLOWLIST'
    });
    expect(evaluateEmailSmtpAccess('piloto1@cauca.gov.co, externo@otrodominio.com', restricted)).toMatchObject({
      allowed: false,
      code: 'RECIPIENT_NOT_IN_ALLOWLIST'
    });
  });

  test('06. Servicios y workers bloquean ejecuciones reales y jobs pendientes sin evadir controles', async () => {
    const saved = {
      BLOCK_EXTERNAL_INTEGRATIONS: process.env.BLOCK_EXTERNAL_INTEGRATIONS,
      ENABLE_EMAIL_IMAP: process.env.ENABLE_EMAIL_IMAP,
      ENABLE_EMAIL_SMTP: process.env.ENABLE_EMAIL_SMTP,
      ENABLE_SECOP_INTEGRATION: process.env.ENABLE_SECOP_INTEGRATION,
      ENABLE_SIA_INTEGRATION: process.env.ENABLE_SIA_INTEGRATION,
      ENABLE_SIA_UPLOAD: process.env.ENABLE_SIA_UPLOAD,
      SIA_DRY_RUN: process.env.SIA_DRY_RUN,
      ALLOWED_EMAIL_RECIPIENTS: process.env.ALLOWED_EMAIL_RECIPIENTS
    };

    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'false';
    process.env.ENABLE_EMAIL_IMAP = 'false';
    process.env.ENABLE_EMAIL_SMTP = 'false';
    process.env.ENABLE_SECOP_INTEGRATION = 'false';
    process.env.ENABLE_SIA_INTEGRATION = 'false';
    process.env.ENABLE_SIA_UPLOAD = 'false';
    process.env.SIA_DRY_RUN = 'true';
    process.env.ALLOWED_EMAIL_RECIPIENTS = '';

    try {
      // email-service bloquea SMTP e IMAP
      await expect(enviarCorreo({ to: 'x@cauca.gov.co', subject: 'Test', body: 'Body' }))
        .rejects.toThrow(/SMTP_BLOCKED:EMAIL_SMTP_DISABLED/);
      expect(await leerCorreos()).toEqual([]);

      // email-worker bloquea job pendiente sin reintento
      const auditEmail = { registrar: jest.fn() };
      const emailRes = await procesarRevisionCorreo({ data: {} }, { auditoria: auditEmail });
      expect(emailRes).toMatchObject({ procesados: 0, bloqueado: true, integracionDeshabilitada: true });

      // notification-worker bloquea envío sin lanzar retry infinito
      const mockSol = { obtener: () => ({ contrato: '1731-2026', contratista: 'Demo', correo_solicitante: 'no@permitido.com', numero_pago: '5' }) };
      const auditNotif = { registrar: jest.fn() };
      const sendSpy = jest.fn();
      const firmaRes = await procesarEnvioFirma({ data: { solicitudId: 1 } }, { solicitudes: mockSol, auditoria: auditNotif, enviarCorreo: sendSpy });
      const contRes = await procesarEnvioContratista({ data: { solicitudId: 1 } }, { solicitudes: mockSol, auditoria: auditNotif, enviarCorreo: sendSpy });
      expect(firmaRes.bloqueado).toBe(true);
      expect(contRes.bloqueado).toBe(true);
      expect(sendSpy).not.toHaveBeenCalled();

      // secop-worker y secop-download bloquean cuando ENABLE_SECOP_INTEGRATION=false (aunque BLOCK_EXTERNAL_INTEGRATIONS=false)
      const secopTrans = jest.fn(async () => ({}));
      const secopRes = await procesarDescargaSecop(
        { data: { solicitudId: 99, contrato: '1731-2026' } },
        { auditoria: { registrar: jest.fn() }, transicionar: secopTrans }
      );
      expect(secopRes).toMatchObject({ exito: false, bloqueado: true, faseBloqueo: 'descarga', progresoBloqueo: 20 });
      await expect(descargarDocumentosSecop('1731-2026', '/tmp/no-usar'))
        .rejects.toThrow(/SECOP_INTEGRATION_DISABLED/);

      // sia-upload bloquea en servicio directo
      await expect(cargarDocumentosSIA('1731-2026', {}))
        .rejects.toThrow(/SIA_INTEGRATION_DISABLED/);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('07. DELIVERY-01 — email-worker en modo IMAP_READ_ONLY=true evita duplicados sin marcar mensajes como leídos', async () => {
    const prevBlock = process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    const prevImap = process.env.ENABLE_EMAIL_IMAP;
    const prevPoll = process.env.DISABLE_EMAIL_POLLING;
    const prevReadOnly = process.env.IMAP_READ_ONLY;

    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'false';
    process.env.ENABLE_EMAIL_IMAP = 'true';
    process.env.DISABLE_EMAIL_POLLING = 'false';
    process.env.IMAP_READ_ONLY = 'true';

    try {
      const seenHashes = new Set();
      const createdSolicitudes = [];
      const markSeenSpy = jest.fn();
      const fakeCorreos = [{
        id: 501,
        messageId: '<msg-piloto-501@cauca.gov.co>',
        mailbox: 'INBOX',
        from: 'ingeniero.piloto@cauca.gov.co',
        subject: 'Solicitud certificado SIA contrato 2026-OPS-010 cuenta 2',
        body: 'Solicito certificado SIA Observa para el contrato 2026-OPS-010 pago 2.'
      }];

      const deps = {
        auditoria: { registrar: jest.fn() },
        solicitudes: {
          crear: jest.fn((data) => {
            createdSolicitudes.push(data);
            return createdSolicitudes.length;
          })
        },
        correosProcesados: {
          yaProcesado: (mb, h) => seenHashes.has(`${mb}:${h}`),
          registrar: ({ mailbox, messageIdHash }) => seenHashes.add(`${mailbox}:${messageIdHash}`)
        },
        leerCorreos: jest.fn(async () => fakeCorreos),
        marcarComoLeido: markSeenSpy,
        esSolicitudCertificado: () => true,
        extraerDatosCorreo: async () => ({
          contrato: '2026-OPS-010',
          contratista: 'Contratista Piloto',
          correo: 'ingeniero.piloto@cauca.gov.co',
          numeroPago: '2',
          numeroActa: 'ACTA-02',
          confianza: 90
        }),
        emitirEvento: jest.fn()
      };

      // Ciclo 1: crea exactamente 1 solicitud pendiente_aprobacion, NO marca \Seen
      const r1 = await procesarRevisionCorreo({ data: {} }, deps);
      expect(r1).toMatchObject({ procesados: 1, duplicadosOmitidos: 0, totalRevisados: 1 });
      expect(createdSolicitudes).toHaveLength(1);
      expect(markSeenSpy).not.toHaveBeenCalled();

      // Ciclo 2 sobre el mismo mensaje no marcado: deduplica idempotente sin crear duplicados
      const r2 = await procesarRevisionCorreo({ data: {} }, deps);
      expect(r2).toMatchObject({ procesados: 0, duplicadosOmitidos: 1, totalRevisados: 1 });
      expect(createdSolicitudes).toHaveLength(1);
      expect(markSeenSpy).not.toHaveBeenCalled();
    } finally {
      if (prevBlock === undefined) delete process.env.BLOCK_EXTERNAL_INTEGRATIONS; else process.env.BLOCK_EXTERNAL_INTEGRATIONS = prevBlock;
      if (prevImap === undefined) delete process.env.ENABLE_EMAIL_IMAP; else process.env.ENABLE_EMAIL_IMAP = prevImap;
      if (prevPoll === undefined) delete process.env.DISABLE_EMAIL_POLLING; else process.env.DISABLE_EMAIL_POLLING = prevPoll;
      if (prevReadOnly === undefined) delete process.env.IMAP_READ_ONLY; else process.env.IMAP_READ_ONLY = prevReadOnly;
    }
  });

  test('08. DELIVERY-01 — Ausencia de dependencias personales (Leonardo Javier / correos personales) en SECOP y correo', () => {
    const fs = require('fs');
    const path = require('path');
    const secopSrc = fs.readFileSync(path.resolve(__dirname, '../../playwright/secop-download.js'), 'utf8');
    const emailSrc = fs.readFileSync(path.resolve(__dirname, '../../services/email-service.js'), 'utf8');
    expect(secopSrc).not.toMatch(/Leonardo Javier/i);
    expect(secopSrc).not.toContain('1311-2026');
    expect(secopSrc).toContain('SECOP_ENTITY_NAME');
    expect(emailSrc).not.toMatch(/leonardo\.bastidas/i);
    expect(emailSrc).toContain('IMAP_READ_ONLY');
  });
});
