/**
 * ============================================
 * Controles Granulares de Integración (PREPROD-01)
 * ============================================
 * Política estrictamente Fail-Closed:
 * - BLOCK_EXTERNAL_INTEGRATIONS es el interruptor maestro de emergencia
 *   (valor por defecto: true; prevalece sobre todos los permisos individuales).
 * - Cada integración requiere habilitación explícita exactamente igual a 'true'.
 * - Valores ausentes, vacíos, inválidos o contradictorios cierran el acceso.
 * - SIA_INTEGRATION (navegación) está estrictamente separada de SIA_UPLOAD (carga real)
 *   y de SIA_DRY_RUN (true por defecto; solo 'false' exacto permite mutaciones remotas).
 * - ALLOWED_EMAIL_RECIPIENTS restringe todo envío SMTP a destinatarios autorizados.
 * - Nunca expone secretos ni contraseñas en salidas o logs.
 */

const EMAIL_SIMPLE_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseStrictBoolean(raw, failClosedDefault) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: failClosedDefault, valid: true, missing: true };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') {
    return { value: true, valid: true, missing: false };
  }
  if (normalized === 'false') {
    return { value: false, valid: true, missing: false };
  }
  return { value: failClosedDefault, valid: false, missing: false, invalidRaw: normalized };
}

function parseAllowedRecipients(raw) {
  if (!raw || typeof raw !== 'string') {
    return { recipients: [], invalidEntries: [] };
  }
  const tokens = raw
    .split(/[,;\s]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  const recipients = [];
  const invalidEntries = [];
  const seen = new Set();

  for (const token of tokens) {
    if (EMAIL_SIMPLE_REGEX.test(token)) {
      if (!seen.has(token)) {
        seen.add(token);
        recipients.push(token);
      }
    } else {
      invalidEntries.push(token);
    }
  }
  return { recipients, invalidEntries };
}

function extractEmailAddresses(rawTo) {
  if (!rawTo) return [];
  const list = Array.isArray(rawTo) ? rawTo : String(rawTo).split(/[,;]+/);
  return list
    .map(item => {
      const s = String(item || '').trim();
      const angle = s.match(/<([^>]+)>/);
      return (angle ? angle[1] : s).trim().toLowerCase();
    })
    .filter(Boolean);
}

function resolveAppEnvironment(env = process.env) {
  const explicit = String(env.APP_ENV || '').trim().toLowerCase();
  if (explicit) return explicit;
  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (nodeEnv === 'production') return 'production';
  if (nodeEnv === 'test') return 'isolated';
  return 'development';
}

function isRestrictedEnvironment(env = process.env) {
  const appEnv = resolveAppEnvironment(env);
  return appEnv === 'preprod' || appEnv === 'production' || String(env.NODE_ENV || '').toLowerCase() === 'production';
}

function evaluateIntegrationPolicy(env = process.env) {
  const warnings = [];
  const appEnv = resolveAppEnvironment(env);

  const masterBlock = parseStrictBoolean(env.BLOCK_EXTERNAL_INTEGRATIONS, true);
  if (!masterBlock.valid) warnings.push('INVALID_BOOL:BLOCK_EXTERNAL_INTEGRATIONS');

  const disablePolling = parseStrictBoolean(env.DISABLE_EMAIL_POLLING, false);
  if (!disablePolling.valid) warnings.push('INVALID_BOOL:DISABLE_EMAIL_POLLING');

  const emailImapFlag = parseStrictBoolean(env.ENABLE_EMAIL_IMAP, false);
  if (!emailImapFlag.valid) warnings.push('INVALID_BOOL:ENABLE_EMAIL_IMAP');

  const emailSmtpFlag = parseStrictBoolean(env.ENABLE_EMAIL_SMTP, false);
  if (!emailSmtpFlag.valid) warnings.push('INVALID_BOOL:ENABLE_EMAIL_SMTP');

  const secopFlag = parseStrictBoolean(env.ENABLE_SECOP_INTEGRATION, false);
  if (!secopFlag.valid) warnings.push('INVALID_BOOL:ENABLE_SECOP_INTEGRATION');

  const siaNavFlag = parseStrictBoolean(env.ENABLE_SIA_INTEGRATION, false);
  if (!siaNavFlag.valid) warnings.push('INVALID_BOOL:ENABLE_SIA_INTEGRATION');

  const siaUploadFlag = parseStrictBoolean(env.ENABLE_SIA_UPLOAD, false);
  if (!siaUploadFlag.valid) warnings.push('INVALID_BOOL:ENABLE_SIA_UPLOAD');

  const siaDryRunFlag = parseStrictBoolean(env.SIA_DRY_RUN, true);
  if (!siaDryRunFlag.valid) warnings.push('INVALID_BOOL:SIA_DRY_RUN');

  const allowlist = parseAllowedRecipients(env.ALLOWED_EMAIL_RECIPIENTS || '');
  if (allowlist.invalidEntries.length > 0) {
    warnings.push('INVALID_EMAIL_IN_ALLOWLIST');
  }

  // Contradicciones Fail-Closed
  if (siaUploadFlag.value && !siaNavFlag.value) {
    warnings.push('CONTRADICTION:ENABLE_SIA_UPLOAD_REQUIRES_ENABLE_SIA_INTEGRATION');
  }
  if (siaUploadFlag.value && siaDryRunFlag.value) {
    warnings.push('CONTRADICTION:ENABLE_SIA_UPLOAD_BLOCKED_BY_SIA_DRY_RUN');
  }
  if (emailImapFlag.value && disablePolling.value) {
    warnings.push('CONTRADICTION:ENABLE_EMAIL_IMAP_OVERRIDDEN_BY_DISABLE_EMAIL_POLLING');
  }

  const bloqueoMaestro = masterBlock.value !== false;
  const siaDryRun = siaDryRunFlag.value !== false;

  const efectivo = {
    bloqueoMaestro,
    emailImap: !bloqueoMaestro && !disablePolling.value && emailImapFlag.value,
    emailSmtp: !bloqueoMaestro && emailSmtpFlag.value,
    secop: !bloqueoMaestro && secopFlag.value,
    siaNavegacion: !bloqueoMaestro && siaNavFlag.value,
    siaCargaReal: !bloqueoMaestro && siaNavFlag.value && siaUploadFlag.value && !siaDryRun,
    siaDryRun,
    destinatariosPermitidosCount: allowlist.recipients.length,
    configWarnings: warnings
  };

  return {
    entorno: appEnv,
    restringido: isRestrictedEnvironment(env),
    flagsDeclarados: {
      BLOCK_EXTERNAL_INTEGRATIONS: masterBlock.value,
      DISABLE_EMAIL_POLLING: disablePolling.value,
      ENABLE_EMAIL_IMAP: emailImapFlag.value,
      ENABLE_EMAIL_SMTP: emailSmtpFlag.value,
      ENABLE_SECOP_INTEGRATION: secopFlag.value,
      ENABLE_SIA_INTEGRATION: siaNavFlag.value,
      ENABLE_SIA_UPLOAD: siaUploadFlag.value,
      SIA_DRY_RUN: siaDryRun
    },
    efectivo,
    allowlistRecipients: allowlist.recipients
  };
}

function getIntegrationStatus(env = process.env) {
  const policy = evaluateIntegrationPolicy(env);
  return {
    entorno: policy.entorno,
    ...policy.efectivo
  };
}

function evaluateEmailImapAccess(env = process.env) {
  const policy = evaluateIntegrationPolicy(env);
  if (policy.efectivo.bloqueoMaestro) {
    return { allowed: false, code: 'MASTER_KILL_SWITCH:BLOCK_EXTERNAL_INTEGRATIONS', reason: 'Interruptor maestro BLOCK_EXTERNAL_INTEGRATIONS activo' };
  }
  if (policy.flagsDeclarados.DISABLE_EMAIL_POLLING) {
    return { allowed: false, code: 'EMAIL_POLLING_DISABLED', reason: 'DISABLE_EMAIL_POLLING=true impide lectura IMAP' };
  }
  if (!policy.efectivo.emailImap) {
    return { allowed: false, code: 'EMAIL_IMAP_DISABLED', reason: 'ENABLE_EMAIL_IMAP no está habilitado explícitamente' };
  }
  return { allowed: true, code: 'ALLOWED', reason: 'Gmail IMAP habilitado' };
}

function evaluateEmailSmtpAccess(rawTo, env = process.env) {
  const policy = evaluateIntegrationPolicy(env);
  if (policy.efectivo.bloqueoMaestro) {
    return { allowed: false, code: 'MASTER_KILL_SWITCH:BLOCK_EXTERNAL_INTEGRATIONS', reason: 'Interruptor maestro BLOCK_EXTERNAL_INTEGRATIONS activo' };
  }
  if (!policy.efectivo.emailSmtp) {
    return { allowed: false, code: 'EMAIL_SMTP_DISABLED', reason: 'ENABLE_EMAIL_SMTP no está habilitado explícitamente' };
  }

  const targets = extractEmailAddresses(rawTo);
  if (targets.length === 0) {
    return { allowed: false, code: 'EMAIL_RECIPIENT_MISSING', reason: 'Destinatario de correo vacío o inválido' };
  }

  // Lista blanca obligatoria Fail-Closed: jamás enviar correos fuera de ALLOWED_EMAIL_RECIPIENTS
  const allowedSet = new Set(policy.allowlistRecipients);
  if (allowedSet.size === 0) {
    return { allowed: false, code: 'EMAIL_ALLOWLIST_EMPTY', reason: 'ALLOWED_EMAIL_RECIPIENTS está vacío (Fail-Closed)' };
  }

  const blockedRecipients = targets.filter(addr => !allowedSet.has(addr));
  if (blockedRecipients.length > 0) {
    return {
      allowed: false,
      code: 'RECIPIENT_NOT_IN_ALLOWLIST',
      reason: `Destinatario(s) fuera de ALLOWED_EMAIL_RECIPIENTS (${blockedRecipients.length} bloqueado(s))`,
      blockedCount: blockedRecipients.length
    };
  }

  return { allowed: true, code: 'ALLOWED', reason: 'SMTP autorizado dentro de lista blanca', targets };
}

function evaluateSecopAccess(env = process.env) {
  const policy = evaluateIntegrationPolicy(env);
  if (policy.efectivo.bloqueoMaestro) {
    return { allowed: false, code: 'MASTER_KILL_SWITCH:BLOCK_EXTERNAL_INTEGRATIONS', reason: 'Interruptor maestro BLOCK_EXTERNAL_INTEGRATIONS activo' };
  }
  if (!policy.efectivo.secop) {
    return { allowed: false, code: 'SECOP_INTEGRATION_DISABLED', reason: 'ENABLE_SECOP_INTEGRATION no está habilitado explícitamente' };
  }
  return { allowed: true, code: 'ALLOWED', reason: 'SECOP II habilitado en modo solo lectura' };
}

function evaluateSiaAccess({ requireRealUpload = true } = {}, env = process.env) {
  const policy = evaluateIntegrationPolicy(env);
  if (policy.efectivo.bloqueoMaestro) {
    return {
      allowed: false,
      dryRun: true,
      code: 'MASTER_KILL_SWITCH:BLOCK_EXTERNAL_INTEGRATIONS',
      reason: 'Interruptor maestro BLOCK_EXTERNAL_INTEGRATIONS activo'
    };
  }
  if (!policy.efectivo.siaNavegacion) {
    return {
      allowed: false,
      dryRun: true,
      code: 'SIA_INTEGRATION_DISABLED',
      reason: 'ENABLE_SIA_INTEGRATION no está habilitado explícitamente'
    };
  }
  if (requireRealUpload) {
    if (policy.efectivo.siaDryRun) {
      return {
        allowed: false,
        dryRun: true,
        navigationAllowed: true,
        code: 'SIA_DRY_RUN_ACTIVE',
        reason: 'SIA_DRY_RUN=true impide cualquier carga o modificación remota en SIA Observa'
      };
    }
    if (!policy.efectivo.siaCargaReal) {
      return {
        allowed: false,
        dryRun: false,
        navigationAllowed: true,
        code: 'SIA_UPLOAD_DISABLED',
        reason: 'ENABLE_SIA_UPLOAD no está habilitado explícitamente'
      };
    }
  }
  return {
    allowed: true,
    dryRun: policy.efectivo.siaDryRun,
    navigationAllowed: true,
    code: requireRealUpload ? 'ALLOWED_REAL_UPLOAD' : 'ALLOWED_NAVIGATION_ONLY',
    reason: requireRealUpload ? 'Carga real SIA habilitada explícitamente' : 'Navegación SIA habilitada'
  };
}

module.exports = {
  parseStrictBoolean,
  parseAllowedRecipients,
  extractEmailAddresses,
  resolveAppEnvironment,
  isRestrictedEnvironment,
  evaluateIntegrationPolicy,
  getIntegrationStatus,
  evaluateEmailImapAccess,
  evaluateEmailSmtpAccess,
  evaluateSecopAccess,
  evaluateSiaAccess
};
