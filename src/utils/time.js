/**
 * Utilidades deterministas de manejo de timestamps UTC -> America/Bogota.
 *
 * Garantías:
 * - Interpreta explícitamente timestamps SQLite sin sufijo ("YYYY-MM-DD HH:MM:SS") como UTC.
 * - Es idempotente: no aplica doble conversión a timestamps que ya incluyen "Z" o desplazamiento horario.
 * - Conserva intactos los registros históricos en SQLite (solo normaliza en lectura/presentación).
 */

const BOGOTA_TIMEZONE = 'America/Bogota';
const SQLITE_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/;
const EXPLICIT_TZ_PATTERN = /(Z|[+-]\d{2}:?\d{2})$/i;

function normalizeUtcTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const raw = String(value).trim();
  if (!raw) return null;

  if (EXPLICIT_TZ_PATTERN.test(raw)) {
    return raw;
  }

  if (SQLITE_UTC_PATTERN.test(raw)) {
    return `${raw.replace(' ', 'T')}Z`;
  }

  return raw;
}

function formatBogotaDateTime(value) {
  const iso = normalizeUtcTimestamp(value);
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(value);

  return new Intl.DateTimeFormat('es-CO', {
    timeZone: BOGOTA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);
}

module.exports = {
  BOGOTA_TIMEZONE,
  normalizeUtcTimestamp,
  formatBogotaDateTime
};
