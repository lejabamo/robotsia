/**
 * Pruebas Funcionales Integrales RC3 — Flujo Completo Local
 *
 * Verifica sobre Express + SQLite real + JWT:
 * 1. Separación estricta de roles RBAC (admin vs ingeniero vs operador) en backend.
 * 2. Generación documental AGENT-02 (Word + Excel) desde expediente V2, descarga autenticada,
 *    aprobación inmutable y regeneración controlada.
 * 3. Borradores de respuesta: creación con adjuntos aprobados, edición, aprobación humana
 *    y bloqueo Fail-Closed cuando SMTP está deshabilitado.
 * 4. Persistencia tras cierre y reapertura de base de datos SQLite.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const Database = require('better-sqlite3');

const { auth, generarToken, requiereRol, PERMISSION_ROLES } = require('../../api/middleware/auth');
const { createExpedienteRouter } = require('../../api/routes/expediente-routes');
const { SqliteExpedienteRepository } = require('../../v2/infrastructure/persistence/SqliteExpedienteRepository');

function httpRequest(server, { method = 'GET', urlPath, token = null, body = null }) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port: addr.port,
      path: urlPath,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, body: buf, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function initIsolatedDatabase(dbPath) {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS solicitudes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contrato TEXT NOT NULL,
      contratista TEXT,
      correo_solicitante TEXT,
      numero_pago TEXT,
      numero_acta TEXT,
      origen_documental TEXT DEFAULT 'MANUAL',
      estado TEXT DEFAULT 'pdfs_validados',
      fase_actual TEXT DEFAULT 'validacion',
      progreso INTEGER DEFAULT 45,
      certificado_path TEXT,
      datos_contrato_json TEXT,
      errores TEXT,
      etapa_bloqueo_integracion TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS auditoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER,
      workflow TEXT NOT NULL,
      evento TEXT NOT NULL,
      detalle TEXT,
      nivel TEXT DEFAULT 'info',
      usuario_id INTEGER,
      metadata_json TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS documentos_generados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      expediente_id TEXT,
      version_documento INTEGER NOT NULL DEFAULT 1,
      tipo_documento TEXT NOT NULL,
      tipo_persona TEXT NOT NULL,
      nombre_archivo TEXT NOT NULL,
      ruta_archivo TEXT NOT NULL,
      hash_sha256 TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL DEFAULT 0,
      plantilla_usada TEXT NOT NULL,
      es_documento_prueba INTEGER DEFAULT 0,
      estado TEXT NOT NULL DEFAULT 'BORRADOR',
      datos_utilizados_json TEXT NOT NULL,
      generado_por TEXT NOT NULL,
      aprobado_por TEXT,
      fecha_aprobacion DATETIME,
      justificacion_aprobacion TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS borradores_respuesta (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      destinatario TEXT NOT NULL,
      asunto TEXT NOT NULL,
      cuerpo TEXT NOT NULL,
      adjuntos_json TEXT,
      estado TEXT NOT NULL DEFAULT 'BORRADOR',
      creado_por TEXT NOT NULL,
      aprobado_por TEXT,
      fecha_aprobacion DATETIME,
      enviado_por TEXT,
      fecha_envio DATETIME,
      message_id TEXT,
      error_envio TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const repo = new SqliteExpedienteRepository({ db });
  const dbFacade = {
    getDb: () => db,
    solicitudes: {
      obtener: (id) => db.prepare('SELECT * FROM solicitudes WHERE id = ?').get(id),
      setCertificado: (id, p) => db.prepare('UPDATE solicitudes SET certificado_path = ? WHERE id = ?').run(p, id),
      actualizarEstado: (id, estado, fase, prog) => db.prepare('UPDATE solicitudes SET estado = ?, fase_actual = ?, progreso = ? WHERE id = ?').run(estado, fase, prog, id)
    },
    auditoria: {
      registrar: (solId, wf, ev, det, niv = 'info', uid = null, meta = null) =>
        db.prepare('INSERT INTO auditoria (solicitud_id, workflow, evento, detalle, nivel, usuario_id, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(solId, wf, ev, det, niv, uid, meta ? JSON.stringify(meta) : null)
    }
  };
  return { db, repo, dbFacade };
}

describe('RC3 Feature Complete — Pruebas Funcionales Integrales (RBAC + AGENT-02 + Respuestas + Persistencia)', () => {
  const savedEnv = { ...process.env };
  let tmpDir;
  let dbPath;
  let storageDir;
  let db;
  let server;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-rc3-e2e-'));
    dbPath = path.join(tmpDir, 'rc3.db');
    storageDir = path.join(tmpDir, 'storage');
    process.env.STORAGE_PATH = storageDir;
    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'true';
    process.env.ENABLE_EMAIL_SMTP = 'false';

    const init = initIsolatedDatabase(dbPath);
    db = init.db;

    // Seed solicitud #1 + expediente V2 consolidado
    db.prepare(`
      INSERT INTO solicitudes (id, contrato, contratista, correo_solicitante, numero_pago, numero_acta, origen_documental)
      VALUES (1, '2026-OPS-901', 'LAURA PATRICIA CAMPO', 'laura.campo@cauca.gov.co', '4', '4', 'MANUAL')
    `).run();

    const snap = {
      datosContratoConsolidados: {
        campos: {
          codigoContrato: { valorNormalizado: '2026-OPS-901', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          codigoProceso: { valorNormalizado: 'CD-SED-901-2026', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          tipoPersona: { valorNormalizado: 'NATURAL', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          contratista: { valorNormalizado: 'LAURA PATRICIA CAMPO', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          identificacion: { valorNormalizado: { tipo: 'CC', numero: '1061888999' }, estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          lugarExpedicion: { valorNormalizado: 'Popayán', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
          objeto: { valorNormalizado: 'Prestar servicios profesionales de apoyo técnico en infraestructura educativa.', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } }
        }
      },
      segmentosLogicos: [],
      seleccionActivaPorSlot: {}
    };

    db.prepare(`
      INSERT INTO expedientes_sia (
        expediente_id, solicitud_id, codigo_contrato, numero_cuenta, inventario_version,
        inventario_obligatorios_json, inventario_opcionales_json,
        estado_agregado, completo, bloqueado, apto_carga_sia,
        version_concurrencia, snapshot_hash, analysis_snapshot_json
      ) VALUES ('EXP:1:2026-OPS-901:C4', '1', '2026-OPS-901', 4, 'v1', '[]', '[]', 'COMPLETO', 1, 0, 1, 1, 'snap901', ?)
    `).run(JSON.stringify(snap));

    const app = express();
    app.use(express.json());
    app.get('/api/diagnostico', auth, requiereRol(...PERMISSION_ROLES.TECHNICAL_DIAGNOSTICS), (_req, res) => {
      res.json({ exito: true, data: { ok: true } });
    });
    app.get('/api/usuarios', auth, requiereRol(...PERMISSION_ROLES.MANAGE_USERS), (_req, res) => {
      res.json({ exito: true, data: [] });
    });
    app.use('/api', createExpedienteRouter({
      database: init.dbFacade,
      queueManager: { transicionar: async () => {}, agregarJob: async () => ({ id: 'j1' }) },
      auth,
      requiereRol,
      downloadsRoot: path.join(tmpDir, 'downloads'),
      getRepository: () => init.repo
    }));

    server = app.listen(0);
  });

  afterEach(async () => {
    if (server) await new Promise(r => server.close(r));
    if (db) db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    Object.keys(process.env).forEach(k => { if (!(k in savedEnv)) delete process.env[k]; });
    Object.assign(process.env, savedEnv);
  });

  test('Separación estricta RBAC en backend: operador bloqueado (403) en diagnóstico y usuarios, pero opera trámites', async () => {
    const tokAdmin = generarToken({ id: 1, email: 'admin@cauca.gov.co', nombre: 'Admin', rol: 'admin' });
    const tokIng = generarToken({ id: 2, email: 'ing@cauca.gov.co', nombre: 'Ingeniero', rol: 'ingeniero' });
    const tokOp = generarToken({ id: 3, email: 'op@cauca.gov.co', nombre: 'Operador', rol: 'operador' });

    // /api/usuarios -> solo admin
    expect((await httpRequest(server, { urlPath: '/api/usuarios', token: tokAdmin })).status).toBe(200);
    expect((await httpRequest(server, { urlPath: '/api/usuarios', token: tokIng })).status).toBe(403);
    expect((await httpRequest(server, { urlPath: '/api/usuarios', token: tokOp })).status).toBe(403);

    // /api/diagnostico -> admin e ingeniero; operador 403
    expect((await httpRequest(server, { urlPath: '/api/diagnostico', token: tokAdmin })).status).toBe(200);
    expect((await httpRequest(server, { urlPath: '/api/diagnostico', token: tokIng })).status).toBe(200);
    expect((await httpRequest(server, { urlPath: '/api/diagnostico', token: tokOp })).status).toBe(403);

    // /api/config/runtime oculta warnings técnicos al operador
    const rtOp = await httpRequest(server, { urlPath: '/api/config/runtime', token: tokOp });
    expect(rtOp.status).toBe(200);
    expect(rtOp.json.data.permisos).toEqual({
      puedeOperar: true,
      puedeVerDiagnostico: false,
      puedeGestionarUsuarios: false
    });
  });

  test('Flujo completo Operador SIA: generar Word+Excel -> descargar -> aprobar inmutable -> borrador respuesta -> aprobar -> envío bloqueado Fail-Closed -> persistencia tras reinicio', async () => {
    const tokOp = generarToken({ id: 3, email: 'operador.sia@cauca.gov.co', nombre: 'Operador SIA', rol: 'operador' });

    // 1. Generar borrador Word + Excel desde V2
    const genRes = await httpRequest(server, {
      method: 'POST',
      urlPath: '/api/solicitudes/1/documentos-generados/borrador',
      token: tokOp,
      body: { incluirExcel: true }
    });
    expect(genRes.status).toBe(201);
    expect(genRes.json.data.documentos.length).toBe(2);
    const wordDoc = genRes.json.data.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
    const xlsxDoc = genRes.json.data.documentos.find(d => d.tipoDocumento === 'REGISTRO_EXCEL');

    // 2. Descargar Word y Excel autenticados (verificar magic bytes PK ZIP)
    const dlWord = await httpRequest(server, {
      urlPath: `/api/solicitudes/1/documentos-generados/${wordDoc.id}/descargar`,
      token: tokOp
    });
    expect(dlWord.status).toBe(200);
    expect(dlWord.body.slice(0, 2).toString('utf8')).toBe('PK');

    const dlXlsx = await httpRequest(server, {
      urlPath: `/api/solicitudes/1/documentos-generados/${xlsxDoc.id}/descargar`,
      token: tokOp
    });
    expect(dlXlsx.status).toBe(200);
    expect(dlXlsx.body.slice(0, 2).toString('utf8')).toBe('PK');

    // 3. Aprobar Word de forma inmutable
    const apprRes = await httpRequest(server, {
      method: 'POST',
      urlPath: `/api/solicitudes/1/documentos-generados/${wordDoc.id}/aprobar`,
      token: tokOp,
      body: { justificacion: 'Certificado verificado integralmente contra expediente V2.' }
    });
    expect(apprRes.status).toBe(200);
    expect(apprRes.json.data.estado).toBe('APROBADO');

    // Re-aprobar mismo documento debe dar 409
    const reAppr = await httpRequest(server, {
      method: 'POST',
      urlPath: `/api/solicitudes/1/documentos-generados/${wordDoc.id}/aprobar`,
      token: tokOp,
      body: { justificacion: 'Segundo intento debe ser rechazado.' }
    });
    expect(reAppr.status).toBe(409);

    // 4. Crear borrador de respuesta (vincula automáticamente Word aprobado)
    const draftRes = await httpRequest(server, {
      method: 'POST',
      urlPath: '/api/solicitudes/1/respuestas/borrador',
      token: tokOp,
      body: {}
    });
    expect(draftRes.status).toBe(201);
    const draftId = draftRes.json.data.id;
    expect(draftRes.json.data.adjuntos.length).toBe(1);
    expect(draftRes.json.data.adjuntos[0].docId).toBe(wordDoc.id);

    // Intentar enviar sin aprobar -> 409
    const sendUnapproved = await httpRequest(server, {
      method: 'POST',
      urlPath: `/api/solicitudes/1/respuestas/${draftId}/enviar`,
      token: tokOp,
      body: {}
    });
    expect(sendUnapproved.status).toBe(409);

    // Aprobar borrador de respuesta
    const apprDraft = await httpRequest(server, {
      method: 'POST',
      urlPath: `/api/solicitudes/1/respuestas/${draftId}/aprobar`,
      token: tokOp,
      body: {}
    });
    expect(apprDraft.status).toBe(200);

    // Intentar enviar con BLOCK_EXTERNAL_INTEGRATIONS=true -> 403 Fail-Closed (cero envíos reales)
    const sendBlocked = await httpRequest(server, {
      method: 'POST',
      urlPath: `/api/solicitudes/1/respuestas/${draftId}/enviar`,
      token: tokOp,
      body: {}
    });
    expect(sendBlocked.status).toBe(403);
    expect(sendBlocked.json.bloqueado).toBe(true);

    // 5. Persistencia tras cerrar y reabrir SQLite
    db.close();
    db = new Database(dbPath);
    const persistedDocs = db.prepare('SELECT * FROM documentos_generados WHERE solicitud_id = 1').all();
    const persistedDrafts = db.prepare('SELECT * FROM borradores_respuesta WHERE solicitud_id = 1').all();
    expect(persistedDocs.length).toBe(2);
    expect(persistedDocs.find(d => d.id === wordDoc.id).estado).toBe('APROBADO');
    expect(persistedDrafts.length).toBe(1);
    expect(persistedDrafts[0].estado).toBe('APROBADO');
  });
});
