/**
 * Helpers de lectura canónica para la presentación consistente de expedientes V2
 * y etapas bloqueadas por integración deshabilitada.
 *
 * No mutan SQLite ni alteran registros históricos.
 */

const { normalizeUtcTimestamp } = require('./time');

function safeJsonParse(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_e) {
    return null;
  }
}

/**
 * Extrae el porcentaje de cobertura documental desde la fuente canónica V2.
 * Preserva explícitamente 0 como número 0 (distinto de null / sin analizar).
 */
function extractCanonicalCoveragePct({ completitudJson = null, snapshotJson = null, resumenJson = null } = {}) {
  const completitud = safeJsonParse(completitudJson);
  const fromCompletitud = completitud?.coberturaRequisitos?.porcentajeCoberturaPorTipo;
  if (typeof fromCompletitud === 'number' && Number.isFinite(fromCompletitud)) {
    return fromCompletitud;
  }

  const snapshot = safeJsonParse(snapshotJson);
  const fromSnapshot = snapshot?.evaluacionEstado?.coberturaRequisitos?.porcentajeCoberturaPorTipo;
  if (typeof fromSnapshot === 'number' && Number.isFinite(fromSnapshot)) {
    return fromSnapshot;
  }

  const resumen = safeJsonParse(resumenJson);
  const fromResumen = resumen?.porcentajeCoberturaPorTipo;
  if (typeof fromResumen === 'number' && Number.isFinite(fromResumen)) {
    return fromResumen;
  }

  return null;
}

/**
 * Resuelve en modo solo lectura la etapa y progreso efectivos cuando una solicitud
 * está detenida en `integracion_deshabilitada`, evitando retrocesos artificiales
 * y preservando intactos los registros históricos previos a la corrección.
 */
function resolveEffectiveBlockedStage(solicitud, latestBlockedAudit = null) {
  if (!solicitud) {
    return { fase_actual: null, progreso: 0, etapaBloqueoIntegracion: null };
  }

  if (solicitud.estado !== 'integracion_deshabilitada') {
    return {
      fase_actual: solicitud.fase_actual,
      progreso: Number(solicitud.progreso) || 0,
      etapaBloqueoIntegracion: null
    };
  }

  const workflow = String(latestBlockedAudit?.workflow || '').toUpperCase();
  const detalle = String(latestBlockedAudit?.detalle || '');

  if (solicitud.fase_actual === 'carga_sia' || workflow === 'CARGA_SIA' || /SIA Observa/i.test(detalle)) {
    const progresoGuardado = Number(solicitud.progreso);
    const progreso = solicitud.fase_actual === 'carga_sia' && Number.isFinite(progresoGuardado) && progresoGuardado > 0
      ? Math.min(progresoGuardado, 55)
      : 55;
    return {
      fase_actual: 'carga_sia',
      progreso,
      etapaBloqueoIntegracion: 'CARGA_SIA'
    };
  }

  if (solicitud.fase_actual === 'descarga' || workflow === 'DESCARGA' || /SECOP/i.test(detalle)) {
    const progresoGuardado = Number(solicitud.progreso);
    const progreso = Number.isFinite(progresoGuardado) && progresoGuardado > 0 && progresoGuardado <= 20
      ? progresoGuardado
      : 20;
    return {
      fase_actual: 'descarga',
      progreso,
      etapaBloqueoIntegracion: 'DESCARGA_SECOP'
    };
  }

  return {
    fase_actual: solicitud.fase_actual || 'descarga',
    progreso: Number(solicitud.progreso) || 20,
    etapaBloqueoIntegracion: workflow || null
  };
}

function getLatestBlockedAuditEvent(db, solicitudId) {
  if (!db || typeof db.prepare !== 'function') return null;
  try {
    return db.prepare(`
      SELECT workflow, evento, detalle, timestamp
      FROM auditoria
      WHERE solicitud_id = ? AND evento = 'INTEGRACION_DESHABILITADA'
      ORDER BY id DESC
      LIMIT 1
    `).get(solicitudId) || null;
  } catch (_e) {
    return null;
  }
}

const SOLICITUD_TIMESTAMP_FIELDS = [
  'fecha_solicitud',
  'fecha_aprobacion',
  'fecha_descarga_secop',
  'fecha_validacion_pdf',
  'fecha_carga_sia',
  'fecha_extraccion',
  'fecha_certificado',
  'fecha_envio_firma',
  'fecha_firma',
  'fecha_entrega',
  'created_at',
  'updated_at'
];

function normalizeSolicitudRecord(solicitud, db = null) {
  if (!solicitud) return solicitud;
  const copy = { ...solicitud };
  for (const field of SOLICITUD_TIMESTAMP_FIELDS) {
    if (copy[field] !== undefined && copy[field] !== null) {
      copy[field] = normalizeUtcTimestamp(copy[field]);
    }
  }
  if (copy.estado === 'integracion_deshabilitada') {
    const latestAudit = getLatestBlockedAuditEvent(db, copy.id);
    const resolved = resolveEffectiveBlockedStage(copy, latestAudit);
    copy.fase_actual = resolved.fase_actual;
    copy.progreso = resolved.progreso;
    copy.etapa_bloqueo_integracion = resolved.etapaBloqueoIntegracion;
  }
  return copy;
}

function normalizeAuditoriaRecord(row) {
  if (!row) return row;
  return {
    ...row,
    timestamp: normalizeUtcTimestamp(row.timestamp)
  };
}

function normalizeSupervisionRecord(row) {
  if (!row) return row;
  return {
    ...row,
    fecha_decision: normalizeUtcTimestamp(row.fecha_decision)
  };
}

module.exports = {
  extractCanonicalCoveragePct,
  resolveEffectiveBlockedStage,
  getLatestBlockedAuditEvent,
  normalizeSolicitudRecord,
  normalizeAuditoriaRecord,
  normalizeSupervisionRecord
};
