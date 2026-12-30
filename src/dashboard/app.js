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
let currentExpedienteDocsGenData = null;
let currentExpedienteRespuestasData = null;
let currentExpedienteTab = 'conflictos';
let activePdfBlobUrl = null;
let autoRefreshTimer = null;
const liveStageProgressBySolicitud = {};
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
  if (runtimeConfig?.permisos?.puedeOperar !== undefined) return Boolean(runtimeConfig.permisos.puedeOperar);
  return currentUser && ['admin', 'ingeniero', 'operador', 'supervisor'].includes(currentUser.rol);
}

function canViewDiagnostics() {
  if (runtimeConfig?.permisos?.puedeVerDiagnostico !== undefined) return Boolean(runtimeConfig.permisos.puedeVerDiagnostico);
  return currentUser && ['admin', 'ingeniero'].includes(currentUser.rol);
}

function canManageUsers() {
  if (runtimeConfig?.permisos?.puedeGestionarUsuarios !== undefined) return Boolean(runtimeConfig.permisos.puedeGestionarUsuarios);
  return currentUser && currentUser.rol === 'admin';
}

function getRoleDisplayLabel(rol) {
  const labels = {
    admin: 'Administrador Técnico',
    ingeniero: 'Ingeniero de Soporte',
    operador: 'Operador SIA',
    supervisor: 'Operador / Supervisor SIA',
    visor: 'Consulta (Solo lectura)'
  };
  return labels[rol] || rol || 'Usuario';
}

function traducirMotivoBloqueo(codigoRaw) {
  const code = String(codigoRaw || '');
  if (code.startsWith('VERSION_CONFLICT_REQUIRES_REVIEW:')) {
    const tipo = code.split(':')[1] || 'documento';
    return `Existen múltiples versiones del documento (${tipo.replace(/_/g, ' ')}) para la misma cuenta. Compare las versiones y seleccione cuál es válida.`;
  }
  if (code.startsWith('MISSING_MANDATORY_SLOT:') || code.startsWith('MISSING_MANDATORY_DOCUMENT:')) {
    const tipo = (code.split(':')[1] || '').split('::')[0] || 'documento obligatorio';
    return `Falta adjuntar un documento obligatorio: ${tipo.replace(/_/g, ' ')}.`;
  }
  if (code.startsWith('UNVERIFIED_CONTRACT_IDENTITY:')) {
    return 'Uno de los documentos obligatorios no acredita con evidencia suficiente el número de contrato.';
  }
  if (code.startsWith('OCR_REQUIRES_HUMAN_REVIEW:')) {
    return 'Un documento escaneado procesado con OCR local presenta calidad ambigua o baja confianza y requiere verificación humana.';
  }
  if (code.startsWith('PENDING_OCR')) {
    return 'Hay archivos escaneados sin texto legible pendientes de OCR o reemplazo por una versión más nítida.';
  }
  if (code.startsWith('SIA_PREVIOUS_UPLOAD_AMBIGUOUS') || code.startsWith('SIA_UPLOAD_OUTCOME_AMBIGUOUS')) {
    return 'Un intento anterior de carga en SIA Observa terminó con resultado incierto. Verifique directamente en SIA Observa antes de reintentar.';
  }
  if (code.startsWith('SECURITY_ALERT:')) {
    return 'Se detectó una alerta de seguridad en el contenido de un documento. Requiere revisión antes de continuar.';
  }
  if (code.startsWith('CONTRADICTION:')) {
    return 'Se detectó una contradicción material entre documentos del contrato. Revise la pestaña de Datos Consolidados.';
  }
  if (code.startsWith('EXTERNAL_INTEGRATION_DISABLED:')) {
    return 'La integración externa correspondiente está deshabilitada por configuración de seguridad.';
  }
  return code;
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
    document.getElementById('userRole').textContent = getRoleDisplayLabel(payload.rol);
    document.getElementById('userAvatar').textContent = payload.nombre.charAt(0).toUpperCase();
  } catch (e) {
    console.error('Error parseando token:', e);
  }

  await cargarRuntimeConfig();
  const btnNueva = document.getElementById('btnNuevaSolicitud');
  if (btnNueva) btnNueva.style.display = canOperate() ? 'inline-flex' : 'none';
  const navColas = document.getElementById('navColas');
  const navDiag = document.getElementById('navDiagnostico');
  const navUsers = document.getElementById('navUsuarios');
  if (navColas) navColas.style.display = canViewDiagnostics() ? 'flex' : 'none';
  if (navDiag) navDiag.style.display = canViewDiagnostics() ? 'flex' : 'none';
  if (navUsers) navUsers.style.display = canManageUsers() ? 'flex' : 'none';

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
    chip('Correo IMAP', ints.emailImap),
    chip('Correo SMTP', ints.emailSmtp),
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

async function apiSendJson(method, url, body = {}) {
  const res = await fetch(url, {
    method,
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

async function apiPostJson(url, body = {}) {
  return apiSendJson('POST', url, body);
}

async function apiPutJson(url, body = {}) {
  return apiSendJson('PUT', url, body);
}

async function apiPatchJson(url, body = {}) {
  return apiSendJson('PATCH', url, body);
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
    const activeEstados = new Set(['descargando_secop', 'validando_pdfs', 'subiendo_sia', 'extrayendo_datos', 'generando_certificado']);
    if (data?.solicitudId && data?.estadoNuevo && !activeEstados.has(data.estadoNuevo)) {
      delete liveStageProgressBySolicitud[String(data.solicitudId)];
    }
    if (data && data.descripcion) {
      showToast(`Solicitud #${data.solicitudId}: ${data.descripcion}`, 'info');
    }
    scheduleRefresh(data?.solicitudId);
  });

  socket.on('job:completed', () => {
    scheduleRefresh(null);
  });

  socket.on('job:progress', (evt) => {
    const p = evt?.progress;
    if (!p || typeof p !== 'object') return;
    const solId = Number(p.solicitudId);
    const faseId = p.fase;
    if (!solId || !faseId) return;
    const pct = Math.max(0, Math.min(100, Number(p.pct) || 0));
    actualizarBarraProgresoEtapaEnDom(solId, faseId, pct, p.detalle || '');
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
    'diagnostico': 'Diagnóstico Técnico y Salud del Sistema',
    'usuarios': 'Gestión de Usuarios y Roles Institucionales',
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
  } else if (view === 'diagnostico') {
    renderDiagnostico();
  } else if (view === 'usuarios') {
    renderUsuarios();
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
function formatearCuentaVisible(numeroPago) {
  const raw = String(numeroPago || '').trim();
  if (!raw || /^(?:NO_ENCONTRADO|NO ENCONTRADO|-+)$/i.test(raw)) {
    return 'Cuenta por identificar';
  }
  if (/[y,]|\s+al\s+/i.test(raw)) {
    return `Cuentas ${raw}`;
  }
  return `Cuenta #${raw}`;
}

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
          <div style="font-size:0.8rem;color:var(--text-3)">${esc(formatearCuentaVisible(s.numero_pago))}</div>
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

function formatBadgeAuditoriaCruzada(estado) {
  if (estado === 'APROBADO') return '<span class="badge badge-done" style="font-size:0.76rem">✅ APROBADO</span>';
  if (estado === 'COINCIDENCIA_PARCIAL') return '<span class="badge badge-pending" style="font-size:0.76rem">🟡 COINCIDENCIA PARCIAL</span>';
  if (estado === 'NO_COINCIDE') return '<span class="badge badge-error" style="font-size:0.76rem">🔴 NO COINCIDE</span>';
  if (estado === 'NO_ENCONTRADO') return '<span class="badge badge-pending" style="font-size:0.76rem">⚠️ NO ENCONTRADO</span>';
  if (estado === 'ERROR_DESCARGA') return '<span class="badge badge-error" style="font-size:0.76rem">⚪ ERROR DE DESCARGA</span>';
  return '<span class="badge badge-active" style="font-size:0.76rem">🔵 PENDIENTE DE REVISIÓN</span>';
}

function renderSeccionAuditoriaCruzada(auditoria) {
  if (!auditoria || !Array.isArray(auditoria.categorias)) return '';
  const res = auditoria.resumen || {};
  const rows = [];
  for (const cat of auditoria.categorias) {
    if (!cat.documentos || cat.documentos.length === 0) {
      rows.push(`
        <tr>
          <td><strong>${esc(cat.nombreSIA)}</strong><div style="font-size:0.76rem;color:var(--text-3)">Botón azul: ${esc(cat.contadorBotonAzul ?? 0)}</div></td>
          <td>—</td>
          <td>—</td>
          <td>${formatBadgeAuditoriaCruzada('NO_ENCONTRADO')}</td>
          <td style="font-size:0.84rem">Sin archivos registrados en SIA Observa para esta categoría.</td>
        </tr>
      `);
      continue;
    }
    for (const d of cat.documentos) {
      rows.push(`
        <tr>
          <td>
            <strong>${esc(cat.nombreSIA)}</strong>
            <div style="font-size:0.76rem;color:var(--text-3)">Botón azul: ${esc(cat.contadorBotonAzul ?? 0)} ${d.esMasReciente ? '· <strong>Más reciente</strong>' : ''}</div>
          </td>
          <td style="font-size:0.84rem">
            <strong>${esc(d.documentoOrigenSia || '-')}</strong>
            <div style="font-size:0.75rem;color:var(--text-3)">SIA · ${esc(d.fechaCargaSia || '-')} · <code>${esc((d.hashSia || '').slice(0, 12) || '-')}</code></div>
          </td>
          <td style="font-size:0.84rem">
            <strong>${esc(d.documentoEquivalenteSecop ? limpiarNombreArchivoVisible(d.documentoEquivalenteSecop) : '—')}</strong>
            ${d.hashSecop ? `<div style="font-size:0.75rem;color:var(--text-3)">SECOP II · Similitud ${Math.round((d.similitudContenido || 0) * 100)}% · <code>${esc(d.hashSecop.slice(0, 12))}</code></div>` : ''}
          </td>
          <td>${formatBadgeAuditoriaCruzada(d.estado)}</td>
          <td style="font-size:0.84rem">
            <div>${esc(d.justificacion || '')}</div>
            ${(d.diferencias || []).length > 0 ? `<div style="color:var(--danger);font-size:0.78rem;margin-top:3px">Diferencias: ${esc(d.diferencias.join(' · '))}</div>` : ''}
          </td>
        </tr>
      `);
    }
  }

  return `
    <div class="section" style="margin-top:16px">
      <div class="section-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <div class="section-title" style="font-size:1.05rem">🔄 Auditoría Cruzada SIA Observa ↔ SECOP II</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:0.8rem">
          ${formatBadgeAuditoriaCruzada(auditoria.estadoGlobal)}
          <span class="badge badge-done">✅ ${res.aprobados || 0}</span>
          <span class="badge badge-pending">🟡 ${res.coincidenciaParcial || 0}</span>
          <span class="badge badge-error">🔴 ${res.noCoincide || 0}</span>
          <span class="badge badge-pending">⚠️ ${res.noEncontrado || 0}</span>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Categoría SIA</th>
              <th>Origen SIA Observa</th>
              <th>Equivalente SECOP II</th>
              <th>Estado</th>
              <th>Evidencia y Justificación</th>
            </tr>
          </thead>
          <tbody>${rows.join('')}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderTarjetaVerificacionSia(verifSia) {
  if (!verifSia || !verifSia.consultado) return '';
  const ib = verifSia.informacionBasica || null;
  const cot = verifSia.cotejo || null;
  const valReq = verifSia.validacionRequisitosSia || null;
  const resumenCot = cot?.resumen
    ? `${cot.resumen.concordantes}/${cot.resumen.totalCampos} campos concordantes`
    : (verifSia.estadoCotejo || '-');

  const estadoSiaBadge = valReq
    ? (valReq.estado === 'CUMPLE'
        ? '<span class="badge badge-done" style="font-size:0.78rem">✅ CUMPLE</span>'
        : (valReq.estado === 'NO_CUMPLE'
            ? '<span class="badge badge-error" style="font-size:0.78rem">❌ NO CUMPLE</span>'
            : '<span class="badge badge-pending" style="font-size:0.78rem">⚠️ REQUIERE VERIFICACIÓN</span>'))
    : '';

  const obsHtml = (valReq?.observaciones || []).length > 0
    ? `<ul style="margin:8px 0 0 1.2rem;font-size:0.86rem;line-height:1.45">${valReq.observaciones.map(o => `
        <li>
          <strong>${esc(o.documento)}</strong> (${esc(o.cuentaOPeriodo)}): ${esc(o.motivoExigencia)}
          <div style="color:var(--text-3);font-size:0.82rem">Evidencia: ${esc(o.evidenciaUtilizada)} · Acción: ${esc(o.accionRequerida)}</div>
        </li>
      `).join('')}</ul>`
    : '';

  const docsReqHtml = (valReq?.documentosVerificados || []).length > 0
    ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${valReq.documentosVerificados.map(d => {
        const cls = d.estado === 'VERIFICADO' ? 'badge-done' : (d.estado === 'SIN_CONFIRMACION_CONTENIDO' ? 'badge-pending' : 'badge-error');
        const ic = d.estado === 'VERIFICADO' ? '✓' : (d.estado === 'SIN_CONFIRMACION_CONTENIDO' ? '?' : '✕');
        return `<span class="badge ${cls}" style="font-size:0.74rem" title="${esc(d.evidencia)}">${ic} ${esc(d.nombreSIA)}</span>`;
      }).join('')}</div>`
    : '';

  if (!verifSia.existe) {
    return `
      <div class="exp-alert-box" style="background:var(--danger-dim);border-color:#fecaca;color:var(--danger);margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <strong>🏛️ SIA Observa: ${verifSia.errorMensaje ? 'Error al consultar el contrato' : 'El contrato NO existe en SIA Observa'}</strong>
          ${estadoSiaBadge}
        </div>
        <div style="margin-top:4px;font-size:0.9rem">
          ${verifSia.errorMensaje ? esc(verifSia.errorMensaje) : esc(valReq?.resumenTexto || 'El contrato aún no aparece registrado en SIA Observa.')}
        </div>
        ${obsHtml}
      </div>
    `;
  }

  const audCruzada = verifSia.auditoriaCruzadaSiaSecop || null;
  const audBadgeHtml = audCruzada?.resumen
    ? `<div style="margin-top:6px;font-size:0.84rem;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <strong>Auditoría Cruzada SIA ↔ SECOP II:</strong> ${formatBadgeAuditoriaCruzada(audCruzada.estadoGlobal)}
        <span>✅ ${audCruzada.resumen.aprobados || 0} Aprobado(s)</span>
        <span>🟡 ${audCruzada.resumen.coincidenciaParcial || 0} Parcial(es)</span>
        <span>🔴 ${audCruzada.resumen.noCoincide || 0} No coincide(n)</span>
        <span>⚠️ ${audCruzada.resumen.noEncontrado || 0} No encontrado(s)</span>
      </div>`
    : '';

  const cTramite = (valReq?.cuentasEnTramite || valReq?.secuencia?.cuentasActuales || []).join(', ');
  const cAnteriores = (valReq?.cuentasAnteriores || []).join(', ');
  const viabTxt = valReq?.viabilidadTramite || (valReq?.estado === 'CUMPLE' ? 'VIABLE' : (valReq?.estado === 'NO_CUMPLE' ? 'BLOQUEADO' : 'REQUIERE_REVISION_HUMANA'));
  const viabCls = viabTxt === 'VIABLE' ? 'badge-done' : (viabTxt === 'BLOQUEADO' ? 'badge-error' : 'badge-pending');
  const dimensionesHtml = `
    <div style="margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;font-size:0.8rem">
      <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.65);border:1px solid var(--border)">
        <div style="color:var(--text-3)">1. Datos contractuales</div>
        <strong>${esc(resumenCot)}</strong>
      </div>
      <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.65);border:1px solid var(--border)">
        <div style="color:var(--text-3)">2. Concordancia SIA ↔ SECOP</div>
        ${audCruzada?.estadoGlobal ? formatBadgeAuditoriaCruzada(audCruzada.estadoGlobal) : '<strong>Sin cotejo</strong>'}
      </div>
      <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.65);border:1px solid var(--border)">
        <div style="color:var(--text-3)">3. Requisitos SIA (${cAnteriores ? `Ant: ${esc(cAnteriores)}` : '1er cobro'})</div>
        ${estadoSiaBadge || '<strong>-</strong>'}
      </div>
      <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.65);border:1px solid var(--border)">
        <div style="color:var(--text-3)">4. Viabilidad (${cTramite ? `Trámite: ${esc(cTramite)}` : 'Contrato'})</div>
        <span class="badge ${viabCls}" style="font-size:0.74rem">${esc(viabTxt)}</span>
      </div>
    </div>
  `;

  const boxWarn = verifSia.estadoCotejo === 'DISCREPANCIAS_DETECTADAS' || (valReq && valReq.estado !== 'CUMPLE');
  return `
    <div class="exp-alert-box ${boxWarn ? '' : 'ok'}" style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <strong>🏛️ Contrato verificado en SIA Observa (IDC: ${esc(verifSia.siaIdc || '-')}) — Cotejo: ${esc(resumenCot)}</strong>
        <div style="display:flex;gap:8px;align-items:center">
          ${estadoSiaBadge}
          <span style="font-size:0.82rem;color:var(--text-3)">Estado SIA: ${esc(ib?.estadoContrato || '-')} · ${esc(formatBogotaDateTime(verifSia.verificadoEn))}</span>
        </div>
      </div>
      ${dimensionesHtml}
      ${valReq?.resumenTexto ? `<div style="margin-top:6px;font-size:0.89rem">${esc(valReq.resumenTexto)}</div>` : ''}
      ${audBadgeHtml}
      ${docsReqHtml}
      ${obsHtml}
      ${ib ? `
        <div style="margin-top:6px;font-size:0.86rem;display:flex;flex-wrap:wrap;gap:14px">
          <span><strong>Valor:</strong> ${esc(ib.valor?.valorInicialTexto || '-')}</span>
          <span><strong>Suscripción:</strong> ${esc(ib.fechaSuscripcion || '-')}</span>
          <span><strong>Acta Inicio:</strong> ${esc(ib.fechaActaInicio || '-')}</span>
          <span><strong>Finalización:</strong> ${esc(ib.fechaFinalizacion || '-')}</span>
          <span><strong>Año:</strong> ${esc(ib.anioSuscripcion || '-')}</span>
        </div>
      ` : ''}
    </div>
  `;
}

function renderTarjetaResumenTramite(resumen) {
  if (!resumen) return '';
  const cls = !resumen.cuentasLabel
    ? 'alerta-cuenta'
    : (resumen.esPrimeraCuenta ? 'primera-cuenta' : 'cuenta-posterior');
  const contratistaHtml = resumen.contratistaEncontrado
    ? `${esc(resumen.contratista)} ${resumen.contratistaVerificado ? '<span class="badge badge-done" style="font-size:0.72rem;padding:2px 7px;margin-left:4px">✓ Verificado en contrato</span>' : ''}`
    : '<span style="color:#b45309;font-weight:700">⚠️ No encontrado para este contrato</span>';
  const advHtml = (resumen.advertenciaContratista || resumen.advertenciaCuentas)
    ? `<div class="tramite-summary-warn">⚠️ ${esc(resumen.advertenciaContratista || resumen.advertenciaCuentas)}</div>`
    : '';

  return `
    <div class="tramite-summary-card ${cls}">
      <div class="tramite-summary-title">
        <span>${esc(resumen.icono || '📋')} ${esc(resumen.titulo || 'RESUMEN DEL TRÁMITE')}</span>
        <span class="badge ${resumen.esPrimeraCuenta ? 'badge-done' : 'badge-active'}" style="font-size:0.76rem;padding:3px 9px">${esc(resumen.estadoValidacion || '-')}</span>
      </div>
      <div class="tramite-summary-grid">
        <div class="tramite-summary-item"><strong>Contratista:</strong> ${contratistaHtml}</div>
        <div class="tramite-summary-item"><strong>Número de contrato:</strong> <code>${esc(resumen.codigoContrato || '-')}</code></div>
        <div class="tramite-summary-item"><strong>${esc(resumen.etiquetaCuentas || 'Cuenta por cobrar')}:</strong> ${esc(resumen.cuentasLabel || 'Por identificar')}</div>
        <div class="tramite-summary-item"><strong>Tipo de solicitud:</strong> ${esc(resumen.tipoSolicitud || '-')}</div>
        <div class="tramite-summary-item"><strong>${esc(resumen.comprobanteEgresoEtiqueta || 'Comprobante de egreso')}:</strong> ${esc(resumen.comprobanteEgresoValor || '-')}</div>
        <div class="tramite-summary-item"><strong>Informes de validación:</strong> ${esc(resumen.informesValidacionLabel || '-')}</div>
      </div>
      ${advHtml}
    </div>
  `;
}

let nsPreviewTimer = null;
function programarPreviewNuevaSolicitud() {
  if (nsPreviewTimer) clearTimeout(nsPreviewTimer);
  nsPreviewTimer = setTimeout(actualizarPreviewNuevaSolicitud, 350);
}

async function actualizarPreviewNuevaSolicitud() {
  const contratoEl = document.getElementById('nsContrato');
  const pagoEl = document.getElementById('nsPago');
  const contratistaEl = document.getElementById('nsContratista');
  const hintEl = document.getElementById('nsContratistaHint');
  const previewEl = document.getElementById('nsResumenPreview');
  if (!contratoEl || !pagoEl || !previewEl) return;

  const contrato = contratoEl.value.trim();
  const cuentas = pagoEl.value.trim();
  if (!contrato) {
    previewEl.innerHTML = '';
    if (hintEl) hintEl.textContent = '';
    return;
  }

  try {
    const res = await apiGet(`/api/contratos/${encodeURIComponent(contrato)}/info?cuentas=${encodeURIComponent(cuentas)}`);
    const d = res?.data;
    if (!d) return;

    if (d.contratistaEncontrado && d.contratista && contratistaEl) {
      if (!contratistaEl.dataset.manualEdited || !contratistaEl.value.trim()) {
        contratistaEl.value = d.contratista;
      }
      if (hintEl) {
        hintEl.style.color = 'var(--success)';
        hintEl.textContent = d.contratistaVerificado
          ? '✓ Contratista oficial recuperado automáticamente del contrato (verificado).'
          : '✓ Contratista recuperado automáticamente del sistema para este contrato.';
      }
    } else {
      if (contratistaEl && !contratistaEl.dataset.manualEdited) {
        contratistaEl.value = '';
      }
      if (hintEl) {
        hintEl.style.color = '#b45309';
        hintEl.textContent = '⚠️ No se encontró contratista previo para este contrato. Ingréselo manualmente si es un contrato nuevo.';
      }
    }

    previewEl.innerHTML = renderTarjetaResumenTramite(d.resumenTramite);
  } catch (_e) {
    previewEl.innerHTML = '';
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
          <input type="text" id="nsContrato" class="form-control" placeholder="Ej. 4940-2026" oninput="programarPreviewNuevaSolicitud()" required>
        </div>
        <div class="form-group">
          <label for="nsPago">Cuenta(s) de Cobro por tramitar *</label>
          <input type="text" id="nsPago" class="form-control" placeholder="Ej. 1, 1 y 2, 3 y 4, 5, 6 y 7" value="1" oninput="programarPreviewNuevaSolicitud()" required>
        </div>
      </div>

      <div class="form-group">
        <label for="nsContratista">Contratista (se autocompleta si ya existe en el contrato)</label>
        <input type="text" id="nsContratista" class="form-control" placeholder="Nombre completo o razón social del contratista" oninput="this.dataset.manualEdited='1'">
        <div id="nsContratistaHint" style="font-size:0.8rem;margin-top:4px;font-weight:600"></div>
      </div>

      <div id="nsResumenPreview"></div>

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
  programarPreviewNuevaSolicitud();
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
    const [expRes, solRes, docsRes, respRes] = await Promise.all([
      apiGet(`/api/solicitudes/${solicitudId}/expediente`),
      apiGet(`/api/solicitudes/${solicitudId}`),
      apiGet(`/api/solicitudes/${solicitudId}/documentos-generados`).catch(() => null),
      apiGet(`/api/solicitudes/${solicitudId}/respuestas`).catch(() => null)
    ]);
    if (!expRes || !solRes) return;
    currentExpedienteData = expRes.data;
    currentSolicitudDetailData = solRes.data;
    currentExpedienteDocsGenData = docsRes?.data || { prevalidacion: null, documentos: [] };
    currentExpedienteRespuestasData = respRes?.data || { borradores: [], adjuntosAprobadosDisponibles: [] };
    renderExpedienteView();
  } catch (err) {
    showToast(`Error cargando expediente: ${err.message}`, 'error');
  }
}

function actualizarBarraProgresoEtapaEnDom(solicitudId, faseId, pct, detalle) {
  const key = String(solicitudId);
  if (!liveStageProgressBySolicitud[key]) liveStageProgressBySolicitud[key] = {};
  liveStageProgressBySolicitud[key][faseId] = { pct, detalle };

  if (currentView !== 'expediente' || Number(currentExpedienteSolicitudId) !== Number(solicitudId)) return;
  const stepEl = document.querySelector(`.timeline-step[data-timeline-fase="${faseId}"]`);
  if (!stepEl) return;
  const fillEl = stepEl.querySelector('.timeline-progress-fill');
  const metaEl = stepEl.querySelector('.timeline-progress-meta');
  if (fillEl) fillEl.style.width = `${pct}%`;
  if (metaEl) {
    metaEl.textContent = detalle ? `${pct}% · ${detalle}` : `${pct}%`;
    metaEl.title = detalle ? `${pct}% — ${detalle}` : `${pct}%`;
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
  const ACTIVE_PROCESSING_ESTADOS = new Set([
    'descargando_secop', 'validando_pdfs', 'subiendo_sia', 'extrayendo_datos', 'generando_certificado'
  ]);
  const liveStages = liveStageProgressBySolicitud[String(s.id)] || {};
  const verifSia = data.verificacionSia || { consultado: false, existe: null };
  const timelineHtml = fases.map(f => {
    let cls = '';
    if (f.id === 'consulta_sia') {
      const liveConsulta = liveStages['consulta_sia'];
      let pct = 0;
      let metaText = 'Sin verificar';
      let metaTitle = 'Haga clic en Verificar en SIA para consultar en solo lectura';
      if (liveConsulta && typeof liveConsulta.pct === 'number' && liveConsulta.pct > 0 && liveConsulta.pct < 100) {
        cls = 'current is-processing';
        pct = liveConsulta.pct;
        metaText = liveConsulta.detalle ? `${pct}% · ${liveConsulta.detalle}` : `${pct}%`;
        metaTitle = liveConsulta.detalle || 'Consultando SIA Observa...';
      } else if (verifSia.consultado && verifSia.existe === true) {
        cls = verifSia.estadoCotejo === 'DISCREPANCIAS_DETECTADAS' ? 'paused' : 'done';
        pct = 100;
        metaText = verifSia.estadoCotejo === 'CONCORDANTE'
          ? '✅ Existe · OK'
          : (verifSia.estadoCotejo === 'DISCREPANCIAS_DETECTADAS' ? '⚠️ Existe · Revisar' : '✅ Existe en SIA');
        const ib = verifSia.informacionBasica || {};
        metaTitle = `Contrato encontrado en SIA Observa (IDC: ${verifSia.siaIdc || '-'}). Valor: ${ib.valor?.valorInicialTexto || '-'} | Suscripción: ${ib.fechaSuscripcion || '-'} | Inicio: ${ib.fechaActaInicio || '-'} | Fin: ${ib.fechaFinalizacion || '-'}`;
      } else if (verifSia.consultado && verifSia.existe === false) {
        cls = verifSia.errorMensaje ? 'blocked' : 'error';
        pct = 100;
        metaText = verifSia.errorMensaje ? '⚠️ Error SIA' : '❌ No existe';
        metaTitle = verifSia.errorMensaje || 'Contrato no registrado en SIA Observa';
      }
      return `
        <div class="timeline-step ${cls}" data-timeline-fase="${esc(f.id)}">
          <div class="timeline-dot">${f.icono}</div>
          <div class="timeline-label">${esc(f.nombre)}</div>
          <div class="timeline-progress"><div class="timeline-progress-fill" style="width:${pct}%"></div></div>
          <div class="timeline-progress-meta" title="${esc(metaTitle)}">${esc(metaText)}</div>
        </div>
      `;
    }

    if (s.estado === 'finalizado') cls = 'done';
    else if (s.faseActual === f.id) {
      if (s.estado === 'integracion_deshabilitada') cls = 'blocked';
      else if (s.estado === 'error') cls = 'error';
      else if (ACTIVE_PROCESSING_ESTADOS.has(s.estado)) cls = 'current is-processing';
      else cls = 'paused';
    } else if (faseActualObj && f.orden < faseActualObj.orden) cls = 'done';

    let pct = 0;
    let metaText = '0%';
    let metaTitle = 'Pendiente';
    if (cls === 'done') {
      pct = 100;
      metaText = '100%';
      metaTitle = 'Completado';
    } else if (cls === 'blocked') {
      pct = 100;
      metaText = 'Bloqueado';
      metaTitle = 'Integración deshabilitada';
    } else if (cls === 'error') {
      pct = 100;
      metaText = 'Error';
      metaTitle = 'Error en etapa';
    } else if (cls === 'paused') {
      pct = 100;
      if (s.estado === 'requiere_reescaneo') {
        metaText = 'Ajuste PDF';
        metaTitle = 'Proceso completado: requiere ajuste o re-escaneo de PDF';
      } else if (s.estado === 'requiere_correccion_documentos') {
        metaText = 'Revisión';
        metaTitle = 'Análisis completado: requiere revisión o corrección documental';
      } else if (
        s.estado === 'pendiente_aprobacion'
        || s.estado === 'pendiente_autorizacion_sia'
        || s.estado === 'pendiente_revision_certificado'
        || s.estado === 'pendiente_firma'
      ) {
        metaText = 'Pendiente';
        metaTitle = 'Esperando aprobación o firma';
      } else {
        metaText = 'En espera';
        metaTitle = 'Etapa detenida en espera de acción humana';
      }
    } else if (cls.startsWith('current')) {
      const live = liveStages[f.id];
      if (live && typeof live.pct === 'number') {
        pct = Math.max(0, Math.min(100, live.pct));
        metaText = live.detalle ? `${pct}% · ${live.detalle}` : `${pct}%`;
        metaTitle = live.detalle ? `${pct}% — ${live.detalle}` : `${pct}%`;
      } else {
        pct = 15;
        metaText = '15% · En curso';
        metaTitle = 'Procesando en worker';
      }
    }

    return `
      <div class="timeline-step ${cls}" data-timeline-fase="${esc(f.id)}">
        <div class="timeline-dot">${f.icono}</div>
        <div class="timeline-label">${esc(f.nombre)}</div>
        <div class="timeline-progress"><div class="timeline-progress-fill" style="width:${pct}%"></div></div>
        <div class="timeline-progress-meta" title="${esc(metaTitle)}">${esc(metaText)}</div>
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
    const motivosHumanos = motivos.map(m => `<li>${esc(traducirMotivoBloqueo(m))}</li>`).join('');
    bannerHtml = `
      <div class="exp-alert-box">
        <strong>⚠️ Expediente detenido por verificación documental (v${exp.versionConcurrencia})</strong>
        <ul style="margin:6px 0 0 1.25rem;font-size:0.92rem;line-height:1.5">${motivosHumanos}</ul>
        <details style="margin-top:8px;font-size:0.82rem;color:var(--text-3)">
          <summary style="cursor:pointer;font-weight:600">Ver detalle técnico</summary>
          <div style="margin-top:4px">${motivos.map(m => `<span class="evidence-chip"><code>${esc(m)}</code></span>`).join(' ')}</div>
        </details>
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
  const resumenTramite = data.resumenTramite || null;
  const contratistaVisible = resumenTramite?.contratista || s.contratista || 'No encontrado para este contrato';
  const cuentasVisible = resumenTramite?.cuentasLabel
    ? (resumenTramite.esAgrupada ? `Cuentas ${resumenTramite.cuentasLabel}` : `Cuenta #${resumenTramite.cuentasLabel}`)
    : formatearCuentaVisible(s.numeroPago);

  const siaBadgeHtml = verifSia.consultado
    ? (verifSia.existe
        ? `<span class="badge ${verifSia.estadoCotejo === 'DISCREPANCIAS_DETECTADAS' ? 'badge-pending' : 'badge-done'}" style="font-size:0.86rem;padding:6px 12px" title="IDC SIA Observa: ${esc(verifSia.siaIdc || '-')}">🏛️ SIA: Existe${verifSia.siaIdc ? ` (IDC ${esc(verifSia.siaIdc)})` : ''}</span>`
        : `<span class="badge badge-error" style="font-size:0.86rem;padding:6px 12px">🏛️ SIA: ${verifSia.errorMensaje ? 'Error consulta' : 'No existe en SIA'}</span>`)
    : `<span class="badge badge-pending" style="font-size:0.86rem;padding:6px 12px">🏛️ SIA: Sin verificar</span>`;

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
            Solicitud #${s.id} — Contrato ${esc(s.contrato)} · ${esc(cuentasVisible)}
          </h3>
          <div style="color:var(--text-2);font-size:0.95rem">
            <strong>Contratista:</strong> ${esc(contratistaVisible)} ·
            <strong>Origen:</strong> ${s.origenDocumental === 'MANUAL' ? '📎 Incorporación manual PDF' : '🌐 SECOP II'} ·
            <strong>PDFs locales:</strong> ${totalPdfsLocales} ·
            <strong>Etapa:</strong> ${esc(faseActualObj?.nombre || s.faseActual || '-')} (<strong>${Math.max(0, Math.min(100, Number(s.progreso) || 0))}%</strong>)
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${siaBadgeHtml}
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
          <button class="btn btn-outline" id="btnVerificarSia" onclick="verificarExistenciaEnSia(${s.id})" title="Consultar en solo lectura si el contrato existe en SIA Observa y cotejar Información Básica">
            🏛️ Verificar en SIA
          </button>
          <button class="btn btn-approve" id="btnAutorizarSia" onclick="abrirModalAutorizarSia(${s.id})" ${canAuthorizeSia ? '' : `disabled title="${esc(authDisabledReason)}"`}>
            🛡️ Autorizar carga SIA
          </button>
          <button class="btn btn-outline" id="btnReanudarProceso" onclick="${exp?.autorizadoParaSia ? `abrirModalConfirmarCargaSia(${s.id})` : `reanudarProcesoExpediente(${s.id}, 'auto')`}">
            ▶️ ${exp?.autorizadoParaSia ? 'Ejecutar / Reanudar carga SIA' : 'Reanudar / Recuperar'}
          </button>
        ` : '<span class="badge badge-pending">Modo solo lectura (Visor)</span>'}
        <button class="btn btn-outline" style="margin-left:auto" onclick="cargarExpedienteView(${s.id})">🔄 Actualizar</button>
      </div>
    </div>

    ${renderTarjetaResumenTramite(resumenTramite)}
    ${renderTarjetaVerificacionSia(verifSia)}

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
      <button class="exp-tab ${currentExpedienteTab === 'certificados' ? 'active' : ''}" onclick="switchExpedienteTab('certificados')">
        📝 Certificados (Word/Excel) (${(currentExpedienteDocsGenData?.documentos || []).length})
      </button>
      <button class="exp-tab ${currentExpedienteTab === 'respuestas' ? 'active' : ''}" onclick="switchExpedienteTab('respuestas')">
        ✉️ Respuestas (${(currentExpedienteRespuestasData?.borradores || []).length})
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
  if (currentExpedienteTab === 'certificados') return renderTabCertificadosV2(data);
  if (currentExpedienteTab === 'respuestas') return renderTabRespuestas(data);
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
    const versionActual = Number(data.expediente?.versionConcurrencia || 0);
    const decisionPendientePorSlot = new Map();
    const decisionesOrdenadas = [...(data.decisionesHumanas || [])]
      .filter(d => d && d.tipoDecision === 'RESOLUCION_CONFLICTO_VERSION' && d.objetivoSlotOConflicto && Number(d.versionAfectada || 0) >= versionActual)
      .sort((a, b) => String(b.fechaDecision || '').localeCompare(String(a.fechaDecision || '')));
    for (const d of decisionesOrdenadas) {
      if (!decisionPendientePorSlot.has(d.objetivoSlotOConflicto)) {
        decisionPendientePorSlot.set(d.objetivoSlotOConflicto, d);
      }
    }

    html += `<h4 style="margin-bottom:10px;color:var(--cauca-orange-dark);font-size:1.05rem">⚔️ Conflictos de Versión Abiertos (${conflictos.length})</h4>`;
    for (const conf of conflictos) {
      const decPend = decisionPendientePorSlot.get(conf.slotKey) || null;
      const hashPend = decPend?.resolucion?.hashSeleccionado || null;
      const cardsHtml = (conf.candidatos || []).map((cand, idx) => {
        const evHtml = (cand.evidencias || []).slice(0, 4).map(ev =>
          `<span class="evidence-chip">Pág. ${esc(ev.pagina ?? ev.pageNumber ?? '?')} · ${esc(ev.regla || ev.rule || ev.tipo || 'regla')}</span>`
        ).join('') || '<span class="evidence-chip">Sin extracto adicional</span>';
        const esSeleccionadaPendiente = Boolean(hashPend && cand.hashFisico === hashPend);

        return `
          <div class="version-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong style="color:var(--text-0);font-size:0.96rem">Versión ${idx + 1}: ${esc(cand.nombreArchivo)}</strong>
              <span class="badge ${esSeleccionadaPendiente ? 'badge-done' : 'badge-active'}" style="font-size:0.74rem;padding:3px 8px">${esSeleccionadaPendiente ? '✅ Seleccionada' : esc(cand.identidadContractual || 'VERIFIED')}</span>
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
              <button type="button" class="btn btn-outline"
                data-solicitud-id="${s.id}"
                data-hash="${esc(cand.hashFisico)}"
                data-nombre="${esc(cand.nombreArchivo)}"
                onclick="verPdfSeguroDesdeBtn(this)">👁️ Ver PDF</button>
              ${canOperate() ? `
                <button type="button" class="btn btn-approve"
                  data-solicitud-id="${s.id}"
                  data-slot-key="${esc(conf.slotKey)}"
                  data-hash="${esc(cand.hashFisico)}"
                  data-nombre="${esc(cand.nombreArchivo)}"
                  ${decPend ? 'disabled' : 'onclick="abrirModalResolverConflictoDesdeBtn(this)"'}>
                  ${decPend ? '⏳ Aplicando decisión…' : '✅ Seleccionar versión válida'}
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
            <span class="badge ${decPend ? 'badge-active' : 'badge-pending'}">${decPend ? '⏳ Decisión registrada — Reanalizando…' : 'Requiere revisión humana'}</span>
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
              const docVista = sl.activo || (Array.isArray(sl.candidatos) && sl.candidatos.length > 0 ? sl.candidatos[0] : null);
              const paginasTexto = docVista
                ? ((docVista.paginasDetectadas || []).length > 0
                    ? docVista.paginasDetectadas.join(', ')
                    : (docVista.paginaInicio && docVista.paginaFin
                        ? (docVista.paginaInicio === docVista.paginaFin ? String(docVista.paginaInicio) : `${docVista.paginaInicio}-${docVista.paginaFin}`)
                        : (docVista.paginasArchivo ? String(docVista.paginasArchivo) : '-')))
                : '-';
              const nombreSlotVisible = docVista ? limpiarNombreArchivoVisible(docVista.nombreArchivo) : '';
              const activoHtml = docVista
                ? `<strong>${esc(nombreSlotVisible)}</strong>
                   <div style="font-size:0.8rem;color:var(--text-3)">Hash ${esc(docVista.hashFisico.slice(0, 12))}… · Pág. ${esc(paginasTexto)}${!sl.activo ? ' · (Detectado pendiente de verificación)' : ''}</div>
                   ${sl.resolucionHumana ? `<div style="font-size:0.8rem;color:var(--success);font-weight:700">⚖️ Resuelto por ${esc(sl.resolucionHumana.responsable)}: "${esc(sl.resolucionHumana.motivo)}"</div>` : ''}`
                : `<span style="color:var(--text-3);font-style:italic">${esc(sl.motivoBloqueo || 'Sin documento asignado')}</span>`;
              const actionHtml = docVista
                ? `<button type="button" class="btn btn-outline" data-solicitud-id="${s.id}" data-hash="${esc(docVista.hashFisico)}" data-nombre="${esc(nombreSlotVisible)}" onclick="verPdfSeguroDesdeBtn(this)">👁️ Ver PDF</button>`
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

  const conflictosCruzados = data.verificacionSia?.auditoriaCruzadaSiaSecop?.conflictosDetectados || [];
  if (conflictosCruzados.length > 0) {
    html += `
      <div class="section">
        <div class="section-header">
          <div class="section-title" style="font-size:1.05rem;color:var(--danger)">🔄 Diferencias en Auditoría Cruzada SIA Observa ↔ SECOP II (${conflictosCruzados.length})</div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Categoría</th><th>Archivo SIA</th><th>Equivalente SECOP II</th><th>Estado</th><th>Detalle</th></tr></thead>
            <tbody>
              ${conflictosCruzados.map(c => `
                <tr>
                  <td><strong>${esc(c.categoriaNombreSIA || c.categoria)}</strong></td>
                  <td>${esc(c.documentoOrigenSia || '—')}</td>
                  <td>${esc(c.documentoEquivalenteSecop ? limpiarNombreArchivoVisible(c.documentoEquivalenteSecop) : '—')}</td>
                  <td>${formatBadgeAuditoriaCruzada(c.estado)}</td>
                  <td style="font-size:0.85rem">${esc(c.justificacion || '')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  return html;
}

function limpiarNombreArchivoVisible(nombre) {
  const original = String(nombre || '').trim();
  if (!original) return '';
  const limpio = original
    .replace(/^[0-9A-Za-z-]+_S5_(?:SIN_CLASIFICAR|CLAUSULADO|CDP|CONSTANCIA_ESTUDIOS|EXPERIENCIA_LABORAL|CERTIFICADO_INEXISTENCIA|ESTUDIOS_PREVIOS|IDONEIDAD|OTROSI_MODIFICACION|REGISTRO_PRESUPUESTAL|CERTIFICADO_ARL|DESIGNACION_SUPERVISION|COMPROBANTE_EGRESO|ORIGINAL)_/i, '')
    .replace(/^[0-9A-Za-z-]+_(?:Doc\d+|PAGO\d+)_/i, '')
    .trim();
  return limpio || original;
}

function formatearTipoDocumentalVisible(tipo, nombreArchivo) {
  if (tipo && tipo !== 'DESCONOCIDO') return tipo;
  const norm = String(nombreArchivo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

  const soportes = [
    { re: /\bRUT\b/, label: 'SOPORTE: RUT' },
    { re: /ANTECEDENTES\s+JUDICIALES/, label: 'SOPORTE: ANTECEDENTES JUDICIALES' },
    { re: /ANTECEDENTES\s+DISCIPLINARIOS/, label: 'SOPORTE: ANTECEDENTES DISCIPLINARIOS' },
    { re: /ANTECEDENTES\s+FISCALES/, label: 'SOPORTE: ANTECEDENTES FISCALES' },
    { re: /\bREDAM\b/, label: 'SOPORTE: CERTIFICADO REDAM' },
    { re: /MEDIDAS\s+CORRECTIVAS/, label: 'SOPORTE: MEDIDAS CORRECTIVAS' },
    { re: /SEGURIDAD\s+SOCIAL/, label: 'SOPORTE: SEGURIDAD SOCIAL' },
    { re: /MATRICULA\s+PROFESIONAL|TARJETA\s+PROFESIONAL|\bRETHUS\b/, label: 'SOPORTE: MATRÍCULA / TARJETA PROF.' },
    { re: /USUARIO\s+REGISTRADO\s+SECOP|CONSTANCIA.*SECOP/, label: 'SOPORTE: CONSTANCIA SECOP' },
    { re: /VIABILIDAD|PROYECTO/, label: 'SOPORTE: VIABILIDAD / PROYECTO' },
    { re: /\bDECRETO\b/, label: 'SOPORTE: DECRETO' },
    { re: /LEY\s*1918|INFANCIA\s+Y\s+ADOLESCENCIA/, label: 'SOPORTE: CONSULTA LEY 1918' },
    { re: /HOJA\s+DE\s+VIDA/, label: 'SOPORTE: HOJA DE VIDA' }
  ];
  const hit = soportes.find(s => s.re.test(norm));
  return hit ? hit.label : (tipo || 'DESCONOCIDO');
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
              <td><strong title="${esc(f.nombreArchivo)}">${esc(limpiarNombreArchivoVisible(f.nombreArchivo))}</strong></td>
              <td>${formatBytes(f.tamanoBytes)}</td>
              <td><code>${esc(f.hashFisico.slice(0, 16))}…</code></td>
              <td>
                <button type="button" class="btn btn-outline"
                  data-solicitud-id="${s.id}"
                  data-hash="${esc(f.hashFisico)}"
                  data-nombre="${esc(f.nombreArchivo)}"
                  onclick="verPdfSeguroDesdeBtn(this)">👁️ Ver PDF</button>
              </td>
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
                    <strong title="${esc(f.nombreArchivo)}">${esc(limpiarNombreArchivoVisible(f.nombreArchivo))}</strong>
                    ${f.esDocumentoCompuesto ? '<span class="badge badge-active" style="font-size:0.7rem;padding:2px 6px;margin-left:4px">Compuesto</span>' : ''}
                    ${f.esDuplicadoFisico ? '<span class="badge badge-pending" style="font-size:0.7rem;padding:2px 6px;margin-left:4px">Duplicado SHA</span>' : ''}
                    ${f.ocrMetadata?.aplicado ? `<span class="badge ${f.ocrMetadata.requiereRevisionHumana ? 'badge-pending' : 'badge-active'}" style="font-size:0.7rem;padding:2px 6px;margin-left:4px">OCR Local (${esc(f.ocrMetadata.calidadOcr)} · ${esc(f.ocrMetadata.confianzaPromedio)}%)</span>` : ''}
                    <div style="font-size:0.76rem;color:var(--text-3)"><code>${esc(f.hashFisico.slice(0, 14))}…</code></div>
                  </td>
                  <td><strong>${esc(formatearTipoDocumentalVisible(f.tipoPrimario, f.nombreArchivo))}</strong></td>
                  <td>${f.paginas} pág. · ${formatBytes(f.tamanoBytes)}</td>
                  <td>${drvInfo}</td>
                  <td>${extBadge}</td>
                  <td>
                    <button type="button" class="btn btn-outline"
                      data-solicitud-id="${s.id}"
                      data-hash="${esc(f.hashFisico)}"
                      data-nombre="${esc(f.nombreArchivo)}"
                      onclick="verPdfSeguroDesdeBtn(this)">👁️ Ver PDF</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${renderSeccionAuditoriaCruzada(data.verificacionSia?.auditoriaCruzadaSiaSecop)}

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
                  <td><strong>${esc(formatearTipoDocumentalVisible(seg.tipoDocumental, seg.nombreArchivo))}</strong>${seg.numeroSoporte ? `<div style="font-size:0.78rem;color:var(--text-3)">Soporte: ${esc(seg.numeroSoporte)}</div>` : ''}</td>
                  <td>
                    <span title="${esc(seg.nombreArchivo)}">${esc(limpiarNombreArchivoVisible(seg.nombreArchivo))}</span>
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

function verPdfSeguroDesdeBtn(btn) {
  if (!btn || !btn.dataset) return;
  verPdfSeguro(Number(btn.dataset.solicitudId), btn.dataset.hash || '', btn.dataset.nombre || 'documento.pdf');
}

function abrirModalResolverConflictoDesdeBtn(btn) {
  if (!btn || !btn.dataset) return;
  abrirModalResolverConflicto(
    Number(btn.dataset.solicitudId),
    btn.dataset.slotKey || '',
    btn.dataset.hash || '',
    btn.dataset.nombre || ''
  );
}

function confirmarResolucionConflictoDesdeBtn(btn) {
  if (!btn || !btn.dataset) return;
  confirmarResolucionConflicto(
    Number(btn.dataset.solicitudId),
    btn.dataset.slotKey || '',
    btn.dataset.hash || ''
  );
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
      <button type="button" class="btn btn-approve" id="btnConfirmarResolucion"
        data-solicitud-id="${solicitudId}"
        data-slot-key="${esc(slotKey)}"
        data-hash="${esc(hashSeleccionado)}"
        onclick="confirmarResolucionConflictoDesdeBtn(this)">
        ✅ Registrar Decisión y Reanalizar
      </button>
    </div>
  `;
  backdrop.classList.add('open');
  programarPreviewNuevaSolicitud();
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
  programarPreviewNuevaSolicitud();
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

async function verificarExistenciaEnSia(solicitudId) {
  const btn = document.getElementById('btnVerificarSia');
  if (btn) btn.disabled = true;
  try {
    actualizarBarraProgresoEtapaEnDom(solicitudId, 'consulta_sia', 20, 'Consultando SIA Observa...');
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/sia/verificar-existencia`, {});
    showToast(res.mensaje || 'Consulta SIA Observa iniciada', 'info');
  } catch (err) {
    showToast(err.message || 'No fue posible consultar SIA Observa', 'error');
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
  programarPreviewNuevaSolicitud();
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
  programarPreviewNuevaSolicitud();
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
// RC3 — PESTAÑA: Certificados (Word y Excel sobre V2)
// ==========================================
function renderTabCertificadosV2(data) {
  const s = data.solicitud;
  const docsData = currentExpedienteDocsGenData || { prevalidacion: null, documentos: [] };
  const pre = docsData.prevalidacion;
  const docs = docsData.documentos || [];
  const canOp = canOperate();

  let preHtml = '';
  if (!data.analizado || !pre) {
    preHtml = `<div class="exp-alert-box"><strong>📄 Análisis requerido</strong><div style="margin-top:4px;font-size:0.9rem">Ejecute primero el análisis documental V2 para extraer los datos contractuales verificados.</div></div>`;
  } else if (!pre.aptoParaGenerar) {
    const faltList = (pre.faltantes || []).map(f => `<li><strong>${esc(f.campo)}:</strong> ${esc(f.descripcion)}</li>`).join('');
    const contList = (pre.contradicciones || []).map(c => `<li><strong>${esc(c.campo)}:</strong> ${esc(c.descripcion)}</li>`).join('');
    preHtml = `
      <div class="exp-alert-box">
        <strong>⛔ Generación documental bloqueada por datos obligatorios incompletos (Fail-Closed)</strong>
        <div style="margin-top:4px;font-size:0.9rem">RobotSIA no inventa campos contractuales, financieros ni jurídicos. Corrija los siguientes puntos antes de generar el borrador:</div>
        <ul style="margin:6px 0 0 1.25rem;font-size:0.9rem">${faltList}${contList}</ul>
      </div>
    `;
  } else {
    const d = pre.datos;
    preHtml = `
      <div class="exp-alert-box ok">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <div>
            <strong>✅ Datos consolidados V2 listos para generación (${d.tipoPersona === 'JURIDICA' ? 'Persona Jurídica' : 'Persona Natural'})</strong>
            <div style="margin-top:4px;font-size:0.9rem">
              <strong>Contrato:</strong> ${esc(d.codigoContrato)} · <strong>Contratista:</strong> ${esc(d.contratista)} (${esc(d.identificacionTipo)} ${esc(d.identificacionNumero)}) · <strong>Cuenta:</strong> #${esc(d.numeroPago)}
              ${d.periodoTexto ? ` · <strong>Periodo:</strong> ${esc(d.periodoTexto)}` : ''}
            </div>
          </div>
          ${canOp ? `<button class="btn btn-primary" onclick="generarBorradorDocumentos(${s.id})">📝 ${docs.length > 0 ? 'Generar Nueva Versión (Word + Excel)' : 'Generar Borrador (Word + Excel)'}</button>` : ''}
        </div>
        ${(pre.advertencias || []).length > 0 ? `<div style="margin-top:8px;font-size:0.84rem;color:var(--warning)">⚠️ ${(pre.advertencias || []).map(esc).join(' · ')}</div>` : ''}
      </div>
    `;
  }

  const rowsHtml = docs.length === 0
    ? '<tr><td colspan="7" class="empty-state">Aún no se han generado borradores de certificados Word ni registros Excel para esta solicitud.</td></tr>'
    : docs.map(doc => `
      <tr>
        <td><strong>v${doc.versionDocumento}</strong></td>
        <td><span class="badge ${doc.tipoDocumento === 'CERTIFICADO_WORD' ? 'badge-active' : 'badge-pending'}" style="font-size:0.75rem">${doc.tipoDocumento === 'CERTIFICADO_WORD' ? '📝 Word (.docx)' : '📊 Excel (.xlsx)'}</span></td>
        <td>
          <strong>${esc(doc.nombreArchivo)}</strong>
          <div style="font-size:0.78rem;color:var(--text-3)">Plantilla: ${esc(doc.plantillaUsada)} · SHA-256: <code>${esc((doc.hashSha256 || '').slice(0, 14))}…</code></div>
        </td>
        <td>
          <span class="badge ${doc.estado === 'APROBADO' ? 'badge-done' : 'badge-pending'}" style="font-size:0.76rem">${esc(doc.estado)}</span>
          ${doc.aprobadoPor ? `<div style="font-size:0.78rem;color:var(--success);margin-top:3px">Por ${esc(doc.aprobadoPor)} (${esc(formatBogotaDateTime(doc.fechaAprobacion))})</div>` : ''}
        </td>
        <td style="font-size:0.86rem;color:var(--text-2)">${esc(doc.generadoPor)}<div style="font-size:0.78rem;color:var(--text-3)">${esc(formatBogotaDateTime(doc.creadoEn))}</div></td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-outline" onclick="descargarDocumentoGenerado(${s.id}, ${doc.id}, '${esc(doc.nombreArchivo)}')">⬇️ Descargar</button>
            ${canOp && doc.estado !== 'APROBADO' ? `<button class="btn btn-approve" onclick="abrirModalAprobarDocGenerado(${s.id}, ${doc.id}, 'v${doc.versionDocumento} - ${esc(doc.nombreArchivo)}')">✅ Aprobar</button>` : ''}
          </div>
        </td>
      </tr>
    `).join('');

  return `
    ${preHtml}
    <div class="section">
      <div class="section-header"><div class="section-title" style="font-size:1.05rem">📚 Historial de Versiones Generadas (Los documentos aprobados son inmutables)</div></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Versión</th><th>Tipo</th><th>Archivo y Trazabilidad</th><th>Estado</th><th>Generado por</th><th>Acciones</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

async function generarBorradorDocumentos(solicitudId) {
  try {
    showToast('Generando borrador Word y registro Excel desde datos consolidados V2...', 'info');
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/documentos-generados/borrador`, { incluirExcel: true });
    if (res && res.exito) {
      showToast(`Borrador v${res.data.versionDocumento} (Word + Excel) generado correctamente`, 'success');
      await cargarExpedienteView(solicitudId, { silent: true });
    }
  } catch (err) {
    showToast(err.message || 'No se pudo generar el borrador documental', 'error');
  }
}

async function descargarDocumentoGenerado(solicitudId, docId, nombreArchivo) {
  try {
    const res = await fetch(`/api/solicitudes/${solicitudId}/documentos-generados/${docId}/descargar`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombreArchivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    showToast(`Error descargando archivo: ${err.message}`, 'error');
  }
}

function abrirModalAprobarDocGenerado(solicitudId, docId, label) {
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';
  modal.innerHTML = `
    <h3>✅ Aprobar Documento Generado (Inmutable)</h3>
    <p style="font-size:0.92rem;color:var(--text-2);margin-bottom:1rem">
      Está aprobando <strong>${esc(label)}</strong>. Una vez aprobado, esta versión no podrá modificarse ni sobrescribirse (cualquier cambio requerirá generar una nueva versión).
    </p>
    <div class="form-group">
      <label for="justifAprobarDoc">Justificación de aprobación (mín. 8 caracteres) *</label>
      <textarea id="justifAprobarDoc" class="form-control" placeholder="Ej. Se verificaron datos contractuales, identificación y número de cuenta contra el expediente V2." required></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-approve" onclick="confirmarAprobarDocGenerado(${solicitudId}, ${docId})">✅ Confirmar Aprobación</button>
    </div>
  `;
  backdrop.classList.add('open');
  programarPreviewNuevaSolicitud();
}

async function confirmarAprobarDocGenerado(solicitudId, docId) {
  const justificacion = (document.getElementById('justifAprobarDoc')?.value || '').trim();
  if (justificacion.length < 8) {
    showToast('Ingrese una justificación de al menos 8 caracteres', 'warning');
    return;
  }
  try {
    await apiPostJson(`/api/solicitudes/${solicitudId}/documentos-generados/${docId}/aprobar`, { justificacion });
    closeModal();
    showToast('Documento aprobado de forma inmutable y registrado en control Excel', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ==========================================
// RC3 — PESTAÑA: Borradores de Respuesta y Envío Controlado
// ==========================================
function renderTabRespuestas(data) {
  const s = data.solicitud;
  const rData = currentExpedienteRespuestasData || { borradores: [], adjuntosAprobadosDisponibles: [] };
  const borradores = rData.borradores || [];
  const aprobados = rData.adjuntosAprobadosDisponibles || [];
  const canOp = canOperate();
  const smtpOn = Boolean(runtimeConfig?.integraciones?.emailSmtp && !runtimeConfig?.integraciones?.bloqueoMaestro);

  const cardsHtml = borradores.length === 0
    ? '<div class="empty-state">No hay borradores de respuesta creados todavía. Genere un borrador cuando desee preparar la notificación institucional al solicitante.</div>'
    : borradores.map(b => `
      <div class="exp-header" style="margin-bottom:1rem">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          <div>
            <strong>Borrador #${b.id}</strong> · Para: <code>${esc(b.destinatario)}</code>
            <span class="badge ${b.estado === 'ENVIADO' ? 'badge-done' : b.estado === 'APROBADO' ? 'badge-active' : 'badge-pending'}" style="margin-left:6px;font-size:0.75rem">${esc(b.estado)}</span>
          </div>
          <div style="font-size:0.82rem;color:var(--text-3)">Creado por ${esc(b.creadoPor)} (${esc(formatBogotaDateTime(b.creadoEn))})</div>
        </div>
        <div class="form-group" style="margin-bottom:8px">
          <label>Asunto</label>
          <input type="text" id="respAsunto_${b.id}" class="form-control" value="${esc(b.asunto)}" ${b.estado !== 'BORRADOR' ? 'disabled' : ''}>
        </div>
        <div class="form-group" style="margin-bottom:8px">
          <label>Cuerpo del mensaje</label>
          <textarea id="respCuerpo_${b.id}" class="form-control" style="min-height:110px" ${b.estado !== 'BORRADOR' ? 'disabled' : ''}>${esc(b.cuerpo)}</textarea>
        </div>
        <div style="font-size:0.86rem;color:var(--text-2);margin-bottom:10px">
          <strong>Adjuntos aprobados vinculados:</strong>
          ${(b.adjuntos || []).length > 0 ? b.adjuntos.map(a => `<span class="evidence-chip">📎 ${esc(a.nombre)} (v${a.versionDocumento})</span>`).join(' ') : '<em>Ninguno</em>'}
        </div>
        ${b.aprobadoPor ? `<div style="font-size:0.84rem;color:var(--success);margin-bottom:6px">✅ Aprobado por <strong>${esc(b.aprobadoPor)}</strong> (${esc(formatBogotaDateTime(b.fechaAprobacion))})</div>` : ''}
        ${b.fechaEnvio ? `<div style="font-size:0.84rem;color:var(--gov-blue);margin-bottom:6px">📬 Enviado por <strong>${esc(b.enviadoPor)}</strong> (${esc(formatBogotaDateTime(b.fechaEnvio))}) · ID: <code>${esc(b.messageId || '-')}</code></div>` : ''}
        ${b.errorEnvio ? `<div style="font-size:0.84rem;color:var(--danger);margin-bottom:6px">⚠️ Último resultado de envío: ${esc(b.errorEnvio)}</div>` : ''}
        ${canOp ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${b.estado === 'BORRADOR' ? `
              <button class="btn btn-outline" onclick="guardarEdicionBorradorRespuesta(${s.id}, ${b.id})">💾 Guardar cambios</button>
              <button class="btn btn-approve" onclick="aprobarBorradorRespuesta(${s.id}, ${b.id})">✅ Aprobar Respuesta</button>
            ` : ''}
            ${b.estado === 'APROBADO' ? `
              <button class="btn btn-primary" onclick="enviarBorradorRespuesta(${s.id}, ${b.id})">📨 Enviar Respuesta Aprobada</button>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `).join('');

  return `
    <div class="exp-alert-box ${smtpOn ? 'ok' : 'disabled'}" style="margin-bottom:1rem">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
        <div>
          <strong>${smtpOn ? '🟢 Envío de correo institucional habilitado (con lista blanca)' : '🔒 Envío SMTP deshabilitado por seguridad'}</strong>
          <div style="font-size:0.88rem;margin-top:3px">
            Documentos aprobados disponibles para adjuntar: <strong>${aprobados.length}</strong>.
            ${!smtpOn ? ' Puede redactar y aprobar borradores ahora; el envío real permanecerá bloqueado hasta que el ingeniero habilite SMTP.' : ''}
          </div>
        </div>
        ${canOp ? `<button class="btn btn-primary" onclick="crearBorradorRespuesta(${s.id})">✉️ Generar Borrador de Respuesta</button>` : ''}
      </div>
    </div>
    ${cardsHtml}
  `;
}

async function crearBorradorRespuesta(solicitudId) {
  const s = currentExpedienteData?.solicitud;
  let destinatario = s?.correo || '';
  if (!destinatario || !destinatario.includes('@')) {
    destinatario = window.prompt('Ingrese el correo electrónico del destinatario:', 'piloto@cauca.gov.co') || '';
    if (!destinatario.trim()) return;
  }
  try {
    await apiPostJson(`/api/solicitudes/${solicitudId}/respuestas/borrador`, { destinatario: destinatario.trim() });
    showToast('Borrador de respuesta creado correctamente', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function guardarEdicionBorradorRespuesta(solicitudId, draftId) {
  const asunto = document.getElementById(`respAsunto_${draftId}`)?.value || '';
  const cuerpo = document.getElementById(`respCuerpo_${draftId}`)?.value || '';
  try {
    await apiPutJson(`/api/solicitudes/${solicitudId}/respuestas/${draftId}`, { asunto, cuerpo });
    showToast('Borrador actualizado', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function aprobarBorradorRespuesta(solicitudId, draftId) {
  try {
    await apiPostJson(`/api/solicitudes/${solicitudId}/respuestas/${draftId}/aprobar`, {});
    showToast('Respuesta aprobada humanamente. Lista para envío autorizado.', 'success');
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function enviarBorradorRespuesta(solicitudId, draftId) {
  try {
    const res = await apiPostJson(`/api/solicitudes/${solicitudId}/respuestas/${draftId}/enviar`, {});
    if (res && res.exito) {
      showToast('Respuesta institucional enviada correctamente', 'success');
    }
    await cargarExpedienteView(solicitudId, { silent: true });
  } catch (err) {
    showToast(err.message || 'Envío bloqueado por configuración de seguridad', 'warning');
    await cargarExpedienteView(solicitudId, { silent: true });
  }
}

// ==========================================
// RC3 — MODAL CONFIRMACIÓN DE OPERADOR PARA CARGA SIA
// ==========================================
function abrirModalConfirmarCargaSia(solicitudId) {
  const ints = runtimeConfig?.integraciones || {};
  const modoTexto = ints.bloqueoMaestro
    ? '🔒 BLOQUEO MAESTRO ACTIVO (el worker detendrá la carga sin conectar a SIA Observa)'
    : ints.siaDryRun
      ? '🛡️ MODO DRY_RUN ACTIVO (solo lectura/navegación, cero archivos cargados)'
      : ints.siaCargaReal
        ? '⚠️ CARGA REAL HABILITADA EN SIA OBSERVA'
        : '🔒 CARGA SIA DESHABILITADA (detención segura)';

  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';
  modal.innerHTML = `
    <h3>▶️ Confirmar Ejecución de Etapa Carga SIA</h3>
    <div style="background:var(--bg-3);border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:1rem;font-size:0.92rem">
      <div><strong>Solicitud:</strong> #${solicitudId}</div>
      <div style="margin-top:4px"><strong>Estado efectivo de SIA Observa:</strong> ${esc(modoTexto)}</div>
      <div style="margin-top:4px"><strong>Operador confirmante:</strong> ${esc(currentUser?.email || '')}</div>
    </div>
    <p style="font-size:0.9rem;color:var(--text-2);margin-bottom:1rem">
      ¿Confirma ejecutar la etapa de carga SIA con el expediente autorizado?
    </p>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" onclick="closeModal(); reanudarProcesoExpediente(${solicitudId}, 'cargar_sia')">▶️ Confirmar y Ejecutar</button>
    </div>
  `;
  backdrop.classList.add('open');
  programarPreviewNuevaSolicitud();
}

// ==========================================
// RC3 — VISTA TÉCNICA: Diagnóstico (Solo Admin e Ingeniero)
// ==========================================
async function renderDiagnostico() {
  const contentArea = document.getElementById('contentArea');
  if (!canViewDiagnostics()) {
    contentArea.innerHTML = '<div class="exp-alert-box"><strong>⛔ Acceso restringido</strong><div style="margin-top:4px">Esta sección técnica está reservada para los roles Administrador Técnico e Ingeniero de Soporte.</div></div>';
    return;
  }
  try {
    const res = await apiGet('/api/diagnostico');
    const d = res?.data || {};
    const ints = d.integraciones || {};
    const warns = ints.configWarnings || [];
    contentArea.innerHTML = `
      <div class="section">
        <div class="section-header">
          <div class="section-title">🩺 Diagnóstico Técnico del Sistema (Sin exposición de secretos)</div>
          <button class="btn btn-outline" onclick="renderDiagnostico()">🔄 Actualizar</button>
        </div>
        <div class="stats-grid" style="grid-template-columns:repeat(4,1fr)">
          <div class="stat-card"><div class="stat-label">Entorno</div><div class="stat-value blue" style="font-size:1.5rem">${esc((d.entorno || '-').toUpperCase())}</div></div>
          <div class="stat-card"><div class="stat-label">Node.js</div><div class="stat-value purple" style="font-size:1.5rem">${esc(d.nodeVersion || '-')}</div></div>
          <div class="stat-card"><div class="stat-label">Uptime</div><div class="stat-value green" style="font-size:1.5rem">${Math.floor((d.uptimeSeconds || 0) / 60)} min</div></div>
          <div class="stat-card"><div class="stat-label">OCR Local</div><div class="stat-value blue" style="font-size:1.4rem">${d.ocr?.habilitado ? 'ACTIVO' : 'OFF'}</div></div>
        </div>
        <div class="table-wrap" style="margin-bottom:1.25rem">
          <table>
            <thead><tr><th>Componente / Integración</th><th>Estado Efectivo</th><th>Detalle de Configuración</th></tr></thead>
            <tbody>
              <tr><td><strong>Bloqueo Maestro (Kill-Switch)</strong></td><td>${ints.bloqueoMaestro ? '🔒 ACTIVO' : '🔓 INACTIVO'}</td><td>Prevalece sobre cualquier permiso individual</td></tr>
              <tr><td><strong>SECOP II</strong></td><td>${ints.secop ? '🟢 Habilitado' : '⚪ Deshabilitado'}</td><td>Operación estrictamente de lectura y descarga</td></tr>
              <tr><td><strong>SIA Observa</strong></td><td>${ints.siaNavegacion ? '🟢 Navegación ON' : '⚪ OFF'} · Carga real: ${ints.siaCargaReal ? '⚠️ ON' : '🔒 OFF'} · DRY_RUN: ${ints.siaDryRun ? '🛡️ ON' : 'OFF'}</td><td>Con prevención de duplicados y protección de escrituras ambiguas</td></tr>
              <tr><td><strong>Correo Institucional (IMAP / SMTP)</strong></td><td>IMAP: ${ints.emailImap ? '🟢 ON' : '⚪ OFF'} · SMTP: ${ints.emailSmtp ? '🟢 ON' : '⚪ OFF'}</td><td>Modos: IMAP=${esc(d.correo?.imapAuthMode)} / SMTP=${esc(d.correo?.smtpAuthMode)} · Solo lectura=${d.correo?.imapReadOnly ? 'Sí' : 'No'} · Destinatarios permitidos=${ints.destinatariosPermitidosCount ?? 0}</td></tr>
              <tr><td><strong>Proxy Inverso HTTPS</strong></td><td>TRUST_PROXY=${d.seguridad?.trustProxy ? 'Activo' : 'Inactivo'}</td><td>CORS=${esc(d.seguridad?.corsOrigin || 'local')}</td></tr>
            </tbody>
          </table>
        </div>
        ${warns.length > 0 ? `<div class="exp-alert-box"><strong>⚠️ Advertencias de configuración</strong><ul style="margin:6px 0 0 1.25rem">${warns.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      </div>
    `;
  } catch (err) {
    contentArea.innerHTML = `<div class="exp-alert-box"><strong>Error cargando diagnóstico:</strong> ${esc(err.message)}</div>`;
  }
}

// ==========================================
// RC3 — VISTA ADMIN: Gestión de Usuarios y Roles
// ==========================================
async function renderUsuarios() {
  const contentArea = document.getElementById('contentArea');
  if (!canManageUsers()) {
    contentArea.innerHTML = '<div class="exp-alert-box"><strong>⛔ Acceso restringido</strong><div style="margin-top:4px">La gestión de usuarios está reservada exclusivamente para el rol Administrador Técnico.</div></div>';
    return;
  }
  try {
    const res = await apiGet('/api/usuarios');
    const lista = res?.data || [];
    contentArea.innerHTML = `
      <div class="section">
        <div class="section-header">
          <div class="section-title">👥 Usuarios y Roles Institucionales (${lista.length})</div>
          <button class="btn btn-primary" onclick="abrirModalCrearUsuario()">➕ Nuevo Usuario</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Nombre</th><th>Correo</th><th>Rol</th><th>Estado</th><th>Acciones</th></tr></thead>
            <tbody>
              ${lista.map(u => `
                <tr>
                  <td>#${u.id}</td>
                  <td><strong>${esc(u.nombre)}</strong></td>
                  <td><code>${esc(u.email)}</code></td>
                  <td><span class="badge badge-active" style="font-size:0.78rem">${esc(getRoleDisplayLabel(u.rol))}</span></td>
                  <td><span class="badge ${u.activo ? 'badge-done' : 'badge-error'}" style="font-size:0.78rem">${u.activo ? 'Activo' : 'Inactivo'}</span></td>
                  <td>
                    <button class="btn btn-outline" onclick="toggleEstadoUsuario(${u.id}, ${u.activo ? 0 : 1})">
                      ${u.activo ? '🚫 Desactivar' : '✅ Activar'}
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    contentArea.innerHTML = `<div class="exp-alert-box"><strong>Error cargando usuarios:</strong> ${esc(err.message)}</div>`;
  }
}

function abrirModalCrearUsuario() {
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  modal.className = 'modal';
  modal.innerHTML = `
    <h3>➕ Crear Usuario Institucional</h3>
    <form onsubmit="event.preventDefault(); crearUsuarioInstitucional();">
      <div class="form-group"><label>Nombre completo *</label><input type="text" id="nuNombre" class="form-control" required></div>
      <div class="form-group"><label>Correo institucional *</label><input type="email" id="nuEmail" class="form-control" placeholder="funcionario@cauca.gov.co" required></div>
      <div class="form-group"><label>Contraseña inicial (mín. 10 caracteres) *</label><input type="password" id="nuPass" class="form-control" minlength="10" required></div>
      <div class="form-group">
        <label>Rol institucional *</label>
        <select id="nuRol" class="form-control">
          <option value="operador">Operador SIA (gestión de trámites, certificados y respuestas)</option>
          <option value="ingeniero">Ingeniero de Soporte (diagnóstico técnico, colas y soporte)</option>
          <option value="admin">Administrador Técnico (control total y gestión de usuarios)</option>
          <option value="visor">Consulta (solo lectura)</option>
        </select>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" onclick="closeModal()">Cancelar</button>
        <button type="submit" class="btn btn-primary">Crear Usuario</button>
      </div>
    </form>
  `;
  backdrop.classList.add('open');
  programarPreviewNuevaSolicitud();
}

async function crearUsuarioInstitucional() {
  const nombre = document.getElementById('nuNombre').value.trim();
  const email = document.getElementById('nuEmail').value.trim();
  const password = document.getElementById('nuPass').value;
  const rol = document.getElementById('nuRol').value;
  try {
    await apiPostJson('/api/usuarios', { nombre, email, password, rol });
    closeModal();
    showToast(`Usuario ${email} (${getRoleDisplayLabel(rol)}) creado correctamente`, 'success');
    renderUsuarios();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function toggleEstadoUsuario(userId, nuevoActivo) {
  try {
    await apiPatchJson(`/api/usuarios/${userId}`, { activo: Boolean(nuevoActivo) });
    showToast('Estado de usuario actualizado', 'success');
    renderUsuarios();
  } catch (err) {
    showToast(err.message, 'error');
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
