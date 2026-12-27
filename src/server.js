/**
 * ============================================
 * Servidor Principal — Express + Socket.io
 * ============================================
 * API REST + WebSocket para el agente SIA Observa
 */

const express = require('express');
const { createServer } = require('http');
const { Server: SocketServer } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

const config = require('./config/env');
const { initDatabase, getDb } = require('./config/database');
const { testRedisConnection } = require('./config/redis');
const { initQueues, getEstadoColas } = require('./queues/queue-manager');
const { auth, generarToken, requiereRol, ROLES_VALIDOS, PERMISSION_ROLES } = require('./api/middleware/auth');
const { workflowLogger } = require('./utils/logger');
const { FASES } = require('./queues/state-machine');
const { generarCertificado, validarRequisitosDocumentos } = require('./certificate/generate');
const { enviarCorreo } = require('./services/email-service');
const database = require('./config/database');
const queueManager = require('./queues/queue-manager');
const { createExpedienteRouter } = require('./api/routes/expediente-routes');
const { createSharedRepositoryFromDatabaseModule, parseCuentaSolicitada } = require('./v2/infrastructure/bridge/DocumentBrainBridge');
const { normalizeUtcTimestamp } = require('./utils/time');
const { isRestrictedEnvironment, resolveAppEnvironment } = require('./config/integration-controls');
const {
  extractCanonicalCoveragePct,
  normalizeSolicitudRecord,
  normalizeAuditoriaRecord,
  normalizeSupervisionRecord
} = require('./utils/expediente-view-helpers');
const pkg = require('../package.json');

const log = workflowLogger('SERVER');

// Express app
const app = express();
if (process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1') {
  app.set('trust proxy', 1);
}
const httpServer = createServer(app);
const allowedOrigins = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean) : '*';
const io = new SocketServer(httpServer, {
  cors: { origin: allowedOrigins, methods: ['GET', 'POST', 'PATCH'] }
});

// ==========================================
// Middleware Global
// ==========================================
app.use(helmet({
  contentSecurityPolicy: false // Necesario para el dashboard inline
}));
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting
app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: 'Demasiadas solicitudes, intente más tarde' }
}));

// Servir screenshots como estáticos
app.use('/screenshots', express.static(path.join(__dirname, '../screenshots')));
app.use('/storage', auth, express.static(path.join(__dirname, '../storage')));

// Servir frontend del dashboard y visor PDF.js local (sin CDN ni conexiones externas)
const pdfJsBuildDir = path.dirname(require.resolve('pdf-parse/lib/pdf.js/v2.0.550/build/pdf.js'));
app.get('/vendor/pdfjs/pdf.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(pdfJsBuildDir, 'pdf.js'));
});
app.get('/vendor/pdfjs/pdf.worker.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(pdfJsBuildDir, 'pdf.worker.js'));
});

app.use(express.static(path.join(__dirname, 'dashboard')));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard', 'dashboard.html'));
});

// ==========================================
// API Routes
// ==========================================

// --- Auth ---
const { usuarios } = require('./config/database');

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email y contraseña requeridos' });

  const user = usuarios.verificarPassword(email, password);
  if (!user) return res.status(401).json({ error: 'Credenciales inválidas' });

  const token = generarToken(user);
  res.json({ exito: true, token, usuario: user });
});

app.get('/api/auth/me', auth, (req, res) => {
  const user = usuarios.porId(req.user.id);
  res.json({ exito: true, usuario: user });
});

// --- Gestión de Usuarios (exclusivo Administrador técnico) ---
const DEMO_PASSWORDS_BLOCKED = new Set(['admin123', 'admin', 'password', '123456', '12345678', 'robotsia', 'changeme']);

app.get('/api/usuarios', auth, requiereRol(...PERMISSION_ROLES.MANAGE_USERS), (req, res) => {
  res.json({ exito: true, data: usuarios.listar() });
});

app.post('/api/usuarios', auth, requiereRol(...PERMISSION_ROLES.MANAGE_USERS), (req, res) => {
  try {
    const { nombre, email, password, rol = 'operador' } = req.body || {};
    if (!nombre || !email || !password) {
      return res.status(400).json({ error: 'Nombre, correo electrónico y contraseña son requeridos' });
    }
    if (!ROLES_VALIDOS.includes(rol)) {
      return res.status(400).json({ error: `Rol inválido. Roles permitidos: ${ROLES_VALIDOS.join(', ')}` });
    }
    if (String(password).length < 12 || DEMO_PASSWORDS_BLOCKED.has(String(password).toLowerCase())) {
      return res.status(400).json({ error: 'La contraseña debe tener mínimo 12 caracteres y no ser una clave de prueba' });
    }
    const normEmail = String(email).trim().toLowerCase();
    if (usuarios.porEmail(normEmail)) {
      return res.status(409).json({ error: 'Ya existe un usuario activo con ese correo electrónico' });
    }
    const created = usuarios.crear(nombre, normEmail, password, rol);
    auditoria.registrar(
      null,
      'USUARIOS',
      'USUARIO_CREADO',
      `${req.user.email} creó el usuario ${normEmail} con rol ${rol}`,
      'info',
      req.user.id
    );
    res.status(201).json({ exito: true, usuario: usuarios.porId(created.lastInsertRowid) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch('/api/usuarios/:id', auth, requiereRol(...PERMISSION_ROLES.MANAGE_USERS), (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    const { nombre, rol, activo, password } = req.body || {};
    if (rol && !ROLES_VALIDOS.includes(rol)) {
      return res.status(400).json({ error: `Rol inválido. Roles permitidos: ${ROLES_VALIDOS.join(', ')}` });
    }
    if (targetId === req.user.id && activo === false) {
      return res.status(400).json({ error: 'No puede desactivar su propia cuenta de administrador' });
    }
    const updated = usuarios.actualizarRolYEstado(targetId, { nombre, rol, activo });
    if (!updated) return res.status(404).json({ error: 'Usuario no encontrado' });

    if (password) {
      if (String(password).length < 12 || DEMO_PASSWORDS_BLOCKED.has(String(password).toLowerCase())) {
        return res.status(400).json({ error: 'La contraseña debe tener mínimo 12 caracteres y no ser una clave de prueba' });
      }
      usuarios.cambiarPassword(targetId, password);
    }

    auditoria.registrar(
      null,
      'USUARIOS',
      'USUARIO_ACTUALIZADO',
      `${req.user.email} actualizó usuario #${targetId} (rol=${updated.rol}, activo=${updated.activo})`,
      'info',
      req.user.id
    );
    res.json({ exito: true, usuario: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Solicitudes ---
const { solicitudes, auditoria, supervisiones } = require('./config/database');
const { transicionar, agregarJob } = require('./queues/queue-manager');

// Montar rutas interactivas del Expediente Documental V2 (RobotSIA 2.1 RC1)
app.use('/api', createExpedienteRouter({
  database,
  queueManager,
  auth,
  requiereRol,
  io,
  downloadsRoot: path.resolve(__dirname, '../downloads')
}));

function buildCompactResumenV2(solicitud) {
  try {
    createSharedRepositoryFromDatabaseModule(database);
    const cuenta = parseCuentaSolicitada(solicitud.numero_pago);
    const db = getDb();
    const row = cuenta !== null
      ? db.prepare(`
          SELECT expediente_id, version_concurrencia, completo, bloqueado, apto_carga_sia,
                 resumen_json, completitud_json, analysis_snapshot_json, updated_at
          FROM expedientes_sia WHERE solicitud_id = ? AND numero_cuenta = ?
          ORDER BY updated_at DESC LIMIT 1
        `).get(String(solicitud.id), cuenta)
      : db.prepare(`
          SELECT expediente_id, version_concurrencia, completo, bloqueado, apto_carga_sia,
                 resumen_json, completitud_json, analysis_snapshot_json, updated_at
          FROM expedientes_sia WHERE solicitud_id = ?
          ORDER BY updated_at DESC LIMIT 1
        `).get(String(solicitud.id));
    if (!row) return null;
    const resumen = row.resumen_json ? JSON.parse(row.resumen_json) : {};
    const completitud = row.completitud_json ? JSON.parse(row.completitud_json) : {};
    const coberturaPorTipoPct = extractCanonicalCoveragePct({
      completitudJson: completitud,
      snapshotJson: row.analysis_snapshot_json,
      resumenJson: resumen
    });
    const authRow = db.prepare(`
      SELECT decision_id, responsable, fecha_decision
      FROM expediente_decisiones_humanas
      WHERE expediente_id = ? AND tipo_decision = 'AUTORIZACION_CARGA_SIA' AND version_afectada = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(row.expediente_id, row.version_concurrencia);
    return {
      expedienteId: row.expediente_id,
      versionConcurrencia: row.version_concurrencia,
      completo: Boolean(row.completo),
      bloqueado: Boolean(row.bloqueado),
      aptoSia: Boolean(row.apto_carga_sia),
      autorizadoSia: Boolean(authRow),
      coberturaPorTipoPct,
      conflictosVersion: typeof resumen.conflictosVersion === 'number'
        ? resumen.conflictosVersion
        : (Array.isArray(completitud.conflictosPendientes) ? completitud.conflictosPendientes.length : 0),
      pendientesOcr: typeof resumen.pendientesOcr === 'number' ? resumen.pendientesOcr : 0,
      updatedAt: normalizeUtcTimestamp(row.updated_at)
    };
  } catch (_e) {
    return null;
  }
}

app.get('/api/solicitudes', auth, (req, res) => {
  const db = getDb();
  const data = solicitudes.listar({
    estado: req.query.estado || null,
    contrato: req.query.contrato || null,
    limite: parseInt(req.query.limite) || 100
  }).map(raw => {
    const s = normalizeSolicitudRecord(raw, db);
    return {
      ...s,
      origen_documental: s.origen_documental || 'SECOP',
      resumen_v2: buildCompactResumenV2(s)
    };
  });
  res.json({ exito: true, data });
});

app.get('/api/solicitudes/:id', auth, (req, res) => {
  const raw = solicitudes.obtener(parseInt(req.params.id));
  if (!raw) return res.status(404).json({ error: 'No encontrada' });

  const db = getDb();
  const s = normalizeSolicitudRecord(raw, db);
  const historial = auditoria.listar({ solicitudId: s.id, limite: 100 }).map(normalizeAuditoriaRecord);
  const supervisionesData = supervisiones.porSolicitud(s.id).map(normalizeSupervisionRecord);

  res.json({
    exito: true,
    data: {
      ...s,
      origen_documental: s.origen_documental || 'SECOP',
      datos_contrato: s.datos_contrato_json ? JSON.parse(s.datos_contrato_json) : null,
      resumen_v2: buildCompactResumenV2(s),
      historial,
      supervisiones: supervisionesData,
      fases: FASES
    }
  });
});

app.post('/api/solicitudes', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
  try {
    const { contrato, contratista, correo, numeroPago, numeroActa, origenDocumental } = req.body;
    const contratoClean = String(contrato || '').trim();
    if (!contratoClean) {
      return res.status(400).json({ error: 'El número de contrato es requerido' });
    }

    const { esNombreContratistaValido } = require('./v2/core/expediente/domain/valueObjects/CuentaCobroPolicy');
    let contratistaFinal = String(contratista || '').replace(/\s+/g, ' ').trim();
    if (!esNombreContratistaValido(contratistaFinal)) {
      contratistaFinal = '';
      const targetKey = contratoClean.toUpperCase().replace(/\s+/g, '');
      const db = typeof getDb === 'function' ? getDb() : null;
      if (db) {
        try {
          const expRows = db.prepare(
            "SELECT analysis_snapshot_json FROM expedientes_sia WHERE UPPER(REPLACE(TRIM(codigo_contrato), ' ', '')) = ? ORDER BY updated_at DESC LIMIT 5"
          ).all(targetKey);
          for (const r of expRows) {
            if (!r?.analysis_snapshot_json) continue;
            const cField = JSON.parse(r.analysis_snapshot_json)?.datosContratoConsolidados?.campos?.contratista;
            const cand = cField?.valorNormalizado || cField?.valorOriginal || '';
            if (esNombreContratistaValido(cand)) {
              contratistaFinal = String(cand).replace(/\s+/g, ' ').trim();
              break;
            }
          }
          if (!contratistaFinal) {
            const solRows = db.prepare(
              "SELECT contratista FROM solicitudes WHERE UPPER(REPLACE(TRIM(contrato), ' ', '')) = ? ORDER BY id DESC LIMIT 10"
            ).all(targetKey);
            for (const r of solRows) {
              if (esNombreContratistaValido(r?.contratista)) {
                contratistaFinal = String(r.contratista).replace(/\s+/g, ' ').trim();
                break;
              }
            }
          }
        } catch (_e) {}
      }
    }

    if (!contratistaFinal) {
      return res.status(400).json({
        error: 'No se encontró un contratista registrado para este contrato. Ingrese el nombre completo del contratista.'
      });
    }

    const origen = String(origenDocumental || 'SECOP').toUpperCase() === 'MANUAL' ? 'MANUAL' : 'SECOP';
    const id = solicitudes.crear({
      contrato: contratoClean,
      contratista: contratistaFinal,
      correo: correo ? String(correo).trim() : null,
      numeroPago: numeroPago !== undefined && numeroPago !== null ? String(numeroPago).trim() : null,
      numeroActa: numeroActa ? String(numeroActa).trim() : null,
      origenDocumental: origen
    });
    io.emit('solicitud:nueva', { solicitudId: id, contrato: contratoClean, contratista: contratistaFinal, origenDocumental: origen });

    res.json({
      exito: true,
      solicitudId: id,
      origenDocumental: origen,
      mensaje: origen === 'MANUAL'
        ? 'Solicitud creada en modo incorporación manual. Adjunte los PDFs y ejecute el análisis documental.'
        : 'Solicitud creada. Pendiente de aprobación.'
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Supervisión ---
app.post('/api/supervision/decidir', auth, async (req, res) => {
  try {
    const { solicitudId, puntoControl, decision, comentario } = req.body;

    if (!solicitudId || !puntoControl || !decision) {
      return res.status(400).json({ error: 'solicitudId, puntoControl y decision son requeridos' });
    }

    if (!['admin', 'ingeniero', 'operador', 'supervisor'].includes(req.user.rol)) {
      return res.status(403).json({ error: 'Su rol no tiene permisos para registrar decisiones de supervisión' });
    }

    supervisiones.registrar(solicitudId, puntoControl, decision, req.user.id, comentario || '');

    // Transicionar estado según decisión
    if (decision === 'aprobado') {
      const mapaTransiciones = {
        'aprobacion_solicitud': 'aprobado',
        'verificacion_carga': 'carga_verificada',
        'revision_certificado': 'certificado_aprobado'
      };
      const nuevoEstado = mapaTransiciones[puntoControl];
      if (nuevoEstado) {
        await transicionar(solicitudId, nuevoEstado);
      }
    } else {
      const s = solicitudes.obtener(solicitudId);
      solicitudes.actualizarEstado(solicitudId, `rechazado`, 'rechazado', 0);
      auditoria.registrar(solicitudId, 'SUPERVISION', `${puntoControl}_RECHAZADO`,
        `Rechazado por ${req.user.nombre}: ${comentario || ''}`, 'warn', req.user.id);
    }

    io.emit('supervision:decision', { solicitudId, puntoControl, decision, supervisor: req.user.nombre });

    res.json({ exito: true, mensaje: `Solicitud #${solicitudId} ${decision}` });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Enriquecer datos del contrato (cédula, objeto, fechas, etc.) ---
app.patch('/api/solicitudes/:id/datos', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
  try {
    const solicitudId = parseInt(req.params.id);
    const s = solicitudes.obtener(solicitudId);
    if (!s) return res.status(404).json({ error: 'Solicitud no encontrada' });

    const {
      cedula_nit, tipo_persona, objeto, supervisor, valor_total,
      fecha_inicio, fecha_fin, entidad, secop_id, codigo_proceso
    } = req.body;

    // Actualizar datos en JSON y tipo
    const datosActuales = s.datos_contrato_json ? JSON.parse(s.datos_contrato_json) : {};
    const datosNuevos = {
      ...datosActuales,
      cedula_nit: cedula_nit || datosActuales.cedula_nit,
      tipo: tipo_persona || datosActuales.tipo || 'natural',
      objeto: objeto || datosActuales.objeto,
      supervisor: supervisor || datosActuales.supervisor,
      valor_total: valor_total || datosActuales.valor_total,
      fecha_inicio: fecha_inicio || datosActuales.fecha_inicio,
      fecha_fin: fecha_fin || datosActuales.fecha_fin,
      entidad: entidad || datosActuales.entidad,
      secop_id: secop_id || datosActuales.secop_id,
      codigo_proceso: codigo_proceso || datosActuales.codigo_proceso
    };

    // Actualizar tabla con los nuevos datos y campos directos
    getDb().prepare(`
      UPDATE solicitudes SET
        datos_contrato_json = ?,
        tipo_persona = ?,
        cedula_nit = ?,
        codigo_proceso = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(JSON.stringify(datosNuevos), datosNuevos.tipo, cedula_nit || null, codigo_proceso || null, solicitudId);

    auditoria.registrar(solicitudId, 'DATOS', 'DATOS_ENRIQUECIDOS',
      `Datos del contrato actualizados: cédula=${cedula_nit}, tipo=${tipo_persona}`, 'info', req.user.id);

    res.json({ exito: true, mensaje: 'Datos del contrato actualizados correctamente.', datos: datosNuevos });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Firma Digital del Abogado y Expedición ---
app.post('/api/solicitudes/:id/firmar-abogado', auth, requiereRol('admin', 'supervisor'), async (req, res) => {

  try {
    const solicitudId = parseInt(req.params.id);
    const { decision, abogado, comentario } = req.body;
    const s = solicitudes.obtener(solicitudId);
    if (!s) return res.status(404).json({ error: 'Solicitud no encontrada' });

    if (decision === 'aprobado') {
      const datosCertificado = {
        solicitudId: `SOL-${s.id}`,
        tipo: s.tipo_persona || 'natural',
        codigoContrato: s.contrato,
        numeroProceso: s.codigo_proceso || 'LP-2026-001',
        nombre: s.contratista,
        empresa: s.contratista,
        cedula: s.cedula_nit || '10.555.777',
        nit: s.cedula_nit || '900.123.456-7',
        lugarExpedicion: 'Popayán',
        objeto: 'Prestación de servicios profesionales e infraestructura tecnológica...',
        numeroPago: String(s.numero_pago || '1'),
        diaNum: String(new Date().getDate()),
        diaLetras: 'veintisiete',
        mes: 'julio',
        anio: '2026',
        proyecto: req.user.nombre || 'Analista SIA',
        reviso: abogado || 'Abg. Dirección Jurídica',
        itemsVerificados: { F1: true, R1: true, I1: true, P1: true }
      };

      const resCert = await generarCertificado(datosCertificado);

      // Enviar correo con el adjunto
      await enviarCorreo({
        para: s.correo_solicitante || 'siadepartamento@cauca.gov.co',
        asunto: `Certificado SIA Observa Firmado — Contrato ${s.contrato}`,
        cuerpo: `Estimado(a) ${s.contratista},\n\nAdjunto a este correo encontrará el Certificado SIA Observa oficial con visto bueno y firma del abogado ${abogado || 'de la Dirección Jurídica'}.\n\nObservaciones: ${comentario || 'Aprobado sin novedades.'}\n\nAtentamente,\nGobernación del Cauca — SIA Observa`,
        adjuntos: [{
          nombre: resCert.nombreArchivo,
          ruta: resCert.rutaCertificado,
          tipo: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        }]
      });

      solicitudes.actualizarEstado(solicitudId, 'finalizado', 'completado', 100);
      auditoria.registrar(solicitudId, 'FIRMA_ABOGADO', 'CERTIFICADO_FIRMADO_Y_ENVIADO',
        `Aprobado y firmado por ${abogado || req.user.nombre}. Certificado .docx enviado a ${s.correo_solicitante || 'siadepartamento@cauca.gov.co'}`, 'success', req.user.id);
      
      io.emit('solicitud:firmada', { solicitudId, contrato: s.contrato, abogado });
      return res.json({ exito: true, mensaje: 'Certificado firmado y enviado exitosamente por correo.', certificado: resCert });
    } else {
      solicitudes.actualizarEstado(solicitudId, 'rechazado', 'rechazado', 0);
      auditoria.registrar(solicitudId, 'FIRMA_ABOGADO', 'RECHAZADO_POR_ABOGADO',
        `Rechazado por ${abogado || req.user.nombre}: ${comentario || ''}`, 'warn', req.user.id);
      
      io.emit('solicitud:actualizada', { solicitudId, estado: 'rechazado' });
      return res.json({ exito: true, mensaje: 'Solicitud rechazada por el abogado.' });
    }
  } catch (error) {
    log.error(`Error en firmar-abogado: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// --- Validar Requisitos (What-If Scenarios) ---
app.post('/api/solicitudes/:id/validar-requisitos', auth, async (req, res) => {
  try {
    const solicitudId = parseInt(req.params.id);
    const s = solicitudes.obtener(solicitudId);
    if (!s) return res.status(404).json({ error: 'Solicitud no encontrada' });

    const dictamen = validarRequisitosDocumentos({
      numeroPago: s.numero_pago,
      simularFaltaPago: req.body.simularFaltaPago || false,
      simularFaltaInforme: req.body.simularFaltaInforme || false,
      simularFaltaActa: req.body.simularFaltaActa || false
    });

    if (!dictamen.valido) {
      solicitudes.actualizarEstado(solicitudId, dictamen.estadoRecomendado, 'rechazado', 0);
      auditoria.registrar(solicitudId, 'VALIDACION_DOCUMENTOS', 'ALERTA_DOCUMENTOS_FALTANTES',
        dictamen.razon, 'warn', req.user.id);
    }

    res.json({ exito: true, dictamen });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Colas (acceso técnico: admin / ingeniero) ---
app.get('/api/colas', auth, requiereRol(...PERMISSION_ROLES.TECHNICAL_DIAGNOSTICS), async (req, res) => {
  try {
    const estado = await getEstadoColas();
    res.json({ exito: true, data: estado });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Diagnóstico Técnico (prohibido para operador/visor — sin secretos) ---
app.get('/api/diagnostico', auth, requiereRol(...PERMISSION_ROLES.TECHNICAL_DIAGNOSTICS), async (req, res) => {
  try {
    const { getIntegrationStatus } = require('./config/integration-controls');
    const colas = await getEstadoColas().catch(() => ({}));
    const integraciones = getIntegrationStatus();
    const db = getDb();
    res.json({
      exito: true,
      data: {
        version: pkg.version || '2.1.0-rc3-feature-complete',
        entorno: integraciones.entorno,
        integraciones,
        configuracionNoSensible: {
          imapHostConfigurado: Boolean(process.env.IMAP_HOST),
          imapAuthMode: process.env.IMAP_AUTH_MODE || 'password',
          imapReadOnly: process.env.IMAP_READ_ONLY !== 'false',
          smtpHostConfigurado: Boolean(process.env.SMTP_HOST),
          smtpAuthMode: process.env.SMTP_AUTH_MODE || 'password',
          secopEntidad: process.env.SECOP_ENTITY_NAME || 'GOBERNACIÓN DEL CAUCA',
          siaDryRun: integraciones.siaDryRun,
          ocrHabilitado: process.env.DISABLE_LOCAL_OCR !== 'true'
        },
        baseDatos: {
          integrity: db.pragma('integrity_check', { simple: true }),
          solicitudes: db.prepare('SELECT count(*) c FROM solicitudes').get().c,
          expedientes: db.prepare('SELECT count(*) c FROM expedientes_sia').get().c,
          documentosGenerados: db.prepare('SELECT count(*) c FROM documentos_generados').get().c,
          borradoresRespuesta: db.prepare('SELECT count(*) c FROM borradores_respuesta').get().c,
          artefactosOcr: db.prepare('SELECT count(*) c FROM ocr_artefactos').get().c
        },
        colas
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- Auditoría ---
app.get('/api/auditoria', auth, (req, res) => {
  const data = auditoria.listar({
    solicitudId: req.query.solicitudId ? parseInt(req.query.solicitudId) : null,
    nivel: req.query.nivel || null,
    workflow: req.query.workflow || null,
    limite: parseInt(req.query.limite) || 200
  }).map(normalizeAuditoriaRecord);
  res.json({ exito: true, data });
});

// --- Estadísticas ---
app.get('/api/estadisticas', auth, (req, res) => {
  const stats = solicitudes.estadisticas();
  res.json({ exito: true, data: stats });
});

// --- Health ---
app.get('/api/health', async (req, res) => {
  const redisOk = await testRedisConnection();
  let dbOk = false;
  try {
    getDb().prepare('SELECT 1').get();
    dbOk = true;
  } catch (e) {
    dbOk = false;
  }
  const healthy = redisOk && dbOk;
  res.status(dbOk ? 200 : 503).json({
    status: healthy ? 'healthy' : 'degraded',
    version: pkg.version || '2.1.0-rc2-preprod',
    entorno: resolveAppEnvironment(),
    timestamp: new Date().toISOString(),
    services: { redis: redisOk, database: dbOk }
  });
});

// ==========================================
// Dashboard — Scripts cliente
// ==========================================
app.get('/app.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'dashboard', 'app.js'));
});

// ==========================================
// Socket.io — Tiempo Real
// ==========================================
io.on('connection', (socket) => {
  log.info(`Cliente conectado: ${socket.id}`);

  socket.on('subscribe:solicitud', (solicitudId) => {
    socket.join(`solicitud:${solicitudId}`);
  });

  socket.on('disconnect', () => {
    log.info(`Cliente desconectado: ${socket.id}`);
  });
});

// ==========================================
// Inicialización
// ==========================================
async function start() {
  log.info('🚀 Iniciando Agente SIA Observa v2.0...');

  // 1. Base de datos
  initDatabase();
  log.info('✅ Base de datos inicializada');

  // 2. Redis
  const redisOk = await testRedisConnection();
  if (redisOk) {
    // 3. Colas BullMQ
    initQueues(io);
    log.info('✅ Colas BullMQ inicializadas');
  } else {
    log.warn('⚠️ Redis no disponible — colas deshabilitadas. El dashboard funcionará sin procesamiento automático.');
  }

  // 4. Servidor HTTP
  httpServer.listen(config.port, () => {
    const envLabel = resolveAppEnvironment();
    log.info(`✅ Servidor activo en http://localhost:${config.port} (entorno: ${envLabel})`);
    log.info(`📊 Dashboard: http://localhost:${config.port}`);
    log.info(`🔌 API REST:  http://localhost:${config.port}/api`);
    if (!isRestrictedEnvironment()) {
      log.info('🔐 Modo local/aislado: usuario de pruebas disponible en la base de datos local.');
    } else {
      log.info('🔒 Modo restringido: credenciales demo deshabilitadas.');
    }
    log.info('');
    log.info('=== AGENTE SIA OBSERVA LISTO ===');
  });
}

start().catch(err => {
  log.error(`Error fatal al iniciar: ${err.message}`);
  process.exit(1);
});

module.exports = { app, io };
