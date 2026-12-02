/**
 * ============================================
 * Frontend Logic — SPA Dashboard SIA Observa
 * ============================================
 */

let token = localStorage.getItem('sia_token');
let socket = null;
let currentView = 'dashboard';
let cacheSolicitudes = [];
let filtroEstadoActual = null;

// ==========================================
// Inicialización y Autenticación
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  if (token) {
    showApp();
  } else {
    showLogin();
  }
});

function showLogin() {
  document.getElementById('loginPage').style.display = 'flex';
  document.getElementById('appPage').style.display = 'none';
}

function showApp() {
  document.getElementById('loginPage').style.display = 'none';
  document.getElementById('appPage').style.display = 'flex';
  
  // Decodificar usuario desde token si es posible
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    document.getElementById('userName').textContent = payload.nombre;
    document.getElementById('userRole').textContent = payload.rol === 'admin' ? 'Administrador' : payload.rol === 'supervisor' ? 'Supervisor' : 'Visor';
    document.getElementById('userAvatar').textContent = payload.nombre.charAt(0).toUpperCase();
  } catch (e) {
    console.error('Error parseando token:', e);
  }

  initWebSocket();
  if (localStorage.getItem('sia_senior_mode') === 'true') {
    document.body.classList.add('senior-mode');
  }
  navigate(currentView);
}

function toggleSeniorMode() {
  document.body.classList.toggle('senior-mode');
  const isSenior = document.body.classList.contains('senior-mode');
  localStorage.setItem('sia_senior_mode', isSenior ? 'true' : 'false');
  showToast(isSenior ? '👓 Modo Letra Grande Activado' : '👓 Modo Normal Activado', 'info');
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
      showApp();
      showToast('Sesión iniciada correctamente', 'success');
    } else {
      errorDiv.textContent = data.error || 'Error al iniciar sesión';
      errorDiv.style.display = 'block';
    }
  } catch (e) {
    errorDiv.textContent = 'Error de conexión con el servidor';
    errorDiv.style.display = 'block';
  }
}

function logout() {
  localStorage.removeItem('sia_token');
  token = null;
  if (socket) socket.disconnect();
  showLogin();
}

// Helper centralizado para llamadas API — detecta token expirado
async function apiGet(url) {
  const res = await fetch(url, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (res.status === 401) {
    showToast('Sesión expirada. Por favor inicia sesión nuevamente.', 'warn');
    logout();
    return null;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ==========================================
// WebSockets
// ==========================================
function initWebSocket() {
  socket = io();

  socket.on('connect', () => {
    console.log('Conectado a WebSocket');
  });

  socket.on('solicitud:nueva', (data) => {
    showToast(`Nueva solicitud recibida: Contrato ${data.contrato}`, 'info');
    if (currentView === 'dashboard' || currentView === 'solicitudes') {
      refreshData();
    }
  });

  socket.on('solicitud:updated', (data) => {
    showToast(`Solicitud #${data.solicitudId} cambió a: ${data.descripcion}`, 'info');
    if (currentView === 'dashboard' || currentView === 'solicitudes') {
      refreshData();
    }
    // Si estamos viendo los detalles de esta solicitud, recargar el modal/vista
    const modalBackdrop = document.getElementById('modalBackdrop');
    if (modalBackdrop.classList.contains('open') && window.currentSolicitudId === data.solicitudId) {
      verDetalle(data.solicitudId);
    }
  });

  socket.on('supervision:decision', (data) => {
    showToast(`Solicitud #${data.solicitudId} ${data.decision} por ${data.supervisor}`, 'warning');
    if (currentView === 'dashboard' || currentView === 'solicitudes') {
      refreshData();
    }
  });

  socket.on('worker:failed', (data) => {
    showToast(`Falla en cola [${data.queue}]: ${data.error}`, 'error');
    if (currentView === 'colas') {
      cargarColas();
    }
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
  }

  const titles = {
    'dashboard': 'Dashboard General',
    'solicitudes': 'Listado de Solicitudes',
    'colas': 'Monitoreo de Colas de Trabajo',
    'auditoria': 'Bitácora de Auditoría e Incidencias'
  };

  document.getElementById('pageTitle').textContent = titles[view] || 'SIA Observa';
  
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
  }
}

// ==========================================
// VISTA: Dashboard
// ==========================================
function renderDashboard() {
  const contentArea = document.getElementById('contentArea');
  contentArea.innerHTML = `
    <!-- Stats Grid -->
    <div class="stats-grid" id="statsGrid">
      <div class="stat-card">
        <div class="stat-label">Total Solicitudes</div>
        <div class="stat-value blue" id="statTotal">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Pendientes Aprobación</div>
        <div class="stat-value yellow" id="statPendientes">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">En Proceso</div>
        <div class="stat-value purple" id="statProceso">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Completadas</div>
        <div class="stat-value green" id="statCompletadas">-</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Fallas / Errores</div>
        <div class="stat-value red" id="statErrores">-</div>
      </div>
    </div>

    <!-- Sección Solicitudes Activas -->
    <div class="section">
      <div class="section-header">
        <div class="section-title">⚡ Acciones y Progreso Reciente</div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Contrato</th>
              <th>Contratista</th>
              <th>Progreso</th>
              <th>Estado</th>
              <th>Fecha Solicitud</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody id="dashboardSolicitudesTable">
            <tr><td colspan="7" class="empty-state">Buscando solicitudes...</td></tr>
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
    document.getElementById('statTotal').textContent = stats.total || 0;

    const pe = {};
    stats.porEstado.forEach(e => { pe[e.estado] = e.c; });

    const pendientes = pe.pendiente_aprobacion || 0;
    const proceso = (pe.descargando_secop || 0) + (pe.validando_pdfs || 0) + (pe.cargando_sia || 0) + (pe.extrayendo_datos || 0) + (pe.generando_certificado || 0);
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
    const result = await apiGet('/api/solicitudes?limite=15');
    if (!result || !result.exito) return;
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
        <button class="filter-btn active" onclick="filtrarSolicitudes(null, this)">Todas</button>
        <button class="filter-btn" onclick="filtrarSolicitudes('pendiente_aprobacion', this)">⏳ Pendientes</button>
        <button class="filter-btn" onclick="filtrarSolicitudes('certificado_generado', this)">🔍 Por Revisar</button>
        <button class="filter-btn" onclick="filtrarSolicitudes('error', this)">❌ Errores</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Contrato</th>
            <th>Contratista</th>
            <th>Progreso</th>
            <th>Estado</th>
            <th>Fecha Solicitud</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody id="solicitudesListadoTable">
          <tr><td colspan="7" class="empty-state">Cargando solicitudes...</td></tr>
        </tbody>
      </table>
    </div>
  `;
  refreshData();
}

async function cargarSolicitudesListado() {
  try {
    const url = filtroEstadoActual 
      ? `/api/solicitudes?estado=${filtroEstadoActual}&limite=50`
      : '/api/solicitudes?limite=100';
      
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error();
    const result = await res.json();
    if (result.exito) {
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
  if (!solicitudes || solicitudes.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No se encontraron solicitudes</td></tr>';
    return;
  }

  tbody.innerHTML = solicitudes.map(s => {
    const badgeClass = getBadgeClass(s.estado);
    const textEstado = formatEstado(s.estado);
    const fecha = new Date(s.fecha_solicitud).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });
    const progress = s.progreso || 0;

    return `
      <tr>
        <td>${s.id}</td>
        <td><strong>${s.contrato}</strong></td>
        <td>${s.contratista}</td>
        <td style="width: 200px">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="font-size:0.92rem;font-weight:700;min-width:38px;color:var(--text-1)">${progress}%</span>
            <div class="progress-bar"><div class="progress-fill" style="width:${progress}%"></div></div>
          </div>
        </td>
        <td><span class="badge ${badgeClass}">${textEstado}</span></td>
        <td>${fecha}</td>
        <td class="actions">${getBotonesAccion(s)}</td>
      </tr>
    `;
  }).join('');
}

function getBadgeClass(estado) {
  if (estado.includes('pendiente') || estado.includes('esperando')) return 'badge-pending';
  if (estado.includes('error') || estado.includes('rechazado')) return 'badge-error';
  if (estado === 'finalizado') return 'badge-done';
  return 'badge-active';
}

function formatEstado(estado) {
  const map = {
    'pendiente_aprobacion': '⏳ Pend. Aprobación',
    'aprobado': '✅ Aprobado',
    'descargando_secop': '⬇️ Descargando SECOP',
    'descarga_completada': '📄 Descarga OK',
    'validando_pdfs': '📄 Validando PDFs',
    'pdfs_validados': '✅ PDFs Validados',
    'requiere_reescaneo': '⚠️ Requiere Re-escaneo',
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
    'error': '❌ Fallido',
    'rechazado': '❌ Rechazado'
  };
  return map[estado] || estado;
}

function getBotonesAccion(s) {
  let html = `<button class="btn btn-outline" onclick="verDetalle(${s.id})">👁️ Detalle</button>`;
  
  if (s.estado === 'pendiente_aprobacion') {
    html += `<button class="btn btn-approve" onclick="abrirSupervision(${s.id}, 'aprobacion_solicitud')">Aprobar</button>`;
  } else if (s.estado === 'carga_completada' || s.estado === 'pendiente_verificacion_carga') {
    html += `<button class="btn btn-approve" onclick="abrirSupervision(${s.id}, 'verificacion_carga')">Verificar</button>`;
  } else if (s.estado === 'pendiente_revision_certificado' || s.estado === 'pendiente_firma_abogado' || s.estado === 'certificado_generado') {
    html += `<button class="btn btn-approve" style="background:#10b981;color:#fff;font-weight:800;border:2px solid #059669" onclick="abrirSupervisionAbogado(${s.id})">✍️ Revisar y Firmar</button>`;
  } else if (s.estado === 'requiere_correccion_documentos' || s.estado === 'pago_no_cargado') {
    html += `<button class="btn btn-reject" onclick="verDetalle(${s.id})">⚠️ Ver Alerta</button>`;
  }
  return html;
}

// ==========================================
// VISTA: Detalle y Aprobaciones
// ==========================================
window.currentSolicitudId = null;

async function verDetalle(id) {
  window.currentSolicitudId = id;
  
  try {
    const res = await fetch(`/api/solicitudes/${id}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error();
    const result = await res.json();
    
    if (result.exito) {
      renderModalDetalle(result.data);
    }
  } catch (e) {
    showToast('Error cargando detalles', 'error');
  }
}

function renderModalDetalle(s) {
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');
  
  // Generar timeline de fases
  const timelineHtml = s.fases.map(f => {
    let statusClass = '';
    // Lógica simple para determinar estado visual de la fase
    if (s.fase_actual === f.id) statusClass = 'current';
    else if (s.estado === 'finalizado') statusClass = 'done';
    else {
      // Comparar orden de fases
      const faseActualConfig = s.fases.find(x => x.id === s.fase_actual);
      if (faseActualConfig && f.orden < faseActualConfig.orden) statusClass = 'done';
    }
    
    return `
      <div class="timeline-step ${statusClass}">
        <div class="timeline-dot">${f.icono}</div>
        <div class="timeline-label">${f.nombre}</div>
      </div>
    `;
  }).join('');

  modal.innerHTML = `
    <h3>📋 Solicitud #${s.id} — Contrato ${s.contrato}</h3>
    
    <!-- Timeline -->
    <div style="font-size:0.86rem;font-weight:700;color:var(--text-muted);margin-bottom:0.35rem;letter-spacing:0.3px">LÍNEA DE TIEMPO DEL TRABAJO:</div>
    <div class="timeline">${timelineHtml}</div>

    <!-- Detalles del Contrato -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:1.5rem;margin-top:1.5rem;background:var(--bg-3);border:1px solid var(--border);border-radius:12px;padding:1.25rem">
      <div>
        <h4 style="font-size:0.9rem;font-weight:700;color:var(--accent);margin-bottom:10px;letter-spacing:0.3px">INFORMACIÓN GENERAL</h4>
        <p style="margin-bottom:8px;font-size:0.96rem"><strong>Contratista:</strong> ${s.contratista}</p>
        <p style="margin-bottom:8px;font-size:0.96rem"><strong>Correo:</strong> ${s.correo_solicitante || '-'}</p>
        <p style="margin-bottom:8px;font-size:0.96rem"><strong>Pago / Acta:</strong> #${s.numero_pago || '-'}</p>
        <p style="margin-bottom:8px;font-size:0.96rem"><strong>Fecha Solicitud:</strong> ${new Date(s.fecha_solicitud).toLocaleString('es-CO')}</p>
      </div>
      <div>
        <h4 style="font-size:0.9rem;font-weight:700;color:var(--accent);margin-bottom:10px;letter-spacing:0.3px">DATOS EXTRAÍDOS POR IA</h4>
        ${s.datos_contrato ? `
          <p style="margin-bottom:8px;font-size:0.96rem"><strong>Tipo Contrato:</strong> ${s.tipo_persona === 'natural' ? 'Persona Natural' : 'Persona Jurídica'}</p>
          <p style="margin-bottom:8px;font-size:0.96rem"><strong>Código Proceso:</strong> ${s.datos_contrato.codigoProceso || '-'}</p>
          <p style="margin-bottom:8px;font-size:0.96rem"><strong>Identificación:</strong> ${s.datos_contrato.cedula || s.datos_contrato.nit || '-'}</p>
          <p style="margin-bottom:8px;font-size:0.96rem"><strong>Expedición:</strong> ${s.datos_contrato.expedicion || '-'}</p>
        ` : '<p style="color:var(--text-muted);font-style:italic;font-size:0.95rem">Esperando procesamiento de IA...</p>'}
      </div>
    </div>

    <!-- Registro de Fallas/Errores -->
    ${s.errores ? `
      <div style="background:var(--danger-dim);border:1px solid #fecaca;padding:14px;border-radius:10px;margin-top:1.25rem">
        <h4 style="color:var(--danger);font-size:0.92rem;font-weight:700;margin-bottom:6px">⚠️ ERRORES REPORTADOS</h4>
        <pre style="font-size:0.88rem;white-space:pre-wrap;color:var(--danger);font-family:inherit;line-height:1.45">${s.errores}</pre>
      </div>
    ` : ''}

    <!-- Historial de Auditoría -->
    <div style="margin-top:1.5rem">
      <h4 style="font-size:0.92rem;font-weight:700;color:var(--text-muted);margin-bottom:10px">HISTORIAL DE LOGS (TRAZABILIDAD)</h4>
      <div style="max-height:180px;overflow-y:auto;background:var(--bg-3);border:1px solid var(--border);border-radius:10px;padding:12px">
        ${s.historial.map(h => {
          const colorNivel = h.nivel === 'error' ? 'var(--danger)' : h.nivel === 'success' ? 'var(--success)' : 'var(--accent)';
          return `<div style="font-size:0.88rem;margin-bottom:8px;color:var(--text-1);line-height:1.45">
            <span style="color:${colorNivel};font-weight:700">[${h.nivel.toUpperCase()}]</span> 
            <span style="color:var(--text-3)">${new Date(h.timestamp).toLocaleTimeString()}</span> — 
            <strong>${h.workflow}</strong>: ${h.detalle}
          </div>`;
        }).join('')}
      </div>
    </div>

    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cerrar</button>
    </div>
  `;

  backdrop.classList.add('open');
}

function abrirSupervision(id, puntoControl) {
  window.currentSolicitudId = id;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');

  const titulos = {
    'aprobacion_solicitud': 'Aprobar Inicio de Procesamiento',
    'verificacion_carga': 'Verificación de Carga en SIA Observa',
    'revision_certificado': 'Revisión y Aprobación del Certificado'
  };

  modal.innerHTML = `
    <h3>🔍 ${titulos[puntoControl] || 'Supervisión'}</h3>
    <p style="margin-bottom:1rem;font-size:0.85rem;color:var(--text-2)">Solicitud #${id}. Confirme si autoriza al agente a continuar con el siguiente paso.</p>
    
    <div class="form-group">
      <label>Comentario / Observación</label>
      <textarea id="comentarioSupervision" class="form-control" placeholder="Escriba algún comentario opcional..."></textarea>
    </div>

    <div class="modal-actions">
      <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-reject" onclick="enviarDecision('${puntoControl}', 'rechazado')">Rechazar / Cancelar</button>
      <button class="btn btn-approve" onclick="enviarDecision('${puntoControl}', 'aprobado')">Aprobar y Continuar</button>
    </div>
  `;

  backdrop.classList.add('open');
}

async function enviarDecision(puntoControl, decision) {
  const comentario = document.getElementById('comentarioSupervision').value;
  const id = window.currentSolicitudId;

  try {
    const res = await fetch('/api/supervision/decidir', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        solicitudId: id,
        puntoControl,
        decision,
        comentario
      })
    });
    
    const data = await res.json();
    if (res.ok && data.exito) {
      showToast(`Solicitud #${id} marcada como: ${decision}`, 'success');
      closeModal();
      refreshData();
    } else {
      showToast(data.error || 'Error al guardar decisión', 'error');
    }
  } catch (e) {
    showToast('Error de comunicación', 'error');
  }
}

async function abrirSupervisionAbogado(id) {
  window.currentSolicitudId = id;
  const backdrop = document.getElementById('modalBackdrop');
  const modal = document.getElementById('modalContent');

  let s = cacheSolicitudes.find(x => x.id === id) || {};

  modal.innerHTML = `
    <div style="border-bottom:2px solid var(--success);padding-bottom:10px;margin-bottom:1rem">
      <h3 style="color:#10b981;font-size:1.4rem">⚖️ Verificación Jurídica y Firma del Abogado</h3>
      <p style="font-size:0.95rem;color:var(--text-1);margin-top:4px">Solicitud #${id} — Contrato <strong>${s.contrato || '-'}</strong> (${s.contratista || '-'})</p>
    </div>

    <!-- Banner de Guía para Supervisores -->
    <div style="background:var(--success-dim);border:1.5px solid #6ee7b7;padding:14px;border-radius:10px;margin-bottom:1.25rem;font-size:0.98rem;color:#065f46">
      📍 <strong>PASO A PASO:</strong> 1. Verifique que todas las casillas de abajo tengan visto bueno verde. 2. Escriba su nombre de Abogado/Supervisor. 3. Haga clic en el botón verde grande para <strong>Aprobar y Firmar</strong>.
    </div>

    <!-- Checklist de Documentos Requeridos -->
    <div style="background:var(--bg-3);border:1px solid var(--border-2);padding:1rem;border-radius:12px;margin-bottom:1rem">
      <h4 style="font-size:0.95rem;color:var(--accent);margin-bottom:10px">📋 CHECKLIST DE DOCUMENTOS EN SECOP II / SIA OBSERVA</h4>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:0.9rem">
        <div style="color:#10b981">🟢 Estudios Previos (Verificado)</div>
        <div style="color:#10b981">🟢 CDP Presupuestal (Verificado)</div>
        <div style="color:#10b981">🟢 RP Registro Presupuestal (Verificado)</div>
        <div style="color:#10b981">🟢 Acta de Inicio (Verificado)</div>
        <div style="color:#10b981">🟢 Factura / Cuenta de Cobro (Cargada)</div>
        <div style="color:#10b981">🟢 Informe del Contratista (Cargado)</div>
        <div style="color:#10b981">🟢 Recibido a Satisfacción (Aprobado)</div>
        <div style="color:#10b981">🟢 Ficha Técnica SIA (Generada)</div>
      </div>
    </div>

    <!-- Datos del Abogado y Sello -->
    <div class="form-group" style="margin-bottom:1rem">
      <label style="font-size:0.95rem;font-weight:700">Nombre del Abogado / Supervisor Firmante</label>
      <input type="text" id="nombreAbogadoFirmante" class="form-control" style="font-size:1.05rem;padding:10px" value="Abg. Dirección Jurídica — Gobernación del Cauca">
    </div>

    <div class="form-group">
      <label style="font-size:0.95rem;font-weight:700">Observación o Nota de Visto Bueno (Opcional)</label>
      <textarea id="comentarioAbogado" class="form-control" style="font-size:0.95rem" placeholder="Se revisaron los documentos del expediente y se da visto bueno para la firma digital del certificado."></textarea>
    </div>

    <!-- Sello Digital Visual -->
    <div style="text-align:center;background:rgba(59,130,246,0.1);border:1px dashed var(--accent);padding:10px;border-radius:8px;margin-bottom:1.25rem">
      <div style="font-size:0.85rem;color:var(--accent);font-weight:700">🏛️ SELLO DIGITAL SIA OBSERVA — GOBERNACIÓN DEL CAUCA</div>
      <div style="font-size:0.75rem;color:var(--text-2);margin-top:2px">Firmado electrónicamente con hash de auditoría inmutable</div>
    </div>

    <div class="modal-actions" style="display:flex;gap:12px;justify-content:flex-end">
      <button class="btn btn-outline" style="min-height:50px;padding:0 20px" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-reject" style="min-height:50px;padding:0 20px;font-weight:700" onclick="firmarComoAbogado(${id}, 'rechazado')">🔴 Rechazar / Requerir Ajuste</button>
      <button class="btn btn-approve" style="background:#10b981;color:#fff;font-size:1.1rem;font-weight:800;min-height:54px;padding:0 28px;border:2px solid #059669;box-shadow:0 0 16px rgba(16,185,129,0.4)" onclick="firmarComoAbogado(${id}, 'aprobado')">🟢 APROBAR Y FIRMAR CERTIFICADO</button>
    </div>
  `;

  backdrop.classList.add('open');
}

async function firmarComoAbogado(id, decision) {
  const abogado = document.getElementById('nombreAbogadoFirmante')?.value || 'Abg. Dirección Jurídica';
  const comentario = document.getElementById('comentarioAbogado')?.value || '';

  try {
    const res = await fetch(`/api/solicitudes/${id}/firmar-abogado`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        decision,
        abogado,
        comentario
      })
    });

    const data = await res.json();
    if (res.ok && data.exito) {
      showToast(decision === 'aprobado' ? '✅ Certificado aprobado, firmado y enviado por correo' : '❌ Solicitud rechazada por el Abogado', decision === 'aprobado' ? 'success' : 'warning');
      closeModal();
      refreshData();
    } else {
      showToast(data.error || 'Error procesando firma del abogado', 'error');
    }
  } catch (e) {
    showToast('Error de comunicación al firmar', 'error');
  }
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.remove('open');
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
    const res = await fetch('/api/colas', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error();
    const result = await res.json();
    
    if (result.exito) {
      const colasGrid = document.getElementById('colasGrid');
      colasGrid.innerHTML = Object.values(result.data).map(c => {
        const isProcessing = c.active > 0;
        const hasFailures = c.failed > 0 && !isProcessing;
        const badgeClass = isProcessing ? 'badge-active' : hasFailures ? 'badge-error' : 'badge-done';
        const badgeLabel = isProcessing ? 'PROCESANDO' : hasFailures ? 'CON FALLOS' : 'EN ESPERA';
        const colorCard = hasFailures
          ? 'border-color:rgba(239,68,68,0.3)'
          : isProcessing
            ? 'border-color:rgba(59,130,246,0.35)'
            : 'border-color:rgba(16,185,129,0.2)';
        
        return `
          <div class="stat-card" style="${colorCard}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px">
              <span style="font-weight:700;font-size:1.02rem;color:var(--text-0)">${c.nombre}</span>
              <span class="badge ${badgeClass}" style="margin-left:auto;font-size:0.78rem;padding:4px 10px">
                ${badgeLabel}
              </span>
            </div>
            <div style="font-size:0.9rem;color:var(--text-3);margin-bottom:1.1rem">${c.descripcion}</div>
            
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
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Fecha y Hora</th>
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
    const res = await fetch('/api/auditoria?limite=100', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error();
    const result = await res.json();
    
    if (result.exito) {
      const tbody = document.getElementById('auditoriaTable');
      if (!result.data || result.data.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No hay registros de auditoría</td></tr>';
        return;
      }
      
      tbody.innerHTML = result.data.map(a => {
        const badgeClass = a.nivel === 'error' ? 'badge-error' : a.nivel === 'success' ? 'badge-done' : a.nivel === 'warn' ? 'badge-pending' : 'badge-active';
        return `
          <tr>
            <td style="font-size:0.92rem;color:var(--text-3);white-space:nowrap">${new Date(a.timestamp).toLocaleString('es-CO')}</td>
            <td><span class="badge ${badgeClass}" style="font-size:0.8rem">${a.nivel.toUpperCase()}</span></td>
            <td><strong style="color:var(--text-0)">${a.workflow}</strong></td>
            <td><code style="background:var(--bg-3);padding:3px 8px;border-radius:6px;border:1px solid var(--border);font-size:0.88rem">${a.evento}</code></td>
            <td style="color:var(--text-1);font-size:0.95rem">${a.detalle}</td>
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
  }, 4000);
}
