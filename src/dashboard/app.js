/**
 * ============================================
 * Frontend Logic — SPA Dashboard RobotSIA 2.1 RC1
 * ============================================
 * Gestión documental interactiva V1–V2 con diseño institucional
 * Gobernación del Cauca · GOV.CO
 */

let token = localStorage.getItem('sia_token');
let socket = null;
let currentView = 'dashboard';
let currentUser = null;
let runtimeConfig = { integracionesExternasBloqueadas: false, maxUploadFileMb: 25, maxUploadFiles: 50 };
let cacheSolicitudes = [];
let filtroEstadoActual = null;
let currentExpedienteSolicitudId = null;
let currentExpedienteData = null;
let currentSolicitudDetailData = null;
let currentExpedienteTab = 'conflictos';
let activePdfBlobUrl = null;
let autoRefreshTimer = null;
let pdfViewerState = {
  doc: null,
  pageNum: 1,
  numPages: 0,
  scale: 1.25,
  renderTask: null,
  sessionId: 0
};

const BOGOTA_TIMEZONE = 'America/Bogota';
const SQLITE_UTC_REGEX = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/;
const EXPLICIT_TZ_REGEX = /(Z|[+-]\d{2}:?\d{2})$/i;

function normalizeUtcTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (EXPLICIT_TZ_REGEX.test(raw)) return raw;
  if (SQLITE_UTC_REGEX.test(raw)) return `${raw.replace(' ', 'T')}Z`;
  return raw;
}

function formatBogotaDateTime(value) {
  const iso = normalizeUtcTimestamp(value);
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(value);
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: BOGOTA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(d);
}

function esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function canOperate() {
  return currentUser && (currentUser.rol === 'admin' || currentUser.rol === 'supervisor');
}

function formatBytes(bytes) {
  if (!bytes || Number.isNaN(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ==========================================
// Inicialización y Autenticación
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
  await cargarConfigPublicaLogin();
  if (token) {
    showApp();
  } else {
    showLogin();
  }
});

async function cargarConfigPublicaLogin() {
  try {
    const res = await fetch('/api/config/public');
    const payload = await res.json().catch(() => null);
    if (!payload || !payload.exito) return;
    const d = payload.data || {};
    const notice = document.getElementById('loginEnvNotice');
    const emailEl = document.getElementById('loginEmail');
    const passEl = document.getElementById('loginPassword');
    if (d.esPreproduccion) {
      if (notice) {
        notice.textContent = `ENTORNO PREPRODUCCIÓN · ${d.bloqueoMaestro ? 'Bloqueo maestro activo' : 'Controles granulares activos'} · Credenciales demo deshabilitadas`;
        notice.style.display = 'block';
      }
      if (emailEl) emailEl.value = '';
      if (passEl) passEl.value = '';
    } else if (d.mostrarCredencialesDemo) {
      if (emailEl && !emailEl.value) emailEl.placeholder = 'admin@sia.local';
    }
  } catch (_e) {
    // Non-blocking
  }
}

function showLogin() {
  document.getElementById('loginPage').style.display = 'flex';
  document.getElementById('appPage').style.display = 'none';
}

async function showApp() {
  document.getElementById('loginPage').style.display = 'none';
  document.getElementById('appPage').style.display = 'flex';

  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    currentUser = payload;
    document.getElementById('userName').textContent = payload.nombre;
    document.getElementById('userRole').textContent = payload.rol === 'admin' ? 'Administrador' : payload.rol === 'supervisor' ? 'Supervisor' : 'Visor';
    document.getElementById('userAvatar').textContent = payload.nombre.charAt(0).toUpperCase();
  } catch (e) {
    console.error('Error parseando token:', e);
  }

  await cargarRuntimeConfig();
  const btnNueva = document.getElementById('btnNuevaSolicitud');
  if (btnNueva) btnNueva.style.display = canOperate() ? 'inline-flex' : 'none';

  initWebSocket();
  navigate(currentView);
}

async function cargarRuntimeConfig() {
  try {
    const res = await apiGet('/api/config/runtime');
    if (res && res.exito) {
      runtimeConfig = res.data;
      if (res.data.usuario) currentUser = res.data.usuario;
      const pill = document.getElementById('runtimeModePill');
      if (pill) {
        if (runtimeConfig.esPreproduccion) {
          pill.textContent = runtimeConfig.integracionesExternasBloqueadas
            ? '🟠 PREPRODUCCIÓN · Bloqueo maestro ON'
            : '🟠 PREPRODUCCIÓN · Controles granulares';
          pill.style.display = 'inline-flex';
        } else {
          pill.textContent = '🔒 Integraciones externas bloqueadas';
          pill.style.display = runtimeConfig.integracionesExternasBloqueadas ? 'inline-flex' : 'none';
        }
      }
      renderPreprodStatusBar(runtimeConfig);
    }
  } catch (_e) {
    // Non-blocking
  }
}

function renderPreprodStatusBar(cfg) {
  const bar = document.getElementById('preprodStatusBar');
  if (!bar) return;
  const ints = cfg?.integraciones;
  if (!ints) {
    bar.classList.remove('visible');
    return;
  }

  // Mostrar siempre en PREPRODUCCIÓN o cuando existan controles granulares activos del backend
  const envTag = cfg.esPreproduccion
    ? '<span class="env-banner-tag">🟠 ENTORNO PREPRODUCCIÓN</span>'
    : `<span class="env-banner-tag" style="background:var(--gov-blue)">ENTORNO ${esc((cfg.entorno || 'AISLADO').toUpperCase())}</span>`;

  const chip = (label, enabled, mode = 'std') => {
    if (mode === 'master') {
      return `<span class="int-chip ${enabled ? 'lock' : 'on'}">${enabled ? '🔒' : '🔓'} ${esc(label)}: ${enabled ? 'ACTIVO' : 'INACTIVO'}</span>`;
    }
    if (mode === 'dry') {
      return `<span class="int-chip ${enabled ? 'dry' : 'on'}">${enabled ? '🛡️' : '⚠️'} ${esc(label)}: ${enabled ? 'ACTIVO' : 'INACTIVO'}</span>`;
    }
    return `<span class="int-chip ${enabled ? 'on' : 'off'}">${enabled ? '🟢' : '⚪'} ${esc(label)}: ${enabled ? 'ON' : 'OFF'}</span>`;
  };

  bar.innerHTML = [
    envTag,
    chip('Bloqueo maestro', ints.bloqueoMaestro, 'master'),
    chip('Gmail IMAP', ints.emailImap),
    chip('Gmail SMTP', ints.emailSmtp),
    chip('SECOP II', ints.secop),
    chip('SIA Observa', ints.siaNavegacion),
    chip('Carga real SIA', ints.siaCargaReal),
    chip('Modo DRY_RUN', ints.siaDryRun, 'dry')
  ].join('');
  bar.classList.add('visible');
}

async function login() {
  const email = document.getElementById('loginEmail').value;
  const password = document.getElementById('loginPassword').value;
  const errorDiv = document.getElementById('loginError');

  errorDiv.style.display = 'none';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();

    if (res.ok && data.exito) {
      token = data.token;
      localStorage.setItem('sia_token', token);
      await showApp();
      showToast('Sesión iniciada correctamente', 'success');
    } else {
      errorDiv.textContent = data.error || 'Error al iniciar sesión';
      errorDiv.style.display = 'block';
    }
  } catch (_e) {
    errorDiv.textContent = 'Error de conexión con el servidor';
    errorDiv.style.display = 'block';
  }
}

function logout() {
  localStorage.removeItem('sia_token');
  token = null;
  currentUser = null;
  if (socket) socket.disconnect();
  showLogin();
}

async function apiGet(url) {
  const res = await fetch(url, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (res.status === 401) {
    showToast('Sesión expirada. Por favor inicie sesión nuevamente.', 'warning');
    logout();
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPostJson(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
  if (res.status === 401) {
    logout();
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.payload = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

// ==========================================
// WebSockets — Actualización en Tiempo Real
// ==========================================
function initWebSocket() {
  if (socket) socket.disconnect();
  socket = io();

  const scheduleRefresh = (solicitudId) => {
    if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
    autoRefreshTimer = setTimeout(() => {
      if (currentView === 'dashboard' || currentView === 'solicitudes' || currentView === 'colas') {
        refreshData();
      } else if (currentView === 'expediente' && currentExpedienteSolicitudId && (!solicitudId || Number(solicitudId) === Number(currentExpedienteSolicitudId))) {
        cargarExpedienteView(currentExpedienteSolicitudId, { silent: true });
      }
    }, 300);
  };

  socket.on('solicitud:nueva', (data) => {
    showToast(`Nueva solicitud #${data.solicitudId}: Contrato ${data.contrato}`, 'info');
    scheduleRefresh(data.solicitudId);
  });

  socket.on('solicitud:updated', (data) => {
    if (data && data.descripcion) {
      showToast(`Solicitud #${data.solicitudId}: ${data.descripcion}`, 'info');
    }
    scheduleRefresh(data?.solicitudId);
  });

  socket.on('job:completed', () => {
    scheduleRefresh(null);
  });

  socket.on('job:failed', (data) => {
    showToast(`Incidencia en cola [${data.queue}]: ${data.error}`, 'error');
    scheduleRefresh(null);
  });

  socket.on('supervision:decision', (data) => {
    showToast(`Solicitud #${data.solicitudId} ${data.decision} por ${data.supervisor}`, 'warning');
    scheduleRefresh(data?.solicitudId);
  });
}

// ==========================================
// Navegación y Rutas
// ==========================================
function navigate(view, element = null) {
  currentView = view;

  if (element) {
    document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
    element.classList.add('active');
  } else {
    document.querySelectorAll('.nav-item').forEach(item => {
      const target = item.getAttribute('onclick') || '';
      if (target.includes(`'${view}'`)) item.classList.add('active');
      else item.classList.remove('active');
    });
  }

  const titles = {
    'dashboard': 'Dashboard General',
    'solicitudes': 'Listado de Solicitudes',
    'expediente': 'Expediente Documental Interactivo (V2)',
    'colas': 'Monitoreo de Colas de Trabajo',
    'auditoria': 'Bitácora de Auditoría e Incidencias'
  };

  document.getElementById('pageTitle').textContent = titles[view] || 'RobotSIA';

  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = '<div class="empty-state">Cargando...</div>';

  if (view === 'dashboard') {
    renderDashboard();
  } else if (view === 'solicitudes') {
    renderSolicitudes();
  } else if (view === 'colas') {
    renderColas();
  } else if (view === 'auditoria') {
    renderAuditoria();
  }
}

function refreshData() {
  if (currentView === 'dashboard') {
    cargarEstadisticas();
    cargarSolicitudesDashboard();
  } else if (currentView === 'solicitudes') {
    cargarSolicitudesListado();
  } else if (currentView === 'colas') {
    cargarColas();
  } else if (currentView === 'expediente' && currentExpedienteSolicitudId) {
    cargarExpedienteView(currentExpedienteSolicitudId);
  }
}

// ==========================================
// VISTA: Dashboard
// ==========================================
function renderDashboard() {
  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = `
    <div class="stats-grid" id="statsGrid">
      <div class="stat-card">
        <div class="stat-label">Total Solicitudes</div>
        <div class="stat-value blue" id="statTotal">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Bloqueo / Pendientes</div>
        <div class="stat-value yellow" id="statPendientes">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">En Análisis / Proceso</div>
        <div class="stat-value purple" id="statProceso">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Completadas</div>
        <div class="stat-value green" id="statCompletadas">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Errores Técnicos</div>
        <div class="stat-value red" id="statErrores">-</div>
      </div>
    </div>

    <div class="section">
      <div class="section-header">
        <div class="section-title">⚡ Solicitudes Activas y Gestión Documental</div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Contrato / Cuenta</th>
              <th>Contratista</th>
              <th>Origen</th>
              <th>Cobertura V2</th>
              <th>Progreso</th>
              <th>Estado</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody id="dashboardSolicitudesTable">
            <tr><td colspan="8" class="empty-state">Buscando solicitudes...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
  refreshData();
}

async function cargarEstadisticas() {
  try {
    const result = await apiGet('/api/estadisticas');
    if (!result || !result.exito) return;
    const stats = result.data;
    const pe = {};
    stats.porEstado.forEach(e => { pe[e.estado] = e.c; });

    const pendientes = (pe.pendiente_aprobacion || 0) + (pe.requiere_correccion_documentos || 0) + (pe.requiere_reescaneo || 0) + (pe.integracion_deshabilitada || 0);
    const proceso = (pe.descargando_secop || 0) + (pe.validando_pdfs || 0) + (pe.pdfs_validados || 0) + (pe.cargando_sia || 0) + (pe.extrayendo_datos || 0) + (pe.generando_certificado || 0);
    const completados = pe.finalizado || 0;
    const errores = pe.error || 0;

    document.getElementById('statTotal').textContent = stats.total || 0;
    document.getElementById('statPendientes').textContent = pendientes;
    document.getElementById('statProceso').textContent = proceso;
    document.getElementById('statCompletadas').textContent = completados;
    document.getElementById('statErrores').textContent = errores;

    const badge = document.getElementById('badgePendientes');
    if (badge) {
      if (pendientes > 0) {
        badge.textContent = pendientes;
        badge.style.display = 'block';
      } else {
        badge.style.display = 'none';
      }
    }
  } catch (e) {
    console.error('Error cargando stats:', e);
  }
}

async function cargarSolicitudesDashboard() {
  try {
    const result = await apiGet('/api/solicitudes?limite=20');
    if (!result || !result.exito) return;
    cacheSolicitudes = result.data;
    const list = result.data.filter(s => s.estado !== 'finalizado');
    renderTablaSolicitudes(list, 'dashboardSolicitudesTable');
  } catch (e) {
    console.error('Error cargando solicitudes:', e);
  }
}

// ==========================================
// VISTA: Solicitudes
// ==========================================
function renderSolicitudes() {
  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = `
    <div class="section-header">
      <div class="section-title">📋 Todas las Solicitudes</div>
      <div class="filters">
        <button class="filter-btn ${!filtroEstadoActual ? 'active' : ''}" onclick="filtrarSolicitudes(null, this)">Todas</button>
        <button class="filter-btn ${filtroEstadoActual === 'pendiente_aprobacion' ? 'active' : ''}" onclick="filtrarSolicitudes('pendiente_aprobacion', this)">⏳ Pendientes</button>
        <button class="filter-btn ${filtroEstadoActual === 'requiere_correccion_documentos' ? 'active' : ''}" onclick="filtrarSolicitudes('requiere_correccion_documentos', this)">⚠️ Bloqueo Documental</button>
        <button class="filter-btn ${filtroEstadoActual === 'integracion_deshabilitada' ? 'active' : ''}" onclick="filtrarSolicitudes('integracion_deshabilitada', this)">🔒 Integración Deshab.</button>
        <button class="filter-btn ${filtroEstadoActual === 'error' ? 'active' : ''}" onclick="filtrarSolicitudes('error', this)">❌ Errores</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Contrato / Cuenta</th>
            <th>Contratista</th>
            <th>Origen</th>
            <th>Cobertura V2</th>
            <th>Progreso</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody id="solicitudesListadoTable">
          <tr><td colspan="8" class="empty-state">Cargando solicitudes...</td></tr>
        </tbody>
      </table>
    </div>
  `;
  refreshData();
}

async function cargarSolicitudesListado() {
  try {
    const url = filtroEstadoActual
      ? `/api/solicitudes?estado=${encodeURIComponent(filtroEstadoActual)}&limite=100`
      : '/api/solicitudes?limite=100';
    const result = await apiGet(url);
    if (result && result.exito) {
      cacheSolicitudes = result.data;
      renderTablaSolicitudes(result.data, 'solicitudesListadoTable');
    }
  } catch (e) {
    console.error(e);
  }
}

function filtrarSolicitudes(estado, btn) {
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  filtroEstadoActual = estado;
  cargarSolicitudesListado();
}

// ==========================================
// RENDERIZADO DE TABLA COMÚN
// ==========================================
function renderTablaSolicitudes(solicitudes, targetElementId) {
  const tbody = document.getElementById(targetElementId);
  if (!tbody) return;
  if (!solicitudes || solicitudes.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">No se encontraron solicitudes</td></tr>';
    return;
  }

  tbody.innerHTML = solicitudes.map(s => {
    const badgeClass = getBadgeClass(s.estado, s.resumen_v2);
    const textEstado = formatEstado(s.estado, s.resumen_v2);
    const progress = Math.max(0, Math.min(100, Number(s.progreso) || 0));
    const origenBadge = (s.origen_documental || 'SECOP') === 'MANUAL'
      ? '<span class="badge badge-active" style="font-size:0.75rem;padding:4px 9px">📎 Manual PDF</span>'
      : '<span class="badge badge-pending" style="font-size:0.75rem;padding:4px 9px">🌐 SECOP II</span>';

    let v2Cell = '<span style="color:var(--text-3);font-size:0.86rem">Sin analizar</span>';
    if (s.resumen_v2) {
      const r = s.resumen_v2;
      const pct = typeof r.coberturaPorTipoPct === 'number' ? `${r.coberturaPorTipoPct}%` : '—';
      const confTag = r.conflictosVersion > 0
        ? `<div style="color:var(--cauca-orange-dark);font-size:0.78rem;font-weight:700">⚔️ ${r.conflictosVersion} conflicto(s)</div>`
        : '';
      const authTag = r.autorizadoSia
        ? '<div style="color:var(--success);font-size:0.78rem;font-weight:700">🛡️ Autorizado SIA</div>'
        : (r.aptoSia ? '<div style="color:var(--gov-blue);font-size:0.78rem;font-weight:700">✅ Apto técnico</div>' : '');
      v2Cell = `<div><strong>${pct}</strong> <span style="font-size:0.78rem;color:var(--text-3)">(v${r.versionConcurrencia})</span>${confTag}${authTag}</div>`;
    }

    return `
      <tr>
        <td>${s.id}</td>
        <td>
          <strong>${esc(s.contrato)}</strong>
          <div style="font-size:0.8rem;color:var(--text-3)">Cuenta #${esc(s.numero_pago || '-')}</div>
        </td>
        <td>${esc(s.contratista)}</td>
        <td>${origenBadge}</td>
        <td>${v2Cell}</td>
        <td style="width:150px">
          <div style="display:flex;align-items:center;gap:8px">
            <span style="font-size:0.88rem;font-weight:700;min-width:34px;color:var(--text-1)">${progress}%</span>
            <div class="progress-bar"><div class="progress-fill" style="width:${progress}%"></div></div>
          </div>
        </td>
        <td><span class="badge ${badgeClass}">${textEstado}</span></td>
        <td class="actions">${getBotonesAccion(s)}</td>
      </tr>
    `;
  }).join('');
}

function getBadgeClass(estado, resumenV2 = null) {
  if (estado === 'integracion_deshabilitada') return 'badge-disabled';
  if (estado === 'requiere_correccion_documentos' || estado === 'requiere_reescaneo' || estado === 'pago_no_cargado') return 'badge-pending';
  if (estado === 'pdfs_validados') return resumenV2?.autorizadoSia ? 'badge-done' : 'badge-active';
  if (estado.includes('pendiente') || estado.includes('esperando')) return 'badge-pending';
  if (estado === 'error' || estado === 'rechazado') return 'badge-error';
  if (estado === 'finalizado') return 'badge-done';
  return 'badge-active';
}

function formatEstado(estado, resumenV2 = null) {
  if (estado === 'pdfs_validados' && resumenV2?.autorizadoSia) {
    return '🛡️ Autorizado SIA';
  }
  const map = {
    'pendiente_aprobacion': '⏳ Pend. Aprobación',
    'aprobado': '✅ Aprobado',
    'descargando_secop': '⬇️ Descargando SECOP',
    'descarga_completada': '📄 Descarga OK',
    'validando_pdfs': '🧠 Analizando Documentos',
    'pdfs_validados': '✅ Apto Técnico (Pend. Autorización)',
    'requiere_reescaneo': '⚠️ Ajuste PDF Requerido',
    'requiere_correccion_documentos': '⚠️ Bloqueo Documental',
    'integracion_deshabilitada': '🔒 Integración Deshabilitada',
    'pago_no_cargado': '⚠️ Pago Sin Soportes',
    'cargando_sia': '⬆️ Cargando SIA',
    'carga_completada': '🔍 Verificar Carga',
    'carga_verificada': '🤖 Carga Verificada',
    'extrayendo_datos': '🤖 Extrayendo Datos',
    'datos_extraidos': '📝 Datos Listos',
    'generando_certificado': '📝 Generando Certificado',
    'certificado_generado': '🔍 Revisar Certificado',
    'certificado_aprobado': '✍️ Certificado Aprobado',
    'enviado_firma': '✉️ Enviado a Firma',
    'firmado': '📬 Certificado Firmado',
    'finalizado': '✅ Completado',
    'error': '❌ Error Técnico',
    'rechazado': '❌ Rechazado'
  };
  return map[estado] || estado;
}

function getBotonesAccion(s) {
  let html = `<button class="btn btn-primary" onclick="verExpediente(${s.id})">📂 Expediente</button>`;

  if (canOperate()) {
    if (['error', 'requiere_correccion_documentos', 'requiere_reescaneo', 'integracion_deshabilitada', 'pago_no_cargado'].includes(s.estado)) {
      html += `<button class="btn btn-outline" onclick="recuperarSolicitudRapido(${s.id})">🔄 Recuperar</button>`;
    } else if (s.estado === 'pendiente_aprobacion' && (s.origen_documental || 'SECOP') === 'SECOP') {
      html += `<button class="btn btn-approve" onclick="abrirSupervision(${s.id}, 'aprobacion_solicitud')">Aprobar</button>`;
    } else if (s.estado === 'carga_completada') {
      html += `<button class="btn btn-approve" onclick="abrirSupervision(${s.id}, 'verificacion_carga')">Verificar</button>`;
    } else if (s.estado === 'certificado_generado') {
      html += `<button class="btn btn-approve" onclick="abrirSupervisionAbogado(${s.id})">✍️ Revisar</button>`;
    }
  }
  return html;
}

async function recuperarSolicitudRapido(solicitudId) {
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/reanudar`, { accion: 'auto' });
    if (res && res.exito) {
      showToast(res.mensaje || 'Solicitud recuperada', 'success');
      verExpediente(solicitudId);
    }
  } catch (err) {
    showToast(err.message || 'No fue posible recuperar la solicitud', 'error');
  }
}

// ==========================================
// MODAL: Nueva Solicitud (SECOP o Manual PDF)
// ==========================================
function abrirModalNuevaSolicitud() {
  if (!canOperate()) {
    showToast('Su rol no tiene permisos para crear solicitudes', 'warning');
    return;
  }

  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';

  const secopNotice = runtimeConfig.integracionesExternasBloqueadas
    ? '<div style="margin-top:8px;padding:10px 12px;border-radius:8px;background:#faf5ff;border:1px solid #d8b4fe;color:#581c87;font-size:0.86rem">🔒 Las integraciones externas (SECOP II / SIA Observa) están deshabilitadas en este entorno. Use <strong>Incorporación manual de PDF</strong> para analizar documentos locales.</div>'
    : '';

  modal.innerHTML = `
    <h3>➕ Nueva Solicitud Documental</h3>
    <form id="formNuevaSolicitud" onsubmit="event.preventDefault(); crearNuevaSolicitud();">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem">
        <div class="form-group">
          <label for="nsContrato">Código de Contrato *</label>
          <input type="text" id="nsContrato" class="form-control" placeholder="Ej. 2026-OPS-001" required>
        </div>
        <div class="form-group">
          <label for="nsPago">Número de Cuenta / Pago *</label>
          <input type="number" id="nsPago" class="form-control" min="1" max="24" placeholder="Ej. 5" value="5" required>
        </div>
      </div>

      <div class="form-group">
        <label for="nsContratista">Contratista *</label>
        <input type="text" id="nsContratista" class="form-control" placeholder="Nombre o razón social del contratista" required>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem">
        <div class="form-group">
          <label for="nsActa">Número de Acta (opcional)</label>
          <input type="text" id="nsActa" class="form-control" placeholder="Ej. ACTA-05">
        </div>
        <div class="form-group">
          <label for="nsCorreo">Correo de notificación (opcional)</label>
          <input type="email" id="nsCorreo" class="form-control" placeholder="contratista@entidad.local">
        </div>
      </div>

      <div class="form-group">
        <label for="nsOrigen">Origen documental *</label>
        <select id="nsOrigen" class="form-control" onchange="toggleOrigenManualFields()">
          <option value="MANUAL" selected>📎 Incorporación manual de PDF (sin SECOP II)</option>
          <option value="SECOP">🌐 Descarga automática desde SECOP II</option>
        </select>
        ${secopNotice}
      </div>

      <div id="nsManualFilesWrap" class="form-group">
        <label for="nsFiles">Adjuntar archivos PDF del expediente (múltiple, máx. ${runtimeConfig.maxUploadFileMb || 25} MB c/u)</label>
        <div class="dropzone-box">
          <input type="file" id="nsFiles" accept="application/pdf,.pdf" multiple class="form-control" style="border:none;background:transparent;padding:4px">
          <div style="font-size:0.82rem;color:var(--text-3);margin-top:6px">Puede adjuntar todos los PDFs iniciales ahora o agregar más después desde el expediente.</div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-weight:600;cursor:pointer">
          <input type="checkbox" id="nsAutoAnalizar" checked>
          Ejecutar análisis documental V2 automáticamente tras adjuntar PDFs
        </label>
      </div>

      <div id="nsFormStatus" style="display:none;margin-top:10px;font-size:0.9rem;font-weight:600"></div>

      <div class="modal-actions">
        <button type="button" class="btn btn-outline" onclick="closeModal()">Cancelar</button>
        <button type="submit" id="btnSubmitNuevaSolicitud" class="btn btn-primary">Crear Solicitud</button>
      </div>
    </form>
  `;

  backdrop.classList.add('open');
}

function toggleOrigenManualFields() {
  const origen = document.getElementById('nsOrigen')?.value;
  const wrap = document.getElementById('nsManualFilesWrap');
  if (wrap) wrap.style.display = origen === 'MANUAL' ? 'block' : 'none';
}

async function crearNuevaSolicitud() {
  const contrato = document.getElementById('nsContrato').value.trim();
  const numeroPago = document.getElementById('nsPago').value.trim();
  const contratista = document.getElementById('nsContratista').value.trim();
  const numeroActa = document.getElementById('nsActa').value.trim();
  const correo = document.getElementById('nsCorreo').value.trim();
  const origenDocumental = document.getElementById('nsOrigen').value;
  const fileInput = document.getElementById('nsFiles');
  const autoAnalizar = document.getElementById('nsAutoAnalizar')?.checked;
  const statusEl = document.getElementById('nsFormStatus');
  const submitBtn = document.getElementById('btnSubmitNuevaSolicitud');

  submitBtn.disabled = true;
  statusEl.style.display = 'block';
  statusEl.style.color = 'var(--gov-blue)';
  statusEl.textContent = 'Creando solicitud...';

  try {
    const created = await apiPostJson('/api/solicitudes', {
      contrato,
      contratista,
      correo: correo || null,
      numeroPago,
      numeroActa: numeroActa || null,
      origenDocumental
    });

    const solId = created.solicitudId;
    const files = fileInput && fileInput.files ? Array.from(fileInput.files) : [];

    if (origenDocumental === 'MANUAL' && files.length > 0) {
      statusEl.textContent = `Subiendo ${files.length} archivo(s) PDF al almacenamiento aislado...`;
      await subirArchivosPdfASolicitud(solId, files);

      if (autoAnalizar) {
        statusEl.textContent = 'Encolando análisis documental V2 en BullMQ...';
        await apiPostJson(`/api/solicitudes/${solId}/analizar`, {});
      }
    }

    closeModal();
    showToast(`Solicitud #${solId} (${contrato}) creada correctamente`, 'success');
    verExpediente(solId);
  } catch (err) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = `Error: ${err.message}`;
    submitBtn.disabled = false;
  }
}

async function subirArchivosPdfASolicitud(solicitudId, files) {
  const formData = new FormData();
  for (const f of files) {
    formData.append('documentos', f, f.name);
  }
  const res = await fetch(`/api/solicitudes/${solicitudId}/documentos`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}` },
    body: formData
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error cargando PDFs (HTTP ${res.status})`);
  return data;
}

// ==========================================
// VISTA COMPLETA: Expediente Documental Interactivo V2
// ==========================================
async function verExpediente(solicitudId) {
  currentExpedienteSolicitudId = solicitudId;
  currentView = 'expediente';
  document.getElementById('pageTitle').textContent = `Expediente Documental — Solicitud #${solicitudId}`;
  document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
  await cargarExpedienteView(solicitudId);
}

// Alias retrocompatible
function verDetalle(id) {
  verExpediente(id);
}

async function cargarExpedienteView(solicitudId, { silent = false } = {}) {
  const contentArea = document.getElementById('contentArea');
  if (!silent) {
    contentArea.innerHTML = '<div class="empty-state">Cargando expediente documental V2...</div>';
  }
  try {
    const [expRes, solRes] = await Promise.all([
      apiGet(`/api/solicitudes/${solicitudId}/expediente`),
      apiGet(`/api/solicitudes/${solicitudId}`)
    ]);
    if (!expRes || !solRes) return;
    currentExpedienteData = expRes.data;
    currentSolicitudDetailData = solRes.data;
    renderExpedienteView();
  } catch (err) {
    showToast(`Error cargando expediente: ${err.message}`, 'error');
  }
}

function renderExpedienteView() {
  const contentArea = document.getElementById('contentArea');
  const data = currentExpedienteData;
  const solDetail = currentSolicitudDetailData;
  if (!data || !solDetail) return;

  const s = data.solicitud;
  const exp = data.expediente;
  const canOp = canOperate();
  const totalPdfsLocales = data.almacenamiento?.totalPdfsLocales || 0;

  // Timeline 100% consistente con el estado y fase actual (sin retrocesos ni falsos éxitos)
  const fases = solDetail.fases || [];
  const faseActualObj = fases.find(f => f.id === s.faseActual);
  const timelineHtml = fases.map(f => {
    let cls = '';
    if (s.estado === 'finalizado') cls = 'done';
    else if (s.faseActual === f.id) cls = s.estado === 'integracion_deshabilitada' ? 'blocked' : 'current';
    else if (faseActualObj && f.orden < faseActualObj.orden) cls = 'done';
    return `
      <div class="timeline-step ${cls}">
        <div class="timeline-dot">${f.icono}</div>
        <div class="timeline-label">${esc(f.nombre)}</div>
      </div>
    `;
  }).join('');

  // Estado operacional real del expediente
  const canAuthorizeSia = Boolean(
    canOp
    && exp
    && exp.completo
    && !exp.bloqueado
    && exp.aptoTecnicoParaCarga
    && (data.conflictosPendientes || []).length === 0
    && !exp.autorizadoParaSia
  );

  const authDisabledReason = !exp
    ? 'Ejecute primero el análisis documental V2'
    : exp.autorizadoParaSia
      ? 'El expediente ya cuenta con autorización SIA vigente para esta versión'
      : (data.completitud?.motivosBloqueo || []).join(', ') || 'No cumple condiciones exigibles V2';

  // Banner principal de diagnóstico (diferenciando claramente cada caso)
  let bannerHtml = '';
  if (s.estado === 'integracion_deshabilitada') {
    const etapaLabel = s.faseActual === 'carga_sia'
      ? 'Carga SIA (SIA Observa)'
      : s.faseActual === 'descarga'
        ? 'Origen Docs (Descarga SECOP II)'
        : (faseActualObj?.nombre || s.faseActual || 'Integración externa');
    const authInfo = exp?.autorizadoParaSia && data.aptitudSia?.autorizacionVigente
      ? `<div style="margin-top:4px;font-size:0.88rem">Autorización documental vigente (v${exp.versionConcurrencia}) por <strong>${esc(data.aptitudSia.autorizacionVigente.responsable)}</strong> (${esc(formatBogotaDateTime(data.aptitudSia.autorizacionVigente.fechaDecision))} COT). La carga externa NO fue ejecutada.</div>`
      : '';
    bannerHtml = `
      <div class="exp-alert-box disabled">
        <strong>🔒 Integración externa deshabilitada en etapa: ${esc(etapaLabel)} (Progreso: ${Number(s.progreso) || 0}%)</strong>
        <div style="margin-top:4px;font-size:0.92rem">
          No se realizaron reintentos automáticos ni cargas simuladas. El trámite permanece detenido en la etapa real donde la integración está bloqueada por configuración.
        </div>
        ${authInfo}
      </div>
    `;
  } else if (s.estado === 'error') {
    bannerHtml = `
      <div class="exp-alert-box" style="background:var(--danger-dim);border-color:#fecaca;color:var(--danger)">
        <strong>❌ Error técnico registrado</strong>
        <div style="margin-top:4px;font-size:0.9rem;white-space:pre-wrap">${esc(s.errores || 'Fallo técnico en worker.')}</div>
      </div>
    `;
  } else if (exp && exp.autorizadoParaSia) {
    const auth = data.aptitudSia?.autorizacionVigente;
    bannerHtml = `
      <div class="exp-alert-box ok">
        <strong>🛡️ Expediente completo y autorizado para carga SIA (v${exp.versionConcurrencia})</strong>
        <div style="margin-top:4px;font-size:0.9rem">
          Autorizado por <strong>${esc(auth?.responsable || '-')}</strong> el ${esc(formatBogotaDateTime(auth?.fechaDecision))} (America/Bogota) — Justificación: "${esc(auth?.motivo || '')}".
          ${data.integracionesExternasBloqueadas ? '<br><em>Nota: con integraciones externas bloqueadas, al reanudar la carga SIA el worker se detendrá de forma segura en estado de integración deshabilitada.</em>' : ''}
        </div>
      </div>
    `;
  } else if (exp && exp.aptoTecnicoParaCarga && exp.completo && !exp.bloqueado) {
    bannerHtml = `
      <div class="exp-alert-box ok">
        <strong>✅ Expediente apto técnicamente (v${exp.versionConcurrencia}) — Pendiente autorización humana explícita</strong>
        <div style="margin-top:4px;font-size:0.92rem">
          Todos los documentos obligatorios para la Cuenta #${esc(s.numeroCuenta)} están cubiertos, sin conflictos ni alertas abiertas. Puede registrar la autorización SIA.
        </div>
      </div>
    `;
  } else if (exp && exp.bloqueado) {
    const motivos = data.completitud?.motivosBloqueo || [];
    bannerHtml = `
      <div class="exp-alert-box">
        <strong>⚠️ Bloqueo documental activo (v${exp.versionConcurrencia}) — Autorización SIA bloqueada por dominio V2</strong>
        <div style="margin-top:6px;font-size:0.9rem">
          Motivos detectados: ${motivos.map(m => `<span class="evidence-chip"><code>${esc(m)}</code></span>`).join(' ')}
        </div>
      </div>
    `;
  } else if (!data.analizado) {
    bannerHtml = `
      <div class="exp-alert-box">
        <strong>📄 Expediente pendiente de análisis documental V2</strong>
        <div style="margin-top:4px;font-size:0.92rem">
          Archivos PDF en carpeta aislada (<code>${esc(data.almacenamiento?.carpetaAislada)}</code>): <strong>${totalPdfsLocales}</strong>.
          ${totalPdfsLocales > 0 ? 'Haga clic en <strong>🧠 Analizar documentos</strong> para ejecutar el Cerebro Documental V2.' : 'Adjunte los PDFs del contrato mediante <strong>📤 Adjuntar PDFs</strong>.'}
        </div>
      </div>
    `;
  }

  // Tarjetas KPI V2
  const coberturaPct = data.analizado && typeof data.cobertura?.porcentajeCoberturaPorTipo === 'number'
    ? `${data.cobertura.porcentajeCoberturaPorTipo}%`
    : 'Sin analizar';
  const conflictosCount = (data.conflictosPendientes || []).length;
  const faltantesCount = (data.documentosFaltantes || []).length;
  const ocrCount = (data.documentosPendientesOcr || []).length;
  const completitudText = !exp ? 'Sin analizar' : (exp.completo && !exp.bloqueado ? 'COMPLETO' : 'BLOQUEADO');
  const completitudColor = !exp ? 'blue' : (exp.completo && !exp.bloqueado ? 'green' : 'yellow');

  const compactRes = { autorizadoSia: Boolean(exp?.autorizadoParaSia), aptoSia: Boolean(exp?.aptoTecnicoParaCarga) };

  contentArea.innerHTML = `
    <div style="margin-bottom:1rem;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
      <button class="btn btn-outline" onclick="navigate('solicitudes')">← Volver a Solicitudes</button>
      <div style="font-size:0.86rem;color:var(--text-3)">
        Carpeta aislada: <code>${esc(data.almacenamiento?.carpetaAislada || '-')}</code> ·
        ${exp ? `Expediente: <code>${esc(exp.expedienteId)}</code> · Versión: <strong>v${exp.versionConcurrencia}</strong>` : 'Aún sin snapshot V2'}
      </div>
    </div>

    <div class="exp-header">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px">
        <div>
          <h3 style="font-size:1.35rem;font-weight:800;color:var(--text-0);margin-bottom:4px">
            Solicitud #${s.id} — Contrato ${esc(s.contrato)} · Cuenta #${esc(s.numeroPago || '-')}
          </h3>
          <div style="color:var(--text-2);font-size:0.95rem">
            <strong>Contratista:</strong> ${esc(s.contratista)} ·
            <strong>Origen:</strong> ${s.origenDocumental === 'MANUAL' ? '📎 Incorporación manual PDF' : '🌐 SECOP II'} ·
            <strong>PDFs locales:</strong> ${totalPdfsLocales} ·
            <strong>Etapa:</strong> ${esc(faseActualObj?.nombre || s.faseActual || '-')} (<strong>${Math.max(0, Math.min(100, Number(s.progreso) || 0))}%</strong>)
          </div>
        </div>
        <div>
          <span class="badge ${getBadgeClass(s.estado, compactRes)}" style="font-size:0.92rem;padding:8px 14px">
            ${formatEstado(s.estado, compactRes)}
          </span>
        </div>
      </div>

      <div class="timeline" style="margin-top:1rem">${timelineHtml}</div>

      <div class="exp-action-bar">
        ${canOp ? `
          <input type="file" id="expUploadInput" accept="application/pdf,.pdf" multiple style="display:none" onchange="onUploadPdfsDesdeExpediente(this)">
          <button class="btn btn-outline" onclick="document.getElementById('expUploadInput').click()">📤 Adjuntar PDFs</button>
          <button class="btn btn-primary" id="btnAnalizarDocs" onclick="ejecutarAnalisisExpediente(${s.id})" ${totalPdfsLocales === 0 ? 'disabled title="Adjunte al menos un PDF primero"' : ''}>
            🧠 ${data.analizado ? 'Reanalizar documentos' : 'Analizar documentos'}
          </button>
          <button class="btn btn-approve" id="btnAutorizarSia" onclick="abrirModalAutorizarSia(${s.id})" ${canAuthorizeSia ? '' : `disabled title="${esc(authDisabledReason)}"`}>
            🛡️ Autorizar carga SIA
          </button>
          <button class="btn btn-outline" id="btnReanudarProceso" onclick="reanudarProcesoExpediente(${s.id}, '${exp?.autorizadoParaSia ? 'cargar_sia' : 'auto'}')">
            ▶️ ${exp?.autorizadoParaSia ? 'Ejecutar / Reanudar carga SIA' : 'Reanudar / Recuperar'}
          </button>
        ` : '<span class="badge badge-pending">Modo solo lectura (Visor)</span>'}
        <button class="btn btn-outline" style="margin-left:auto" onclick="cargarExpedienteView(${s.id})">🔄 Actualizar</button>
      </div>
    </div>

    ${bannerHtml}

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Cobertura por Tipo</div>
        <div class="stat-value blue">${coberturaPct}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Completitud Real V2</div>
        <div class="stat-value ${completitudColor}" style="font-size:1.55rem;padding-top:8px">${completitudText}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Faltantes Cuenta #${esc(s.numeroCuenta || '-')}</div>
        <div class="stat-value ${faltantesCount > 0 ? 'yellow' : 'green'}">${data.analizado ? faltantesCount : '—'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Conflictos Versión</div>
        <div class="stat-value ${conflictosCount > 0 ? 'red' : 'green'}">${data.analizado ? conflictosCount : '—'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Pendientes OCR</div>
        <div class="stat-value ${ocrCount > 0 ? 'yellow' : 'green'}">${data.analizado ? ocrCount : '—'}</div>
      </div>
    </div>

    <div class="exp-tabs">
      <button class="exp-tab ${currentExpedienteTab === 'conflictos' ? 'active' : ''}" onclick="switchExpedienteTab('conflictos')">
        ⚔️ Conflictos y Requisitos (${conflictosCount + faltantesCount})
      </button>
      <button class="exp-tab ${currentExpedienteTab === 'inventario' ? 'active' : ''}" onclick="switchExpedienteTab('inventario')">
        📄 Inventario y Evidencias (${data.analizado ? data.inventarioFisico.length : totalPdfsLocales})
      </button>
      <button class="exp-tab ${currentExpedienteTab === 'consolidados' ? 'active' : ''}" onclick="switchExpedienteTab('consolidados')">
        📑 Datos Consolidados V2
      </button>
      <button class="exp-tab ${currentExpedienteTab === 'decisiones' ? 'active' : ''}" onclick="switchExpedienteTab('decisiones')">
        ⚖️ Decisiones y Auditoría (${(data.decisionesHumanas || []).length})
      </button>
    </div>

    <div id="expTabContent">${renderExpedienteTabBody(data, solDetail)}</div>
  `;
}

function switchExpedienteTab(tab) {
  currentExpedienteTab = tab;
  renderExpedienteView();
}

function renderExpedienteTabBody(data, solDetail) {
  if (currentExpedienteTab === 'conflictos') return renderTabConflictosYSlots(data);
  if (currentExpedienteTab === 'inventario') return renderTabInventarioYEvidencias(data);
  if (currentExpedienteTab === 'consolidados') return renderTabDatosConsolidados(data);
  if (currentExpedienteTab === 'decisiones') return renderTabDecisionesYAuditoria(data, solDetail);
  return '';
}

function renderTabConflictosYSlots(data) {
  if (!data.analizado) {
    return renderArchivosLocalesPreAnalisis(data);
  }

  const s = data.solicitud;
  const conflictos = data.conflictosPendientes || [];
  const faltantes = data.documentosFaltantes || [];
  const ocrList = data.documentosPendientesOcr || [];
  const slots = Object.values(data.seleccionActivaPorSlot || {});

  let html = '';

  // 1. Conflictos de versión (comparación lado a lado y selección justificada)
  if (conflictos.length > 0) {
    html += `<h4 style="margin-bottom:10px;color:var(--cauca-orange-dark);font-size:1.05rem">⚔️ Conflictos de Versión Abiertos (${conflictos.length})</h4>`;
    for (const conf of conflictos) {
      const cardsHtml = (conf.candidatos || []).map((cand, idx) => {
        const evHtml = (cand.evidencias || []).slice(0, 4).map(ev =>
          `<span class="evidence-chip">Pág. ${esc(ev.pagina ?? ev.pageNumber ?? '?')} · ${esc(ev.regla || ev.rule || ev.tipo || 'regla')}</span>`
        ).join('') || '<span class="evidence-chip">Sin extracto adicional</span>';

        return `
          <div class="version-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong style="color:var(--text-0);font-size:0.96rem">Versión ${idx + 1}: ${esc(cand.nombreArchivo)}</strong>
              <span class="badge badge-active" style="font-size:0.74rem;padding:3px 8px">${esc(cand.identidadContractual || 'VERIFIED')}</span>
            </div>
            <div style="font-size:0.84rem;color:var(--text-2)">
              <strong>Hash:</strong> <code>${esc((cand.hashFisico || '').slice(0, 14))}…</code> ·
              <strong>Tamaño:</strong> ${formatBytes(cand.tamanoBytes)} ·
              <strong>Págs.:</strong> ${esc((cand.paginasDetectadas || []).join(', ') || cand.paginasArchivo || '-')}
            </div>
            <div style="font-size:0.84rem;color:var(--text-2)">
              <strong>Cuenta / Periodo:</strong> Cuenta #${esc(cand.numeroCuentaDetectada ?? '-')} (${esc(cand.origenPertinenciaCuenta || '-')})
              ${cand.periodoDesde || cand.periodoHasta ? ` · ${esc(cand.periodoDesde || '?')} → ${esc(cand.periodoHasta || '?')}` : ''}
            </div>
            <div>${evHtml}</div>
            <div style="display:flex;gap:8px;margin-top:auto;padding-top:8px;flex-wrap:wrap">
              <button class="btn btn-outline" onclick="verPdfSeguro(${s.id}, '${esc(cand.hashFisico)}', '${esc(cand.nombreArchivo)}')">👁️ Ver PDF</button>
              ${canOperate() ? `
                <button class="btn btn-approve" onclick="abrirModalResolverConflicto(${s.id}, '${esc(conf.slotKey)}', '${esc(cand.hashFisico)}', '${esc(cand.nombreArchivo)}')">
                  ✅ Seleccionar versión válida
                </button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');

      html += `
        <div class="conflict-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
            <div>
              <strong style="font-size:1.02rem;color:var(--text-0)">Slot en conflicto: <code>${esc(conf.slotKey)}</code></strong>
              <div style="font-size:0.88rem;color:var(--text-2)">Se detectaron ${conf.candidatos.length} variantes físicas distintas. El dominio V2 prohíbe seleccionar automáticamente la última; compare y elija la versión válida con justificación.</div>
            </div>
            <span class="badge badge-pending">Requiere revisión humana</span>
          </div>
          <div class="compare-grid">${cardsHtml}</div>
        </div>
      `;
    }
  }

  // 2. Faltantes y Pendientes OCR
  if (faltantes.length > 0 || ocrList.length > 0) {
    html += `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:1rem;margin-bottom:1.25rem">`;
    if (faltantes.length > 0) {
      html += `
        <div class="stat-card" style="border-left:4px solid var(--cauca-orange)">
          <div style="font-weight:800;color:var(--cauca-orange-dark);margin-bottom:8px">📭 Documentos Faltantes Obligatorios (${faltantes.length})</div>
          <ul style="padding-left:1.2rem;font-size:0.9rem;color:var(--text-1);line-height:1.6">
            ${faltantes.map(f => `<li><strong>${esc(f.tipoDocumental)}</strong> (<code>${esc(f.slotKey)}</code>) — ${esc(f.motivoBloqueo || f.estadoSlot)}</li>`).join('')}
          </ul>
          ${canOperate() ? `<button class="btn btn-outline" style="margin-top:10px" onclick="document.getElementById('expUploadInput').click()">📤 Adjuntar documento faltante</button>` : ''}
        </div>
      `;
    }
    if (ocrList.length > 0) {
      html += `
        <div class="stat-card" style="border-left:4px solid var(--gov-blue)">
          <div style="font-weight:800;color:var(--gov-blue-dark);margin-bottom:8px">🔎 Documentos Pendientes de OCR (${ocrList.length})</div>
          <ul style="padding-left:1.2rem;font-size:0.9rem;color:var(--text-1);line-height:1.6">
            ${ocrList.map(o => `<li>
              <strong>${esc(o.nombreArchivo)}</strong> (${formatBytes(o.tamanoBytes)}, ${o.paginas} pág.)
              <button class="btn btn-outline" style="min-height:28px;padding:2px 8px;font-size:0.78rem;margin-left:6px" onclick="verPdfSeguro(${s.id}, '${esc(o.hashFisico)}', '${esc(o.nombreArchivo)}')">👁️ Ver</button>
            </li>`).join('')}
          </ul>
        </div>
      `;
    }
    html += `</div>`;
  }

  // 3. Matriz completa de requisitos / slots V2
  html += `
    <div class="section">
      <div class="section-header"><div class="section-title" style="font-size:1.05rem">📋 Matriz de Requisitos del Expediente (Obligatorios y Opcionales)</div></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Slot / Tipo Documental</th>
              <th>Obligatorio</th>
              <th>Estado Real V2</th>
              <th>Documento Activo Seleccionado</th>
              <th>Acción</th>
            </tr>
          </thead>
          <tbody>
            ${slots.map(sl => {
              const stClass = ['PERTINENT_OK', 'COMPLEMENTARY_PAYMENTS_OK', 'COMPLEMENTARY_SUPPORTS_OK', 'HUMAN_RESOLVED_OK'].includes(sl.estadoSlot)
                ? 'badge-done'
                : (sl.estadoSlot === 'VERSION_CONFLICT_REQUIRES_REVIEW' || sl.estadoSlot === 'MISSING' || sl.estadoSlot === 'UNVERIFIED_CONTRACT_IDENTITY')
                  ? (sl.esObligatorio ? 'badge-error' : 'badge-pending')
                  : 'badge-active';
              const activoHtml = sl.activo
                ? `<strong>${esc(sl.activo.nombreArchivo)}</strong>
                   <div style="font-size:0.8rem;color:var(--text-3)">Hash ${esc(sl.activo.hashFisico.slice(0, 12))}… · Pág. ${esc((sl.activo.paginasDetectadas || []).join(', ') || '-')}</div>
                   ${sl.resolucionHumana ? `<div style="font-size:0.8rem;color:var(--success);font-weight:700">⚖️ Resuelto por ${esc(sl.resolucionHumana.responsable)}: "${esc(sl.resolucionHumana.motivo)}"</div>` : ''}`
                : `<span style="color:var(--text-3);font-style:italic">${esc(sl.motivoBloqueo || 'Sin documento asignado')}</span>`;
              const actionHtml = sl.activo
                ? `<button class="btn btn-outline" onclick="verPdfSeguro(${s.id}, '${esc(sl.activo.hashFisico)}', '${esc(sl.activo.nombreArchivo)}')">👁️ Ver PDF</button>`
                : (sl.estadoSlot === 'VERSION_CONFLICT_REQUIRES_REVIEW' ? '<span style="font-size:0.82rem;color:var(--cauca-orange-dark);font-weight:700">Resolver arriba ⬆️</span>' : '—');
              return `
                <tr>
                  <td><strong>${esc(sl.tipoDocumental)}</strong><div style="font-size:0.78rem;color:var(--text-3)"><code>${esc(sl.slotKey)}</code></div></td>
                  <td>${sl.esObligatorio ? '<span class="badge badge-active" style="font-size:0.74rem;padding:3px 8px">Obligatorio</span>' : '<span style="color:var(--text-3);font-size:0.84rem">Opcional</span>'}</td>
                  <td><span class="badge ${stClass}" style="font-size:0.76rem">${esc(sl.estadoSlot)}</span></td>
                  <td>${activoHtml}</td>
                  <td>${actionHtml}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  return html;
}

function renderArchivosLocalesPreAnalisis(data) {
  const s = data.solicitud;
  const locales = data.almacenamiento?.archivosLocales || [];
  if (locales.length === 0) {
    return '<div class="empty-state">No hay archivos PDF adjuntos todavía. Use <strong>📤 Adjuntar PDFs</strong> para incorporarlos.</div>';
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Archivo PDF</th><th>Tamaño</th><th>Hash SHA-256</th><th>Acción</th></tr>
        </thead>
        <tbody>
          ${locales.map(f => `
            <tr>
              <td><strong>${esc(f.nombreArchivo)}</strong></td>
              <td>${formatBytes(f.tamanoBytes)}</td>
              <td><code>${esc(f.hashFisico.slice(0, 16))}…</code></td>
              <td><button class="btn btn-outline" onclick="verPdfSeguro(${s.id}, '${esc(f.hashFisico)}', '${esc(f.nombreArchivo)}')">👁️ Ver PDF</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderTabInventarioYEvidencias(data) {
  if (!data.analizado) return renderArchivosLocalesPreAnalisis(data);
  const s = data.solicitud;
  const fisicos = data.inventarioFisico || [];
  const segs = data.segmentosLogicos || [];

  return `
    <div class="section">
      <div class="section-header"><div class="section-title" style="font-size:1.05rem">📦 Inventario Físico de PDFs (${fisicos.length})</div></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Archivo</th>
              <th>Clasificación Primaria</th>
              <th>Págs / Tamaño</th>
              <th>Derivado (&le; 4 MB)</th>
              <th>Estado Extracción</th>
              <th>Acción</th>
            </tr>
          </thead>
          <tbody>
            ${fisicos.map(f => {
              const drvInfo = f.derivado && f.derivado.metodoTransformacion !== 'NONE'
                ? `<span class="badge badge-done" style="font-size:0.74rem">${esc(f.derivado.metodoTransformacion)} (${formatBytes(f.derivado.tamanoDerivadoBytes)})</span>`
                : (f.excedeLimiteTamano ? '<span class="badge badge-pending" style="font-size:0.74rem">Excede 4 MB</span>' : '<span style="color:var(--text-3);font-size:0.84rem">Original apto</span>');
              const extBadge = f.extractionStatus === 'EXTRACTION_ERROR'
                ? '<span class="badge badge-error" style="font-size:0.75rem">EXTRACTION_ERROR</span>'
                : f.extractionStatus === 'NEEDS_OCR'
                  ? '<span class="badge badge-pending" style="font-size:0.75rem">NEEDS_OCR</span>'
                  : f.extractionStatus === 'PARTIAL'
                    ? '<span class="badge badge-pending" style="font-size:0.75rem">PARTIAL</span>'
                    : `<span class="badge badge-done" style="font-size:0.75rem">${esc(f.extractionStatus)}</span>`;
              return `
                <tr>
                  <td>
                    <strong>${esc(f.nombreArchivo)}</strong>
                    ${f.esDocumentoCompuesto ? '<span class="badge badge-active" style="font-size:0.7rem;padding:2px 6px;margin-left:4px">Compuesto</span>' : ''}
                    ${f.esDuplicadoFisico ? '<span class="badge badge-pending" style="font-size:0.7rem;padding:2px 6px;margin-left:4px">Duplicado SHA</span>' : ''}
                    <div style="font-size:0.76rem;color:var(--text-3)"><code>${esc(f.hashFisico.slice(0, 14))}…</code></div>
                  </td>
                  <td><strong>${esc(f.tipoPrimario)}</strong></td>
                  <td>${f.paginas} pág. · ${formatBytes(f.tamanoBytes)}</td>
                  <td>${drvInfo}</td>
                  <td>${extBadge}</td>
                  <td><button class="btn btn-outline" onclick="verPdfSeguro(${s.id}, '${esc(f.hashFisico)}', '${esc(f.nombreArchivo)}')">👁️ Ver PDF</button></td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-header"><div class="section-title" style="font-size:1.05rem">🔍 Segmentos Lógicos, Cuenta/Periodo y Evidencias por Página (${segs.length})</div></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Tipo Documental</th>
              <th>Archivo y Páginas</th>
              <th>Identidad Contractual</th>
              <th>Cuenta y Periodo</th>
              <th>Evidencias / Reglas</th>
            </tr>
          </thead>
          <tbody>
            ${segs.map(seg => {
              const idBadge = seg.identidadContractual === 'VERIFIED' ? 'badge-done'
                : seg.identidadContractual === 'MISMATCH' ? 'badge-error' : 'badge-pending';
              const evChips = (seg.evidencias || []).slice(0, 5).map(ev =>
                `<span class="evidence-chip">P.${esc(ev.pagina ?? ev.pageNumber ?? '?')} · ${esc(ev.regla || ev.rule || ev.descripcion || '')}</span>`
              ).join('') || '<span style="color:var(--text-3);font-size:0.82rem">—</span>';
              return `
                <tr>
                  <td><strong>${esc(seg.tipoDocumental)}</strong>${seg.numeroSoporte ? `<div style="font-size:0.78rem;color:var(--text-3)">Soporte: ${esc(seg.numeroSoporte)}</div>` : ''}</td>
                  <td>
                    ${esc(seg.nombreArchivo)}
                    <div style="font-size:0.78rem;color:var(--text-3)">Páginas: ${esc((seg.paginasDetectadas || []).join(', ') || `${seg.paginaInicio || '?'}-${seg.paginaFin || '?'}`)}</div>
                  </td>
                  <td>
                    <span class="badge ${idBadge}" style="font-size:0.74rem">${esc(seg.identidadContractual)}</span>
                    ${seg.codigoContratoDetectado ? `<div style="font-size:0.78rem;color:var(--text-3)">Contrato: ${esc(seg.codigoContratoDetectado)}</div>` : ''}
                  </td>
                  <td>
                    ${seg.numeroCuentaDetectada !== null && seg.numeroCuentaDetectada !== undefined ? `<strong>Cuenta #${seg.numeroCuentaDetectada}</strong> (${esc(seg.origenPertinenciaCuenta || '-')})` : '<span style="color:var(--text-3)">Global / N/A</span>'}
                    ${seg.periodoDesde || seg.periodoHasta ? `<div style="font-size:0.78rem;color:var(--text-3)">${esc(seg.periodoDesde || '?')} → ${esc(seg.periodoHasta || '?')}</div>` : ''}
                  </td>
                  <td>${evChips}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderTabDatosConsolidados(data) {
  const dc = data.datosContratoConsolidados;
  if (!dc || !dc.campos) {
    return '<div class="empty-state">No hay datos contractuales consolidados disponibles todavía. Ejecute el análisis documental V2.</div>';
  }
  const rows = Object.entries(dc.campos).map(([campo, info]) => {
    const valNorm = info.valorNormalizado && typeof info.valorNormalizado === 'object'
      ? `${info.valorNormalizado.tipo || ''} ${info.valorNormalizado.numero || JSON.stringify(info.valorNormalizado)}`.trim()
      : (info.valorNormalizado ?? info.valorOriginal ?? '—');
    const stClass = info.estadoValidacion === 'VERIFIED' ? 'badge-done'
      : info.estadoValidacion === 'CONTRADICTION' ? 'badge-error' : 'badge-pending';
    const fuente = info.fuentePrimaria
      ? `${esc(info.fuentePrimaria.tipoDocumental || '-')} (Pág. ${esc(info.fuentePrimaria.pagina ?? '-')})`
      : '—';
    const corr = (info.fuentesCorroborantes || []).map(c => esc(c.tipoDocumental)).join(', ') || '—';
    return `
      <tr>
        <td><strong>${esc(campo)}</strong></td>
        <td>${esc(valNorm)}</td>
        <td><span class="badge ${stClass}" style="font-size:0.75rem">${esc(info.estadoValidacion)}</span></td>
        <td style="font-size:0.86rem">${fuente}</td>
        <td style="font-size:0.86rem">${corr}</td>
      </tr>
    `;
  }).join('');

  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Campo Contractual</th><th>Valor Consolidado</th><th>Estado</th><th>Fuente Primaria</th><th>Corroborado por</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderTabDecisionesYAuditoria(data, solDetail) {
  const decs = data.decisionesHumanas || [];
  const hist = solDetail.historial || [];

  const decRows = decs.length > 0 ? decs.map(d => `
    <tr>
      <td style="white-space:nowrap;font-size:0.85rem">${esc(formatBogotaDateTime(d.fechaDecision))}</td>
      <td><span class="badge ${d.tipoDecision === 'AUTORIZACION_CARGA_SIA' ? 'badge-done' : 'badge-active'}" style="font-size:0.75rem">${esc(d.tipoDecision)}</span></td>
      <td><strong>${esc(d.responsable)}</strong></td>
      <td><code>${esc(d.objetivoSlotOConflicto || '-')}</code> (v${d.versionAfectada ?? '-'})</td>
      <td>${esc(d.motivo)}</td>
    </tr>
  `).join('') : '<tr><td colspan="5" class="empty-state">No hay decisiones humanas registradas aún para este expediente.</td></tr>';

  const histRows = hist.length > 0 ? hist.map(h => {
    const badgeClass = h.nivel === 'error' ? 'badge-error' : h.nivel === 'success' ? 'badge-done' : h.nivel === 'warn' ? 'badge-pending' : 'badge-active';
    return `
      <tr>
        <td style="white-space:nowrap;font-size:0.85rem">${esc(formatBogotaDateTime(h.timestamp))}</td>
        <td><span class="badge ${badgeClass}" style="font-size:0.74rem">${esc(h.nivel.toUpperCase())}</span></td>
        <td><strong>${esc(h.workflow)}</strong></td>
        <td><code>${esc(h.evento)}</code></td>
        <td style="font-size:0.9rem">${esc(h.detalle)}</td>
      </tr>
    `;
  }).join('') : '<tr><td colspan="5" class="empty-state">Sin eventos de auditoría.</td></tr>';

  return `
    <div class="section">
      <div class="section-header">
        <div class="section-title" style="font-size:1.05rem">⚖️ Historial de Decisiones Humanas V2 (${decs.length})</div>
        <span style="font-size:0.82rem;color:var(--text-3)">Zona horaria: <strong>America/Bogota (UTC-5)</strong></span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Fecha (Bogotá)</th><th>Tipo Decisión</th><th>Responsable</th><th>Objetivo / Versión</th><th>Justificación</th></tr></thead>
          <tbody>${decRows}</tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-header">
        <div class="section-title" style="font-size:1.05rem">📜 Trazabilidad de Auditoría de la Solicitud (${hist.length})</div>
        <span style="font-size:0.82rem;color:var(--text-3)">Zona horaria: <strong>America/Bogota (UTC-5)</strong></span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Fecha (Bogotá)</th><th>Nivel</th><th>Módulo</th><th>Evento</th><th>Detalle</th></tr></thead>
          <tbody>${histRows}</tbody>
        </table>
      </div>
    </div>
  `;
}

// ==========================================
// ACCIONES INTERACTIVAS DEL EXPEDIENTE
// ==========================================
async function onUploadPdfsDesdeExpediente(input) {
  const files = Array.from(input.files || []);
  input.value = '';
  if (files.length === 0 || !currentExpedienteSolicitudId) return;

  try {
    showToast(`Subiendo ${files.length} archivo(s) PDF...`, 'info');
    const res = await subirArchivosPdfASolicitud(currentExpedienteSolicitudId, files);
    showToast(`${res.guardados.length} PDF(s) incorporados (${res.duplicadosOmitidos.length} duplicados omitidos)`, 'success');
    await cargarExpedienteView(currentExpedienteSolicitudId);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function ejecutarAnalisisExpediente(solicitudId) {
  const btn = document.getElementById('btnAnalizarDocs');
  if (btn) btn.disabled = true;
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/analizar`, {});
    showToast(res.mensaje || 'Análisis documental V2 encolado', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}

function abrirModalResolverConflicto(solicitudId, slotKey, hashSeleccionado, nombreArchivo) {
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';

  modal.innerHTML = `
    <h3>⚖️ Confirmar Versión Documental Válida</h3>
    <div style="background:var(--bg-3);border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:1rem;font-size:0.92rem">
      <div><strong>Slot en conflicto:</strong> <code>${esc(slotKey)}</code></div>
      <div style="margin-top:4px"><strong>Versión seleccionada:</strong> ${esc(nombreArchivo)}</div>
      <div style="margin-top:4px"><strong>Hash SHA-256:</strong> <code>${esc(hashSeleccionado.slice(0, 20))}…</code></div>
      <div style="margin-top:4px"><strong>Responsable autenticado:</strong> ${esc(currentUser?.email || '')}</div>
    </div>
    <div class="form-group">
      <label for="justificacionConflicto">Justificación técnica / funcional obligatoria (mín. 8 caracteres) *</label>
      <textarea id="justificacionConflicto" class="form-control" placeholder="Ej. Se verifica firma completa del supervisor y periodo correspondiente a la cuenta 5." required></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-approve" id="btnConfirmarResolucion" onclick="confirmarResolucionConflicto(${solicitudId}, '${esc(slotKey)}', '${esc(hashSeleccionado)}')">
        ✅ Registrar Decisión y Reanalizar
      </button>
    </div>
  `;
  backdrop.classList.add('open');
}

async function confirmarResolucionConflicto(solicitudId, slotKey, hashSeleccionado) {
  const motivo = (document.getElementById('justificacionConflicto')?.value || '').trim();
  if (motivo.length < 8) {
    showToast('Ingrese una justificación de al menos 8 caracteres', 'warning');
    return;
  }
  const btn = document.getElementById('btnConfirmarResolucion');
  if (btn) btn.disabled = true;
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/conflictos/resolver`, {
      slotKey,
      hashSeleccionado,
      motivo,
      autoReanalizar: true
    });
    closeModal();
    showToast(res.mensaje || 'Decisión registrada y reanálisis encolado', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}

function abrirModalAutorizarSia(solicitudId) {
  const exp = currentExpedienteData?.expediente;
  if (!exp) return;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';

  modal.innerHTML = `
    <h3>🛡️ Autorización Explícita de Carga SIA</h3>
    <div style="background:var(--success-dim);border:1px solid #bbf7d0;border-radius:10px;padding:12px;margin-bottom:1rem;font-size:0.92rem;color:#14532d">
      <div><strong>Expediente:</strong> <code>${esc(exp.expedienteId)}</code> (Versión <strong>v${exp.versionConcurrencia}</strong>)</div>
      <div style="margin-top:4px"><strong>Completitud V2:</strong> Verificada · <strong>Conflictos abiertos:</strong> 0 · <strong>Apto técnico:</strong> Sí</div>
      <div style="margin-top:4px"><strong>Responsable autenticado:</strong> ${esc(currentUser?.email || '')}</div>
    </div>
    <div class="form-group">
      <label for="justificacionAutorizacionSia">Justificación de autorización obligatoria (mín. 8 caracteres) *</label>
      <textarea id="justificacionAutorizacionSia" class="form-control" placeholder="Ej. Expediente verificado en su totalidad para la cuenta solicitada; se autoriza carga en SIA Observa." required></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-approve" id="btnConfirmarAuthSia" onclick="confirmarAutorizacionSia(${solicitudId})">
        🛡️ Confirmar Autorización SIA
      </button>
    </div>
  `;
  backdrop.classList.add('open');
}

async function confirmarAutorizacionSia(solicitudId) {
  const motivo = (document.getElementById('justificacionAutorizacionSia')?.value || '').trim();
  if (motivo.length < 8) {
    showToast('Ingrese una justificación de al menos 8 caracteres', 'warning');
    return;
  }
  const btn = document.getElementById('btnConfirmarAuthSia');
  if (btn) btn.disabled = true;
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/autorizar-sia`, { motivo });
    closeModal();
    showToast(res.mensaje || 'Autorización SIA registrada', 'success');
    await cargarExpedienteView(solicitudId);
  } catch (err) {
    showToast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}

async function reanudarProcesoExpediente(solicitudId, accion = 'auto') {
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/reanudar`, { accion });
    showToast(res.mensaje || 'Proceso reanudado', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ==========================================
// VISOR LOCAL DE PDF CON PDF.JS (SIN CDN NI CONEXIONES EXTERNAS)
// ==========================================
function destroyActivePdfViewer() {
  pdfViewerState.sessionId += 1;
  if (pdfViewerState.renderTask) {
    try { pdfViewerState.renderTask.cancel(); } catch (_e) {}
    pdfViewerState.renderTask = null;
  }
  if (pdfViewerState.doc) {
    try { pdfViewerState.doc.destroy(); } catch (_e) {}
    pdfViewerState.doc = null;
  }
  pdfViewerState.pageNum = 1;
  pdfViewerState.numPages = 0;
  pdfViewerState.scale = 1.25;
}

function updatePdfToolbarUi() {
  const indicator = document.getElementById('pdfPageIndicator');
  const prevBtn = document.getElementById('btnPdfPrev');
  const nextBtn = document.getElementById('btnPdfNext');
  const zoomEl = document.getElementById('pdfZoomIndicator');
  if (indicator) {
    indicator.textContent = pdfViewerState.numPages > 0
      ? `Página ${pdfViewerState.pageNum} de ${pdfViewerState.numPages}`
      : 'Página —';
  }
  if (prevBtn) prevBtn.disabled = pdfViewerState.pageNum <= 1;
  if (nextBtn) nextBtn.disabled = pdfViewerState.pageNum >= pdfViewerState.numPages;
  if (zoomEl) zoomEl.textContent = `${Math.round(pdfViewerState.scale * 100)}%`;
}

async function renderPdfPage(pageNumber, expectedSessionId = pdfViewerState.sessionId) {
  if (!pdfViewerState.doc || expectedSessionId !== pdfViewerState.sessionId) return;
  const clamped = Math.max(1, Math.min(pdfViewerState.numPages, pageNumber));
  pdfViewerState.pageNum = clamped;
  updatePdfToolbarUi();

  const wrap = document.getElementById('pdfCanvasWrap');
  const canvas = document.getElementById('pdfCanvas');
  if (!wrap || !canvas) return;

  if (pdfViewerState.renderTask) {
    try { pdfViewerState.renderTask.cancel(); } catch (_e) {}
    pdfViewerState.renderTask = null;
  }

  try {
    const page = await pdfViewerState.doc.getPage(clamped);
    if (expectedSessionId !== pdfViewerState.sessionId) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport(pdfViewerState.scale);
    const scaledViewport = page.getViewport(pdfViewerState.scale * dpr);

    canvas.width = Math.floor(scaledViewport.width);
    canvas.height = Math.floor(scaledViewport.height);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const task = page.render({ canvasContext: ctx, viewport: scaledViewport });
    pdfViewerState.renderTask = task;
    await task.promise;
    pdfViewerState.renderTask = null;
    wrap.scrollTop = 0;
  } catch (err) {
    if (err && err.name === 'RenderingCancelledException') return;
    renderPdfViewerError(`Error al renderizar la página ${clamped} del PDF`, err?.message || String(err));
  }
}

function pdfPrevPage() {
  if (pdfViewerState.pageNum > 1) {
    renderPdfPage(pdfViewerState.pageNum - 1);
  }
}

function pdfNextPage() {
  if (pdfViewerState.pageNum < pdfViewerState.numPages) {
    renderPdfPage(pdfViewerState.pageNum + 1);
  }
}

function pdfChangeZoom(delta) {
  const next = Math.max(0.6, Math.min(2.5, Number((pdfViewerState.scale + delta).toFixed(2))));
  if (next !== pdfViewerState.scale) {
    pdfViewerState.scale = next;
    renderPdfPage(pdfViewerState.pageNum);
  }
}

function renderPdfViewerError(title, detail) {
  const bodyEl = document.getElementById('pdfViewerBody');
  const toolbarEl = document.getElementById('pdfToolbar');
  if (toolbarEl) toolbarEl.style.display = 'none';
  if (bodyEl) {
    bodyEl.innerHTML = `
      <div class="pdf-error-box" role="alert" id="pdfViewerError">
        <strong style="display:block;margin-bottom:6px">❌ ${esc(title)}</strong>
        <div>${esc(detail || 'No fue posible abrir el archivo PDF.')}</div>
      </div>
    `;
  }
}

async function verPdfSeguro(solicitudId, hashFisico, nombreArchivo) {
  destroyActivePdfViewer();
  const currentSession = pdfViewerState.sessionId;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal modal-pdf';

  modal.innerHTML = `
    <div style="flex-shrink:0;display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;flex-wrap:wrap">
      <div>
        <h3 style="margin:0;font-size:1.15rem">📄 ${esc(nombreArchivo)}</h3>
        <div style="font-size:0.8rem;color:var(--text-3)">SHA-256: <code>${esc(hashFisico)}</code></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a id="pdfExternalLink" class="btn btn-outline" download="${esc(nombreArchivo)}" style="display:none;text-decoration:none">⬇️ Descargar PDF</a>
        <button class="btn btn-outline" onclick="closeModal()">Cerrar</button>
      </div>
    </div>
    <div id="pdfToolbar" class="pdf-toolbar" style="display:none">
      <div class="pdf-toolbar-group">
        <button type="button" class="btn btn-outline" id="btnPdfPrev" style="min-height:34px;padding:4px 12px" onclick="pdfPrevPage()" disabled>◀ Anterior</button>
        <span id="pdfPageIndicator" class="pdf-page-indicator">Página 1 de 1</span>
        <button type="button" class="btn btn-outline" id="btnPdfNext" style="min-height:34px;padding:4px 12px" onclick="pdfNextPage()" disabled>Siguiente ▶</button>
      </div>
      <div class="pdf-toolbar-group">
        <button type="button" class="btn btn-outline" id="btnPdfZoomOut" style="min-height:34px;padding:4px 10px" onclick="pdfChangeZoom(-0.2)">−</button>
        <span id="pdfZoomIndicator" style="font-size:0.86rem;font-weight:700;min-width:46px;text-align:center">125%</span>
        <button type="button" class="btn btn-outline" id="btnPdfZoomIn" style="min-height:34px;padding:4px 10px" onclick="pdfChangeZoom(0.2)">+</button>
      </div>
    </div>
    <div id="pdfViewerBody" style="flex:1;min-height:0;width:100%;display:flex;flex-direction:column;overflow:hidden;color:var(--text-3)">
      <div style="margin:auto">Cargando PDF de forma segura...</div>
    </div>
  `;
  backdrop.classList.add('open');

  try {
    const res = await fetch(`/api/solicitudes/${solicitudId}/documentos/${encodeURIComponent(hashFisico)}/ver`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (currentSession !== pdfViewerState.sessionId) return;

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    if (currentSession !== pdfViewerState.sessionId) return;

    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error('El documento PDF devuelto está vacío.');
    }

    const pdfBytes = new Uint8Array(arrayBuffer);
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    if (activePdfBlobUrl) URL.revokeObjectURL(activePdfBlobUrl);
    activePdfBlobUrl = URL.createObjectURL(blob);

    const linkEl = document.getElementById('pdfExternalLink');
    if (linkEl) {
      linkEl.href = activePdfBlobUrl;
      linkEl.style.display = 'inline-flex';
    }

    const pdfLib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
    if (!pdfLib || typeof pdfLib.getDocument !== 'function') {
      throw new Error('El motor local PDF.js no se encuentra cargado en el navegador.');
    }

    if (pdfLib.GlobalWorkerOptions) {
      pdfLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.js';
    }

    const loadingTask = pdfLib.getDocument({ data: pdfBytes });
    const pdfDoc = await loadingTask.promise;
    if (currentSession !== pdfViewerState.sessionId) {
      try { pdfDoc.destroy(); } catch (_e) {}
      return;
    }

    pdfViewerState.doc = pdfDoc;
    pdfViewerState.numPages = pdfDoc.numPages || 1;
    pdfViewerState.pageNum = 1;
    pdfViewerState.scale = 1.25;

    const toolbarEl = document.getElementById('pdfToolbar');
    const bodyEl = document.getElementById('pdfViewerBody');
    if (toolbarEl) toolbarEl.style.display = 'flex';
    if (bodyEl) {
      bodyEl.innerHTML = `<div id="pdfCanvasWrap" class="pdf-canvas-wrap"><canvas id="pdfCanvas" class="pdf-canvas"></canvas></div>`;
    }

    await renderPdfPage(1, currentSession);
  } catch (err) {
    if (currentSession !== pdfViewerState.sessionId) return;
    renderPdfViewerError('No fue posible visualizar el PDF', err?.message || String(err));
  }
}

// ==========================================
// SUPERVISIONES V1 (Sin checklists falsos)
// ==========================================
function abrirSupervision(id, puntoControl) {
  window.currentSolicitudId = id;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';

  const titulos = {
    'aprobacion_solicitud': 'Aprobar Inicio de Procesamiento (SECOP II)',
    'verificacion_carga': 'Verificación de Carga en SIA Observa',
    'revision_certificado': 'Revisión y Aprobación del Certificado'
  };

  modal.innerHTML = `
    <h3>🔍 ${titulos[puntoControl] || 'Supervisión'}</h3>
    <p style="margin-bottom:1rem;font-size:0.9rem;color:var(--text-2)">Solicitud #${id}. Confirme su decisión auditada.</p>
    <div class="form-group">
      <label>Comentario / Observación</label>
      <textarea id="comentarioSupervision" class="form-control" placeholder="Escriba observación..."></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-reject" onclick="enviarDecision('${puntoControl}', 'rechazado')">Rechazar</button>
      <button class="btn btn-approve" onclick="enviarDecision('${puntoControl}', 'aprobado')">Aprobar y Continuar</button>
    </div>
  `;
  backdrop.classList.add('open');
}

async function enviarDecision(puntoControl, decision) {
  const comentario = document.getElementById('comentarioSupervision').value;
  const id = window.currentSolicitudId;
  try {
    await apiPostJson('/api/supervision/decidir', { solicitudId: id, puntoControl, decision, comentario });
    showToast(`Solicitud #${id} marcada como: ${decision}`, 'success');
    closeModal();
    refreshData();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function abrirSupervisionAbogado(id) {
  window.currentSolicitudId = id;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';

  let expInfo = null;
  try {
    const res = await apiGet(`/api/solicitudes/${id}/expediente`);
    expInfo = res?.data;
  } catch (_e) {}

  const slotsResumen = expInfo?.analizado
    ? Object.values(expInfo.seleccionActivaPorSlot || {})
      .filter(sl => sl.esObligatorio)
      .map(sl => `<div>${['PERTINENT_OK', 'HUMAN_RESOLVED_OK', 'COMPLEMENTARY_PAYMENTS_OK'].includes(sl.estadoSlot) ? '🟢' : '🔴'} ${esc(sl.tipoDocumental)} (${esc(sl.estadoSlot)})</div>`)
      .join('')
    : '<div style="color:var(--danger)">Sin análisis documental V2 verificado.</div>';

  modal.innerHTML = `
    <h3>⚖️ Revisión Jurídica — Solicitud #${id}</h3>
    <div style="background:var(--bg-3);border:1px solid var(--border);padding:1rem;border-radius:10px;margin-bottom:1rem">
      <div style="font-weight:700;margin-bottom:8px;color:var(--gov-blue)">Estado real de documentos obligatorios (V2):</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:0.9rem">${slotsResumen}</div>
    </div>
    <div class="form-group">
      <label>Nombre del Abogado / Supervisor Firmante</label>
      <input type="text" id="nombreAbogadoFirmante" class="form-control" value="${esc(currentUser?.nombre || 'Dirección Jurídica')}">
    </div>
    <div class="form-group">
      <label>Observación</label>
      <textarea id="comentarioAbogado" class="form-control" placeholder="Observación de visto bueno..."></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-reject" onclick="firmarComoAbogado(${id}, 'rechazado')">Rechazar</button>
      <button class="btn btn-approve" onclick="firmarComoAbogado(${id}, 'aprobado')">Aprobar y Firmar</button>
    </div>
  `;
  backdrop.classList.add('open');
}

async function firmarComoAbogado(id, decision) {
  const abogado = document.getElementById('nombreAbogadoFirmante')?.value || '';
  const comentario = document.getElementById('comentarioAbogado')?.value || '';
  try {
    await apiPostJson(`/api/solicitudes/${id}/firmar-abogado`, { decision, abogado, comentario });
    showToast(decision === 'aprobado' ? 'Certificado aprobado y enviado' : 'Solicitud rechazada', decision === 'aprobado' ? 'success' : 'warning');
    closeModal();
    refreshData();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function closeModal() {
  destroyActivePdfViewer();
  document.getElementById('modalBackdrop').classList.remove('open');
  document.getElementById('modalContent').className = 'modal';
  if (activePdfBlobUrl) {
    URL.revokeObjectURL(activePdfBlobUrl);
    activePdfBlobUrl = null;
  }
}

// ==========================================
// VISTA: Colas de Trabajo (Workers)
// ==========================================
function renderColas() {
  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = `
    <div class="section-header">
      <div class="section-title">⚙️ Estado de los Workers (BullMQ)</div>
    </div>
    <div class="stats-grid" id="colasGrid" style="grid-template-columns: repeat(auto-fit, minmax(280px, 1fr))">
      <div class="empty-state">Monitoreando servicios...</div>
    </div>
  `;
  refreshData();
}

async function cargarColas() {
  try {
    const result = await apiGet('/api/colas');
    if (result && result.exito) {
      const colasGrid = document.getElementById('colasGrid');
      colasGrid.innerHTML = Object.values(result.data).map(c => {
        const isProcessing = c.active > 0;
        const hasFailures = c.failed > 0 && !isProcessing;
        const badgeClass = isProcessing ? 'badge-active' : hasFailures ? 'badge-error' : 'badge-done';
        const badgeLabel = isProcessing ? 'PROCESANDO' : hasFailures ? 'CON FALLOS' : 'EN ESPERA';
        return `
          <div class="stat-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px">
              <span style="font-weight:700;font-size:1.02rem;color:var(--text-0)">${esc(c.nombre)}</span>
              <span class="badge ${badgeClass}" style="margin-left:auto;font-size:0.78rem;padding:4px 10px">${badgeLabel}</span>
            </div>
            <div style="font-size:0.9rem;color:var(--text-3);margin-bottom:1.1rem">${esc(c.descripcion)}</div>
            <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:10px;text-align:center">
              <div style="background:var(--bg-3);border:1px solid var(--border);padding:10px 6px;border-radius:10px">
                <div style="font-size:0.78rem;font-weight:600;color:var(--text-3)">Activos</div>
                <div style="font-weight:800;font-size:1.35rem;color:var(--accent)">${c.active}</div>
              </div>
              <div style="background:var(--bg-3);border:1px solid var(--border);padding:10px 6px;border-radius:10px">
                <div style="font-size:0.78rem;font-weight:600;color:var(--text-3)">Espera</div>
                <div style="font-weight:800;font-size:1.35rem;color:var(--warning)">${c.waiting}</div>
              </div>
              <div style="background:var(--bg-3);border:1px solid var(--border);padding:10px 6px;border-radius:10px">
                <div style="font-size:0.78rem;font-weight:600;color:var(--text-3)">Fallidos</div>
                <div style="font-weight:800;font-size:1.35rem;color:var(--danger)">${c.failed}</div>
              </div>
            </div>
          </div>
        `;
      }).join('');
    }
  } catch (e) {
    console.error(e);
  }
}

// ==========================================
// VISTA: Auditoría
// ==========================================
function renderAuditoria() {
  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = `
    <div class="section-header">
      <div class="section-title">📜 Trazabilidad de Auditoría e Incidentes</div>
      <span style="font-size:0.84rem;color:var(--text-3)">Zona horaria: <strong>America/Bogota (UTC-5)</strong></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Fecha y Hora (Bogotá)</th>
            <th>Nivel</th>
            <th>Módulo</th>
            <th>Evento</th>
            <th>Detalle del Proceso</th>
          </tr>
        </thead>
        <tbody id="auditoriaTable">
          <tr><td colspan="5" class="empty-state">Buscando logs de auditoría...</td></tr>
        </tbody>
      </table>
    </div>
  `;
  cargarAuditoria();
}

async function cargarAuditoria() {
  try {
    const result = await apiGet('/api/auditoria?limite=150');
    if (result && result.exito) {
      const tbody = document.getElementById('auditoriaTable');
      if (!result.data || result.data.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No hay registros de auditoría</td></tr>';
        return;
      }
      tbody.innerHTML = result.data.map(a => {
        const badgeClass = a.nivel === 'error' ? 'badge-error' : a.nivel === 'success' ? 'badge-done' : a.nivel === 'warn' ? 'badge-pending' : 'badge-active';
        return `
          <tr>
            <td style="font-size:0.9rem;color:var(--text-3);white-space:nowrap">${esc(formatBogotaDateTime(a.timestamp))}</td>
            <td><span class="badge ${badgeClass}" style="font-size:0.78rem">${esc(a.nivel.toUpperCase())}</span></td>
            <td><strong style="color:var(--text-0)">${esc(a.workflow)}</strong></td>
            <td><code style="background:var(--bg-3);padding:3px 8px;border-radius:6px;border:1px solid var(--border);font-size:0.85rem">${esc(a.evento)}</code></td>
            <td style="color:var(--text-1);font-size:0.92rem">${esc(a.detalle)}</td>
          </tr>
        `;
      }).join('');
    }
  } catch (e) {
    console.error(e);
  }
}

// ==========================================
// UTILS: Toast notifications
// ==========================================
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(30px)';
    setTimeout(() => toast.remove(), 300);
  }, 4500);
}
