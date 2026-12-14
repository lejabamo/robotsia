const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const {
  buildXoauth2Token,
  obtenerAccessTokenOAuth2,
  resetOAuth2Cache
} = require('../../services/email-service');
const { extraerDatosCorreoDeterminista, extraerDatosCorreo } = require('../../ai/extractor');
const { procesarCargaSIA } = require('../../workers/sia-worker');
const { SqliteExpedienteRepository } = require('../../v2/infrastructure/persistence/SqliteExpedienteRepository');

function makeFile(dir, name, content) {
  const full = path.join(dir, name);
  fs.writeFileSync(full, content);
  const hash = crypto.createHash('sha256').update(Buffer.from(content)).digest('hex');
  return { full, hash };
}

function seedAuthorizedExpediente(db, tmpDir, solicitudId = 88) {
  const repo = new SqliteExpedienteRepository({ db });
  const sup = makeFile(tmpDir, 'sup.pdf', '%PDF-1.4\nsupervisor\n%%EOF');
  const con = makeFile(tmpDir, 'con.pdf', '%PDF-1.4\ncontratista\n%%EOF');
  const pag = makeFile(tmpDir, 'pag.pdf', '%PDF-1.4\npago\n%%EOF');

  const expedienteId = `EXP:${solicitudId}:2026-OPS-088:C2`;
  const snapshot = {
    evaluacionEstado: {
      completitudFinal: { completo: true, bloqueado: false, motivosBloqueo: [] },
      aptitudCargaSia: { aptoTecnicoParaCarga: true, requiereAutorizacionHumana: true, motivosNoApto: [] },
      conflictosPendientes: [],
      integridadEvidencias: { ok: true, alertasSeguridad: 0, contradiccionesMateriales: 0 }
    },
    seleccionActivaPorSlot: {
      'INFORME_SUPERVISOR::CUENTA_2': {
        tipoDocumental: 'INFORME_SUPERVISOR',
        estadoSlot: 'PERTINENT_OK',
        activo: { hashFisico: sup.hash, storageLocator: sup.full, segmentId: 'seg-1' }
      },
      'INFORME_CONTRATISTA::CUENTA_2': {
        tipoDocumental: 'INFORME_CONTRATISTA',
        estadoSlot: 'PERTINENT_OK',
        activo: { hashFisico: con.hash, storageLocator: con.full, segmentId: 'seg-2' }
      },
      'COMPROBANTE_EGRESO::CUENTA_2': {
        tipoDocumental: 'COMPROBANTE_EGRESO',
        estadoSlot: 'PERTINENT_OK',
        activo: { hashFisico: pag.hash, storageLocator: pag.full, segmentId: 'seg-3' }
      }
    }
  };

  db.prepare(`
    INSERT INTO expedientes_sia (
      expediente_id, solicitud_id, codigo_contrato, numero_cuenta, inventario_version,
      inventario_obligatorios_json, inventario_opcionales_json,
      estado_agregado, completo, bloqueado, apto_carga_sia,
      version_concurrencia, snapshot_hash, analysis_snapshot_json
    ) VALUES (?, ?, ?, ?, 'v1', '["INFORME_SUPERVISOR","INFORME_CONTRATISTA","COMPROBANTE_EGRESO"]', '[]', 'COMPLETO', 1, 0, 1, 1, 'snap-hash-88', ?)
  `).run(expedienteId, String(solicitudId), '2026-OPS-088', 2, JSON.stringify(snapshot));

  repo.registrarDecisionHumana({
    decisionId: 'DEC-AUTH-88',
    expedienteId,
    tipoDecision: 'AUTORIZACION_CARGA_SIA',
    responsable: 'operador@cauca.gov.co',
    fechaDecision: new Date().toISOString(),
    motivo: 'Autorización explícita de prueba',
    evidencia: { snapshotHash: 'snap-hash-88' },
    versionAfectada: 1,
    objetivoSlotOConflicto: 'CARGA_SIA',
    resolucion: { autorizado: true }
  });

  return { repo, expedienteId };
}

describe('RC3 Bloque 4 — SIA Observa (protección de escrituras ambiguas) y Correo Institucional (OAuth2 + White-Box)', () => {
  const savedEnv = { ...process.env };
  let tmpDir;
  let db;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-b4-test-'));
    db = new Database(':memory:');
    resetOAuth2Cache();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    Object.keys(process.env).forEach(k => {
      if (!(k in savedEnv)) delete process.env[k];
    });
    Object.assign(process.env, savedEnv);
  });

  test('OAuth2/XOAUTH2: construye token SASL RFC 7628 y renueva/cachea access_token agnóstico de proveedor', async () => {
    const xoauth = buildXoauth2Token('infraestructura.sise@cauca.gov.co', 'tok_abc123');
    const decoded = Buffer.from(xoauth, 'base64').toString('utf8');
    expect(decoded).toBe('user=infraestructura.sise@cauca.gov.co\x01auth=Bearer tok_abc123\x01\x01');

    process.env.EMAIL_OAUTH2_TOKEN_URL = 'https://auth.example.org/oauth2/token';
    process.env.EMAIL_OAUTH2_CLIENT_ID = 'client-123';
    process.env.EMAIL_OAUTH2_CLIENT_SECRET = 'secret-xyz';
    process.env.EMAIL_OAUTH2_REFRESH_TOKEN = 'refresh-456';
    process.env.EMAIL_OAUTH2_SCOPE = 'https://outlook.office365.com/IMAP.AccessAsUser.All';

    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'fresh_token_001', expires_in: 3600 })
      };
    };

    const t1 = await obtenerAccessTokenOAuth2({ fetchFn: mockFetch });
    const t2 = await obtenerAccessTokenOAuth2({ fetchFn: mockFetch });
    expect(t1).toBe('fresh_token_001');
    expect(t2).toBe('fresh_token_001');
    expect(fetchCalls).toBe(1); // Cacheado sin re-solicitar
  });

  test('White-Box extraerDatosCorreoDeterminista extrae contrato/cuenta claros y marca correos ambiguos', async () => {
    const claro = await extraerDatosCorreo(
      'Solicitud certificado SIA Observa contrato 2026-OPS-010 cuenta 3',
      'Contratista: Carlos Alberto Muñoz\nSolicito certificado SIA para el pago No. 3, acta 3.',
      'carlos.munoz@cauca.gov.co'
    );
    expect(claro.contrato).toBe('2026-OPS-010');
    expect(claro.numeroPago).toBe('3');
    expect(claro.numeroActa).toBe('3');
    expect(claro.contratista).toBe('Carlos Alberto Muñoz');
    expect(claro.ambiguo).toBe(false);
    expect(claro.metodo).toBe('WHITE_BOX_DETERMINISTA');

    const ambiguo = extraerDatosCorreoDeterminista(
      'Solicitud urgente certificado',
      'Adjunto soportes de los contratos 2026-OPS-010 y 2026-OPS-011',
      'usuario@cauca.gov.co'
    );
    expect(ambiguo.ambiguo).toBe(true);
    expect(ambiguo.motivosAmbiguedad.some(m => m.startsWith('MULTIPLE_CONTRACTS_IN_EMAIL'))).toBe(true);
  });

  test('SIA worker: ante error ambiguo/timeout tras escritura remota NO reintenta y bloquea intentos posteriores hasta verificación', async () => {
    const { repo, expedienteId } = seedAuthorizedExpediente(db, tmpDir, 88);
    const transitions = [];
    const audits = [];
    let uploadCalls = 0;

    const mockDeps = {
      expedienteRepository: repo,
      downloadsRoot: tmpDir,
      solicitudes: { obtener: () => ({ id: 88, contrato: '2026-OPS-088', numero_pago: '2' }) },
      auditoria: { registrar: (...args) => audits.push(args) },
      transicionar: async (_id, estado) => transitions.push(estado),
      cargarDocumentosSIA: async () => {
        uploadCalls++;
        const err = new Error('Timeout waiting for SIA confirmation after submit');
        err.outcomeAmbiguous = true;
        err.code = 'SIA_UPLOAD_OUTCOME_AMBIGUOUS';
        throw err;
      }
    };

    const res1 = await procesarCargaSIA({
      data: { solicitudId: 88, contrato: '2026-OPS-088', expedienteId, numeroCuentaSolicitada: 2, versionConcurrencia: 1 }
    }, mockDeps);

    expect(res1.exito).toBe(false);
    expect(res1.bloqueado).toBe(true);
    expect(res1.resultadoAmbiguo).toBe(true);
    expect(res1.estadoOperacional).toBe('UPLOAD_OUTCOME_AMBIGUOUS_VERIFY_BEFORE_RETRY');
    expect(uploadCalls).toBe(1);
    expect(audits.some(a => a[2] === 'SIA_UPLOAD_OUTCOME_AMBIGUOUS')).toBe(true);

    // Segundo intento: el Gate DEBE bloquear sin invocar cargarDocumentosSIA nuevamente
    const res2 = await procesarCargaSIA({
      data: { solicitudId: 88, contrato: '2026-OPS-088', expedienteId, numeroCuentaSolicitada: 2, versionConcurrencia: 1 }
    }, mockDeps);

    expect(res2.exito).toBe(false);
    expect(res2.bloqueado).toBe(true);
    expect(uploadCalls).toBe(1); // Cero reintentos ciegos
    expect(res2.motivosBloqueo[0]).toContain('SIA_PREVIOUS_UPLOAD_AMBIGUOUS_VERIFY_BEFORE_RETRY');
  });

  test('SIA worker: modo DRY_RUN jamás marca carga_completada', async () => {
    const { repo, expedienteId } = seedAuthorizedExpediente(db, tmpDir, 89);
    const transitions = [];
    const mockDeps = {
      expedienteRepository: repo,
      downloadsRoot: tmpDir,
      solicitudes: { obtener: () => ({ id: 89, contrato: '2026-OPS-088', numero_pago: '2' }) },
      auditoria: { registrar: () => {} },
      transicionar: async (_id, estado) => transitions.push(estado),
      cargarDocumentosSIA: async () => ({
        exito: false,
        dryRun: true,
        navegacionExitosa: true,
        documentosCargados: 0,
        totalDocumentos: 4,
        screenshots: ['sia_dry_run.png']
      })
    };

    const res = await procesarCargaSIA({
      data: { solicitudId: 89, contrato: '2026-OPS-088', expedienteId, numeroCuentaSolicitada: 2, versionConcurrencia: 1 }
    }, mockDeps);

    expect(res.exito).toBe(false);
    expect(res.dryRun).toBe(true);
    expect(transitions).not.toContain('carga_completada');
    expect(transitions).toContain('integracion_deshabilitada');
  });
});
