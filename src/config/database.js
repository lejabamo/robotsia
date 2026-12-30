/**
 * ============================================
 * Base de Datos v2 — Con autenticación y roles
 * ============================================
 */
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const config = require('./env');
const { isRestrictedEnvironment, resolveAppEnvironment } = require('./integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('DATABASE');

let db;

function initDatabase() {
  const dbDir = path.dirname(config.db.path);
  fs.mkdirSync(dbDir, { recursive: true });

  db = new Database(config.db.path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    -- Usuarios del sistema (RBAC institucional RC3: admin, ingeniero, operador + compatibilidad supervisor/visor)
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      rol TEXT NOT NULL DEFAULT 'operador' CHECK(rol IN ('admin','ingeniero','operador','supervisor','visor')),
      activo INTEGER DEFAULT 1,
      ultimo_login DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Solicitudes de certificado
    CREATE TABLE IF NOT EXISTS solicitudes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contrato TEXT NOT NULL,
      contratista TEXT NOT NULL,
      correo_solicitante TEXT,
      numero_pago TEXT,
      numero_acta TEXT,
      tipo_persona TEXT DEFAULT 'natural',
      estado TEXT DEFAULT 'pendiente_aprobacion',
      fase_actual TEXT DEFAULT 'recepcion',
      progreso INTEGER DEFAULT 0,
      datos_contrato_json TEXT,
      datos_correo_json TEXT,
      ruta_certificado TEXT,
      errores TEXT,
      notas TEXT,

      fecha_solicitud DATETIME DEFAULT CURRENT_TIMESTAMP,
      fecha_aprobacion DATETIME,
      fecha_descarga_secop DATETIME,
      fecha_validacion_pdf DATETIME,
      fecha_carga_sia DATETIME,
      fecha_extraccion DATETIME,
      fecha_certificado DATETIME,
      fecha_envio_firma DATETIME,
      fecha_firma DATETIME,
      fecha_entrega DATETIME,

      supervisor_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (supervisor_id) REFERENCES usuarios(id)
    );

    -- Eventos de auditoría
    CREATE TABLE IF NOT EXISTS auditoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER,
      workflow TEXT NOT NULL,
      evento TEXT NOT NULL,
      detalle TEXT,
      nivel TEXT DEFAULT 'info' CHECK(nivel IN ('info','warn','error','success')),
      usuario_id INTEGER,
      metadata_json TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id),
      FOREIGN KEY (usuario_id) REFERENCES usuarios(id)
    );

    -- Documentos PDF procesados
    CREATE TABLE IF NOT EXISTS documentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      tipo TEXT NOT NULL,
      nombre_archivo TEXT,
      tamano_original INTEGER,
      tamano_comprimido INTEGER,
      ruta TEXT,
      subido_sia INTEGER DEFAULT 0,
      screenshot_evidencia TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );

    -- Supervisiones (decisiones en puntos de control)
    CREATE TABLE IF NOT EXISTS supervisiones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      punto_control TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('aprobado','rechazado','correccion')),
      supervisor_id INTEGER,
      comentario TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id),
      FOREIGN KEY (supervisor_id) REFERENCES usuarios(id)
    );

    -- Jobs de BullMQ (referencia)
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER,
      bullmq_job_id TEXT,
      queue_name TEXT NOT NULL,
      estado TEXT DEFAULT 'waiting',
      intentos INTEGER DEFAULT 0,
      resultado_json TEXT,
      error TEXT,
      started_at DATETIME,
      completed_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );

    -- Correos institucionales ya procesados (evita duplicados sin marcar \Seen ni modificar el buzón)
    CREATE TABLE IF NOT EXISTS correos_procesados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mailbox TEXT NOT NULL,
      uid TEXT,
      message_id_hash TEXT NOT NULL,
      remitente TEXT,
      asunto TEXT,
      solicitud_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(mailbox, message_id_hash),
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );

    -- Verificaciones de existencia y cotejo de Información Básica en SIA Observa (solo lectura)
    CREATE TABLE IF NOT EXISTS sia_verificaciones_contrato (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER,
      codigo_contrato TEXT NOT NULL,
      existe INTEGER NOT NULL DEFAULT 0,
      sia_idc TEXT,
      estado_cotejo TEXT,
      resumen_json TEXT,
      error_mensaje TEXT,
      verificado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sia_verif_solicitud ON sia_verificaciones_contrato (solicitud_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_sia_verif_contrato ON sia_verificaciones_contrato (codigo_contrato, id DESC);

    -- AGENT-02: Documentos generados versionados (Word/Excel) — los aprobados son inmutables
    CREATE TABLE IF NOT EXISTS documentos_generados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      expediente_id TEXT,
      version_documento INTEGER NOT NULL DEFAULT 1,
      tipo_documento TEXT NOT NULL CHECK(tipo_documento IN ('CERTIFICADO_WORD','REGISTRO_EXCEL')),
      tipo_persona TEXT NOT NULL,
      nombre_archivo TEXT NOT NULL,
      ruta_archivo TEXT NOT NULL,
      hash_sha256 TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL DEFAULT 0,
      plantilla_usada TEXT NOT NULL,
      es_documento_prueba INTEGER NOT NULL DEFAULT 0,
      estado TEXT NOT NULL DEFAULT 'BORRADOR' CHECK(estado IN ('BORRADOR','APROBADO','SUPERADO')),
      datos_utilizados_json TEXT NOT NULL,
      generado_por TEXT NOT NULL,
      aprobado_por TEXT,
      fecha_aprobacion DATETIME,
      justificacion_aprobacion TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );

    -- Correo institucional: Borradores de respuesta sujetos a aprobación humana obligatoria
    CREATE TABLE IF NOT EXISTS borradores_respuesta (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      destinatario TEXT NOT NULL,
      asunto TEXT NOT NULL,
      cuerpo TEXT NOT NULL,
      adjuntos_json TEXT NOT NULL DEFAULT '[]',
      estado TEXT NOT NULL DEFAULT 'BORRADOR' CHECK(estado IN ('BORRADOR','APROBADO','ENVIADO','BLOQUEADO','ERROR','DESCARTADO')),
      creado_por TEXT NOT NULL,
      aprobado_por TEXT,
      fecha_aprobacion DATETIME,
      enviado_por TEXT,
      fecha_envio DATETIME,
      message_id TEXT,
      error_envio TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (solicitud_id) REFERENCES solicitudes(id)
    );

    -- AGENT-03: Registro de artefactos OCR locales (caché por hash físico para evitar OCR repetitivo)
    CREATE TABLE IF NOT EXISTS ocr_artefactos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash_fisico_original TEXT UNIQUE NOT NULL,
      solicitud_id INTEGER,
      ruta_derivado TEXT NOT NULL,
      hash_derivado TEXT NOT NULL,
      motor TEXT NOT NULL,
      idioma TEXT NOT NULL DEFAULT 'spa',
      paginas_procesadas_json TEXT NOT NULL DEFAULT '[]',
      total_paginas INTEGER NOT NULL DEFAULT 0,
      confianza_promedio REAL,
      estado TEXT NOT NULL,
      requiere_revision_humana INTEGER NOT NULL DEFAULT 0,
      duracion_ms INTEGER DEFAULT 0,
      resumen_json TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Índices
    CREATE INDEX IF NOT EXISTS idx_solicitudes_estado ON solicitudes(estado);
    CREATE INDEX IF NOT EXISTS idx_solicitudes_contrato ON solicitudes(contrato);
    CREATE INDEX IF NOT EXISTS idx_auditoria_solicitud ON auditoria(solicitud_id);
    CREATE INDEX IF NOT EXISTS idx_auditoria_nivel ON auditoria(nivel);
    CREATE INDEX IF NOT EXISTS idx_jobs_solicitud ON jobs(solicitud_id);
    CREATE INDEX IF NOT EXISTS idx_jobs_queue ON jobs(queue_name);
    CREATE INDEX IF NOT EXISTS idx_correos_proc_hash ON correos_procesados(mailbox, message_id_hash);
    CREATE INDEX IF NOT EXISTS idx_docs_gen_sol ON documentos_generados(solicitud_id, tipo_documento, version_documento);
    CREATE INDEX IF NOT EXISTS idx_borradores_sol ON borradores_respuesta(solicitud_id, estado);
    CREATE INDEX IF NOT EXISTS idx_ocr_hash ON ocr_artefactos(hash_fisico_original);
  `);

  // Gestión segura de usuario administrador inicial:
  // - En preprod / production: JAMÁS crear credenciales demo (admin@sia.local / admin123).
  //   Solo permite bootstrap explícito mediante PREPROD_ADMIN_EMAIL y PREPROD_ADMIN_PASSWORD (>=12 chars, no demo).
  // - En entornos aislados / dev: mantiene usuario demo local de pruebas.
  const DEMO_PASSWORDS = new Set(['admin123', 'admin', 'password', '123456', '12345678', 'robotsia', 'changeme']);
  if (isRestrictedEnvironment()) {
    const envLabel = resolveAppEnvironment();
    const bootstrapEmail = String(process.env.PREPROD_ADMIN_EMAIL || '').trim().toLowerCase();
    const bootstrapPass = String(process.env.PREPROD_ADMIN_PASSWORD || '');
    const bootstrapName = String(process.env.PREPROD_ADMIN_NAME || 'Administrador Preproducción').trim();

    if (bootstrapEmail && bootstrapPass) {
      if (bootstrapEmail === 'admin@sia.local' || bootstrapPass.length < 12 || DEMO_PASSWORDS.has(bootstrapPass.toLowerCase())) {
        log.error(`Modo ${envLabel}: credenciales bootstrap rechazadas por política de seguridad (no se permiten credenciales demo ni contraseñas < 12 caracteres)`);
      } else {
        const exists = db.prepare('SELECT id FROM usuarios WHERE email = ?').get(bootstrapEmail);
        if (!exists) {
          const hash = bcrypt.hashSync(bootstrapPass, 12);
          db.prepare(`
            INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, 'admin')
          `).run(bootstrapName, bootstrapEmail, hash);
          log.info(`Modo ${envLabel}: usuario administrador inicial aprovisionado (${bootstrapEmail})`);
        }
      }
    } else {
      log.info(`Modo ${envLabel}: credenciales de prueba por defecto deshabilitadas (sin bootstrap configurado)`);
    }
  } else {
    const adminExists = db.prepare('SELECT id FROM usuarios WHERE email = ?').get('admin@sia.local');
    if (!adminExists) {
      const hash = bcrypt.hashSync('admin123', 10);
      db.prepare(`
        INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, 'admin')
      `).run('Administrador', 'admin@sia.local', hash);
      log.info('Usuario admin de entorno aislado creado (admin@sia.local)');
    }
  }

  // Migración no destructiva de tabla usuarios si venía con CHECK legado (sin ingeniero/operador)
  try {
    const tbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='usuarios'").get();
    if (tbl && tbl.sql && !tbl.sql.includes("'operador'")) {
      db.pragma('foreign_keys = OFF');
      const migrateUsers = db.transaction(() => {
        db.exec(`
          CREATE TABLE usuarios_rc3 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            rol TEXT NOT NULL DEFAULT 'operador' CHECK(rol IN ('admin','ingeniero','operador','supervisor','visor')),
            activo INTEGER DEFAULT 1,
            ultimo_login DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );
          INSERT INTO usuarios_rc3 (id, nombre, email, password_hash, rol, activo, ultimo_login, created_at)
          SELECT id, nombre, email, password_hash, rol, activo, ultimo_login, created_at FROM usuarios;
          DROP TABLE usuarios;
          ALTER TABLE usuarios_rc3 RENAME TO usuarios;
        `);
      });
      migrateUsers();
      db.pragma('foreign_keys = ON');
      log.info('Migración RBAC de tabla usuarios completada (admin/ingeniero/operador)');
    }
  } catch (err) {
    db.pragma('foreign_keys = ON');
    log.warn(`Migración de roles en usuarios omitida: ${err.message}`);
  }

  // Migración: agregar columnas cedula_nit, codigo_proceso y origen_documental si no existen
  try { db.exec("ALTER TABLE solicitudes ADD COLUMN cedula_nit TEXT"); } catch (e) {}
  try { db.exec("ALTER TABLE solicitudes ADD COLUMN codigo_proceso TEXT"); } catch (e) {}
  try { db.exec("ALTER TABLE solicitudes ADD COLUMN origen_documental TEXT DEFAULT 'SECOP'"); } catch (e) {}

  // Migración aditiva V2 unificada (AGENT-01.4 / AGENT-01.5 — única fuente de verdad documental)
  const { SqliteExpedienteRepository } = require('../v2/infrastructure/persistence/SqliteExpedienteRepository');
  new SqliteExpedienteRepository({ db });

  log.info('✅ Base de datos inicializada');
  return db;
}

function getDb() {
  if (!db) initDatabase();
  return db;
}

// --- Solicitudes ---
const solicitudes = {
  crear(data) {
    const origenDocumental = String(data.origenDocumental || 'SECOP').toUpperCase() === 'MANUAL' ? 'MANUAL' : 'SECOP';
    const stmt = getDb().prepare(`
      INSERT INTO solicitudes (contrato, contratista, correo_solicitante, numero_pago, numero_acta, origen_documental, datos_correo_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const r = stmt.run(
      data.contrato,
      data.contratista,
      data.correo || null,
      data.numeroPago || null,
      data.numeroActa || null,
      origenDocumental,
      JSON.stringify({ ...data, origenDocumental })
    );
    auditoria.registrar(
      r.lastInsertRowid,
      'RECEPCION',
      'SOLICITUD_CREADA',
      `Contrato: ${data.contrato} · Cuenta: ${data.numeroPago || '-'} · Origen: ${origenDocumental}`
    );
    return r.lastInsertRowid;
  },

  obtener(id) {
    return getDb().prepare('SELECT * FROM solicitudes WHERE id = ?').get(id);
  },

  listar(filtros = {}) {
    let sql = 'SELECT s.*, u.nombre as supervisor_nombre FROM solicitudes s LEFT JOIN usuarios u ON s.supervisor_id = u.id';
    const params = [];
    const where = [];

    if (filtros.estado) { where.push('s.estado = ?'); params.push(filtros.estado); }
    if (filtros.contrato) { where.push('s.contrato LIKE ?'); params.push(`%${filtros.contrato}%`); }

    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY s.id DESC LIMIT ?';
    params.push(filtros.limite || 100);

    return getDb().prepare(sql).all(...params);
  },

  actualizarEstado(id, estado, fase, progreso, campoFecha = null) {
    let sql = 'UPDATE solicitudes SET estado = ?, fase_actual = ?, progreso = ?, updated_at = CURRENT_TIMESTAMP';
    const params = [estado, fase, progreso];
    if (campoFecha) sql += `, ${campoFecha} = CURRENT_TIMESTAMP`;
    sql += ' WHERE id = ?';
    params.push(id);
    getDb().prepare(sql).run(...params);
  },

  actualizarDatos(id, datos) {
    getDb().prepare(`
      UPDATE solicitudes SET datos_contrato_json = ?, tipo_persona = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(JSON.stringify(datos), datos.tipo, id);
  },

  listarPorContrato(codigoContrato) {
    return getDb().prepare(`
      SELECT id, contrato, numero_pago, estado, created_at
      FROM solicitudes
      WHERE UPPER(REPLACE(TRIM(contrato), ' ', '')) = UPPER(REPLACE(TRIM(?), ' ', ''))
      ORDER BY id ASC
    `).all(String(codigoContrato || ''));
  },

  setCertificado(id, ruta) {
    getDb().prepare('UPDATE solicitudes SET ruta_certificado = ? WHERE id = ?').run(ruta, id);
  },

  setError(id, error) {
    const s = solicitudes.obtener(id);
    const errores = s?.errores ? `${s.errores}\n[${new Date().toISOString()}] ${error}` : `[${new Date().toISOString()}] ${error}`;
    getDb().prepare('UPDATE solicitudes SET errores = ?, estado = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(errores, 'error', id);
  },

  estadisticas() {
    const d = getDb();
    return {
      total: d.prepare('SELECT COUNT(*) as c FROM solicitudes').get().c,
      porEstado: d.prepare('SELECT estado, COUNT(*) as c FROM solicitudes GROUP BY estado').all(),
      hoy: d.prepare("SELECT COUNT(*) as c FROM solicitudes WHERE date(fecha_solicitud) = date('now')").get().c,
      tiempoPromedio: d.prepare(`
        SELECT AVG(julianday(fecha_entrega) - julianday(fecha_solicitud)) * 24 as horas
        FROM solicitudes WHERE fecha_entrega IS NOT NULL
      `).get()?.horas || 0,
      erroresRecientes: d.prepare("SELECT * FROM auditoria WHERE nivel = 'error' ORDER BY timestamp DESC LIMIT 10").all()
    };
  }
};

// --- Auditoría ---
const auditoria = {
  registrar(solicitudId, workflow, evento, detalle, nivel = 'info', usuarioId = null, metadata = null) {
    getDb().prepare(`
      INSERT INTO auditoria (solicitud_id, workflow, evento, detalle, nivel, usuario_id, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(solicitudId, workflow, evento, detalle, nivel, usuarioId, metadata ? JSON.stringify(metadata) : null);
  },

  listar(filtros = {}) {
    let sql = 'SELECT a.*, u.nombre as usuario_nombre FROM auditoria a LEFT JOIN usuarios u ON a.usuario_id = u.id';
    const params = [];
    const where = [];

    if (filtros.solicitudId) { where.push('a.solicitud_id = ?'); params.push(filtros.solicitudId); }
    if (filtros.nivel) { where.push('a.nivel = ?'); params.push(filtros.nivel); }
    if (filtros.workflow) { where.push('a.workflow = ?'); params.push(filtros.workflow); }

    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY a.timestamp DESC LIMIT ?';
    params.push(filtros.limite || 200);

    return getDb().prepare(sql).all(...params);
  }
};

// --- Usuarios ---
const usuarios = {
  crear(nombre, email, password, rol = 'operador') {
    const hash = bcrypt.hashSync(password, 12);
    return getDb().prepare('INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, ?)')
      .run(String(nombre).trim(), String(email).trim().toLowerCase(), hash, rol);
  },

  actualizarRolYEstado(id, { rol, activo, nombre }) {
    const current = getDb().prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
    if (!current) return null;
    const nextRol = rol || current.rol;
    const nextActivo = activo !== undefined ? (activo ? 1 : 0) : current.activo;
    const nextNombre = nombre ? String(nombre).trim() : current.nombre;
    getDb().prepare('UPDATE usuarios SET nombre = ?, rol = ?, activo = ? WHERE id = ?')
      .run(nextNombre, nextRol, nextActivo, id);
    return usuarios.porId(id);
  },

  cambiarPassword(id, nuevaPassword) {
    const hash = bcrypt.hashSync(nuevaPassword, 12);
    getDb().prepare('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(hash, id);
  },

  porEmail(email) {
    return getDb().prepare('SELECT * FROM usuarios WHERE lower(email) = lower(?) AND activo = 1').get(String(email || '').trim());
  },

  porId(id) {
    return getDb().prepare('SELECT id, nombre, email, rol, activo, ultimo_login, created_at FROM usuarios WHERE id = ?').get(id);
  },

  verificarPassword(email, password) {
    // Impedir uso de credenciales de prueba en preproducción o producción
    if (isRestrictedEnvironment() && String(email || '').trim().toLowerCase() === 'admin@sia.local' && password === 'admin123') {
      log.warn('Intento bloqueado de autenticación con credenciales de prueba en entorno restringido');
      return null;
    }
    const user = usuarios.porEmail(email);
    if (!user) return null;
    if (!bcrypt.compareSync(password, user.password_hash)) return null;
    getDb().prepare('UPDATE usuarios SET ultimo_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
    return { id: user.id, nombre: user.nombre, email: user.email, rol: user.rol };
  },

  listar() {
    return getDb().prepare('SELECT id, nombre, email, rol, activo, ultimo_login, created_at FROM usuarios ORDER BY id ASC').all();
  }
};

// --- Supervisiones ---
const supervisiones = {
  registrar(solicitudId, puntoControl, decision, supervisorId, comentario = '') {
    getDb().prepare(`
      INSERT INTO supervisiones (solicitud_id, punto_control, decision, supervisor_id, comentario)
      VALUES (?, ?, ?, ?, ?)
    `).run(solicitudId, puntoControl, decision, supervisorId, comentario);

    const supervisor = usuarios.porId(supervisorId);
    auditoria.registrar(solicitudId, 'SUPERVISION', `${puntoControl}_${decision.toUpperCase()}`,
      `${supervisor?.nombre || 'Desconocido'}: ${comentario}`,
      decision === 'aprobado' ? 'success' : 'warn', supervisorId);
  },

  porSolicitud(solicitudId) {
    return getDb().prepare(`
      SELECT sv.*, u.nombre as supervisor_nombre FROM supervisiones sv
      LEFT JOIN usuarios u ON sv.supervisor_id = u.id
      WHERE sv.solicitud_id = ? ORDER BY sv.timestamp ASC
    `).all(solicitudId);
  }
};

// --- Correos procesados (deduplicación en modo lectura sin alterar buzón) ---
const correosProcesados = {
  yaProcesado(mailbox, messageIdHash) {
    const row = getDb().prepare(
      'SELECT id, solicitud_id FROM correos_procesados WHERE mailbox = ? AND message_id_hash = ?'
    ).get(String(mailbox || 'INBOX'), String(messageIdHash));
    return Boolean(row);
  },

  registrar({ mailbox = 'INBOX', uid = null, messageIdHash, remitente = null, asunto = null, solicitudId = null }) {
    getDb().prepare(`
      INSERT OR IGNORE INTO correos_procesados (mailbox, uid, message_id_hash, remitente, asunto, solicitud_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(String(mailbox), uid !== null ? String(uid) : null, String(messageIdHash), remitente, asunto, solicitudId);
  }
};

// --- Verificaciones de existencia en SIA Observa (solo lectura) ---
const siaVerificaciones = {
  guardar({
    solicitudId = null,
    codigoContrato,
    existe = false,
    siaIdc = null,
    estadoCotejo = null,
    resumen = null,
    errorMensaje = null
  }) {
    const code = String(codigoContrato || '').trim();
    const resumenStr = resumen ? JSON.stringify(resumen) : null;
    getDb().prepare(`
      INSERT INTO sia_verificaciones_contrato (
        solicitud_id, codigo_contrato, existe, sia_idc, estado_cotejo, resumen_json, error_mensaje
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      solicitudId ? Number(solicitudId) : null,
      code,
      existe ? 1 : 0,
      siaIdc ? String(siaIdc) : null,
      estadoCotejo ? String(estadoCotejo) : null,
      resumenStr,
      errorMensaje ? String(errorMensaje) : null
    );
  },

  obtenerUltimaPorSolicitud(solicitudId, codigoContrato = null) {
    let row = null;
    if (solicitudId) {
      row = getDb().prepare(
        'SELECT * FROM sia_verificaciones_contrato WHERE solicitud_id = ? ORDER BY id DESC LIMIT 1'
      ).get(Number(solicitudId));
    }
    if (!row && codigoContrato) {
      row = getDb().prepare(
        "SELECT * FROM sia_verificaciones_contrato WHERE UPPER(REPLACE(TRIM(codigo_contrato), ' ', '')) = UPPER(REPLACE(TRIM(?), ' ', '')) ORDER BY id DESC LIMIT 1"
      ).get(String(codigoContrato));
    }
    if (!row) {
      return { consultado: false, existe: null };
    }
    let parsed = {};
    try {
      parsed = row.resumen_json ? JSON.parse(row.resumen_json) : {};
    } catch (_) {
      parsed = {};
    }
    return {
      consultado: true,
      existe: Boolean(row.existe),
      codigoContrato: row.codigo_contrato,
      siaIdc: row.sia_idc || null,
      estadoCotejo: row.estado_cotejo || null,
      informacionBasica: parsed.informacionBasica || null,
      cotejo: parsed.cotejo || null,
      documentosLegalidadAnexados: parsed.documentosLegalidadAnexados || [],
      validacionRequisitosSia: parsed.validacionRequisitosSia || null,
      auditoriaCruzadaSiaSecop: parsed.auditoriaCruzadaSiaSecop || null,
      errorMensaje: row.error_mensaje || null,
      verificadoEn: row.verificado_en || null
    };
  }
};

function cerrar() { if (db) db.close(); }

module.exports = { initDatabase, getDb, solicitudes, auditoria, usuarios, supervisiones, correosProcesados, siaVerificaciones, cerrar };
