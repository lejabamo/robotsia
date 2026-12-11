const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

const { parseMultipartBuffer, sanitizeUploadedPdfName } = require('../../utils/multipart-pdf');
const { normalizeUtcTimestamp, formatBogotaDateTime } = require('../../utils/time');
const {
  extractCanonicalCoveragePct,
  resolveEffectiveBlockedStage,
  normalizeSolicitudRecord,
  normalizeAuditoriaRecord
} = require('../../utils/expediente-view-helpers');
const { procesarValidacionPdf } = require('../../workers/pdf-worker');
const { procesarCargaSIA } = require('../../workers/sia-worker');
const { procesarDescargaSecop } = require('../../workers/secop-worker');
const { SqliteExpedienteRepository } = require('../../v2/infrastructure/persistence/SqliteExpedienteRepository');
const { createExpedienteRouter } = require('../../api/routes/expediente-routes');
const { requiereRol } = require('../../api/middleware/auth');
const {
  RuleBasedDocumentClassifier,
  extractPagesFromPdfBuffer
} = require('../../v2/infrastructure/classification/RuleBasedDocumentClassifier');

function writeSyntheticPdf(dirPath, fileName, textPayload) {
  const fullPath = path.join(dirPath, fileName);
  const body = `%PDF-1.4\n%%TEXT_START%%\n${textPayload}\n%%TEXT_END%%\n%%EOF\n`;
  fs.writeFileSync(fullPath, body, 'utf8');
  return fullPath;
}

async function syntheticPdfParser(buffer, opts = {}) {
  const raw = buffer.toString('utf8');
  const m = raw.match(/%%TEXT_START%%\n([\s\S]*?)\n%%TEXT_END%%/);
  const text = m ? m[1] : '';
  if (opts && typeof opts.pagerender === 'function') {
    await opts.pagerender({
      getTextContent: async () => ({
        items: [{ str: text, transform: [1, 0, 0, 1, 0, 700] }]
      })
    });
  }
  return { numpages: 1, text };
}

function buildMultipartBody(boundary, files) {
  const parts = [];
  for (const f of files) {
    parts.push(Buffer.from(
      `--${boundary}\r\n`
      + `Content-Disposition: form-data; name="documentos"; filename="${f.name}"\r\n`
      + `Content-Type: application/pdf\r\n\r\n`
    ));
    parts.push(Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf8'));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

function httpRequest(port, { method = 'GET', reqPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch (_e) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function writeCompleteWithConflict(dirPath, contrato = '6100-2026', cuenta = 5) {
  fs.mkdirSync(dirPath, { recursive: true });
  writeSyntheticPdf(dirPath, '01_clausulado.pdf', [
    `CLAUSULADO COMPLEMENTARIO AL CONTRATO DE PRESTACIÓN DE SERVICIOS ELECTRÓNICO No. ${contrato}`,
    'N°. DE PROCESO DC-SED-CD-610-2026',
    'CONTRATANTE DEPARTAMENTO DEMO',
    'CONTRATISTA CARLOS ANDRES RAMIREZ SOLIS',
    'DOCUMENTO DE IDENTIDAD C.C No. 1.077.221.300 expedida en Popayán (Cauca)',
    'OBJETO PRESTAR SERVICIOS PROFESIONALES DE APOYO ADMINISTRATIVO EN SEDES EDUCATIVAS.',
    'VALOR VEINTE MILLONES ($20.000.000)'
  ].join('\n'));
  writeSyntheticPdf(dirPath, '02_acta_inicio.pdf', [
    'FORMATO Código: F0S-01-GJ Versión: 02 ACTA DE INICIO',
    `No. DE CONTRATO ${contrato}`,
    'No. PROCESO DC-SED-CD-610-2026',
    'CONTRATISTA CARLOS ANDRES RAMIREZ SOLIS',
    'PLAZO DEL CONTRATO seis (06) meses.',
    'OBJETO PRESTAR SERVICIOS PROFESIONALES DE APOYO ADMINISTRATIVO EN SEDES EDUCATIVAS.',
    'En Ciudad Demo, a los veintitrés (23) días del mes de enero de 2026, se reunieron: CARLOS ANDRES RAMIREZ SOLIS, identificado con cédula de ciudadanía No. 1.077.221.300 expedida en Popayán (Cauca), como contratista.'
  ].join('\n'));
  writeSyntheticPdf(dirPath, '03_sup_v1.pdf', [
    'INFORME RECIBIDO A SATISFACCIÓN DEL SUPERVISOR Y/O INTERVENTOR PARA PAGO DE HONORARIOS',
    'Código: GC-F05 Versión: 05',
    'TIPO DE INFORME No. DE CONTRATO PERIODO DEL INFORME DESDE HASTA',
    `PARCIAL X FINAL ${contrato} 23/05/2026 22/06/2026`,
    `PAGO No. ${cuenta}`,
    'Variante 1'
  ].join('\n'));
  writeSyntheticPdf(dirPath, '04_sup_v2.pdf', [
    'INFORME RECIBIDO A SATISFACCIÓN DEL SUPERVISOR Y/O INTERVENTOR PARA PAGO DE HONORARIOS',
    'Código: GC-F05 Versión: 05',
    'TIPO DE INFORME No. DE CONTRATO PERIODO DEL INFORME DESDE HASTA',
    `PARCIAL X FINAL ${contrato} 23/05/2026 22/06/2026`,
    `PAGO No. ${cuenta}`,
    'Variante 2 firmada'
  ].join('\n'));
  writeSyntheticPdf(dirPath, '05_contratista.pdf', [
    'INFORME DE CONTRATISTA PARA PAGO DE HONORARIOS',
    'Código: GC-F04 Versión: 08',
    `No. DE CONTRATO ${contrato}`,
    'PERIODO DEL INFORME DESDE 23/05/2026 HASTA 22/06/2026',
    `PAGO No. ${cuenta}`
  ].join('\n'));
  writeSyntheticPdf(dirPath, '06_ce.pdf', [
    'ENTIDAD TERRITORIAL',
    'COMPROBANTE DE EGRESO Nº 9901',
    'Fecha: 02/07/2026',
    `Contrato No. ${contrato}`,
    `Concepto: ACTA PARCIAL # ${cuenta}`,
    'Beneficiario: CARLOS ANDRES RAMIREZ SOLIS Cuenta de Ahorros BANCO DEMO'
  ].join('\n'));
}

describe('RobotSIA 2.1 RC1 — Gestión Documental Interactiva, Resolución Humana y Seguridad', () => {
  let tempRoot;
  let dbPath;
  let downloadsRoot;
  let repo;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-rc1-'));
    dbPath = path.join(tempRoot, 'rc1.db');
    downloadsRoot = path.join(tempRoot, 'downloads');
    fs.mkdirSync(downloadsRoot, { recursive: true });
    repo = new SqliteExpedienteRepository({ dbPath });
  });

  afterEach(() => {
    if (repo) {
      try { repo.close(); } catch (_e) {}
      repo = null;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('01. multipart-pdf valida %PDF-, límites de tamaño y sanitiza path traversal', () => {
    expect(sanitizeUploadedPdfName('../../etc/passwd.pdf')).toBe('passwd.pdf');

    const boundary = '----TestBoundary123';
    const validBody = buildMultipartBody(boundary, [
      { name: 'doc1.pdf', content: '%PDF-1.4\nhello\n%%EOF' },
      { name: 'doc2.pdf', content: '%PDF-1.4\nworld\n%%EOF' }
    ]);
    const parsed = parseMultipartBuffer(validBody, boundary);
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    const nonPdfBody = buildMultipartBody(boundary, [
      { name: 'fake.pdf', content: 'NOT_A_PDF' }
    ]);
    expect(() => parseMultipartBuffer(nonPdfBody, boundary)).toThrow(/no es un PDF válido/);

    const oversizeBody = buildMultipartBody(boundary, [
      { name: 'big.pdf', content: `%PDF-1.4\n${'A'.repeat(2048)}` }
    ]);
    expect(() => parseMultipartBuffer(oversizeBody, boundary, { maxFileBytes: 512 })).toThrow(/excede el límite/);
  });

  test('02. Resolución humana justificada resuelve conflicto en reanálisis V2 y se reabre si llega una 3ra variante nueva', async () => {
    const solDir = path.join(downloadsRoot, 'sol_10_6100-2026_c5');
    writeCompleteWithConflict(solDir, '6100-2026', 5);

    const v1Store = {
      10: { id: 10, contrato: '6100-2026', numero_pago: '5', estado: 'pendiente_aprobacion' }
    };
    const v1Deps = {
      solicitudes: { obtener: id => v1Store[id] || null },
      auditoria: { registrar: jest.fn() },
      transicionar: jest.fn(async (id, st) => { v1Store[id].estado = st; }),
      downloadsRoot,
      expedienteRepository: repo,
      pdfParseFn: syntheticPdfParser
    };

    // Análisis 1: conflicto bloqueante en INFORME_SUPERVISOR::CUENTA_5
    const r1 = await procesarValidacionPdf(
      { data: { solicitudId: 10, contrato: '6100-2026', detenerTrasAnalisis: true } },
      v1Deps
    );
    expect(r1.bloqueado).toBe(true);
    expect(r1.motivosBloqueo).toContain('VERSION_CONFLICT_REQUIRES_REVIEW:INFORME_SUPERVISOR::CUENTA_5');

    // Registrar resolución humana válida en el repositorio V2
    const p1 = await repo.obtenerAnalisisPorExpedienteId(r1.expedienteId);
    const slotConf = p1.analysisSnapshot.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_5'];
    expect(slotConf.candidatos).toHaveLength(2);
    const chosen = slotConf.candidatos[1];

    repo.registrarDecisionHumana({
      decisionId: 'RES-TEST-10',
      expedienteId: r1.expedienteId,
      tipoDecision: 'RESOLUCION_CONFLICTO_VERSION',
      responsable: 'supervisor@entidad.local',
      fechaDecision: new Date().toISOString(),
      motivo: 'Se selecciona versión 2 con firma completa verificada',
      evidencia: { origen: 'test' },
      versionAfectada: r1.versionConcurrencia,
      objetivoSlotOConflicto: 'INFORME_SUPERVISOR::CUENTA_5',
      resolucion: {
        hashSeleccionado: chosen.hashFisico,
        hashesEvaluados: slotConf.candidatos.map(c => c.hashFisico).sort()
      }
    });

    // Análisis 2: el conflicto queda resuelto por dominio V2 -> expediente completo y apto técnico
    const r2 = await procesarValidacionPdf(
      { data: { solicitudId: 10, contrato: '6100-2026', detenerTrasAnalisis: true } },
      v1Deps
    );
    expect(r2.exito).toBe(true);
    expect(r2.bloqueado).toBe(false);
    expect(r2.evaluacionEstado.completitudFinal.completo).toBe(true);
    expect(r2.evaluacionEstado.aptitudCargaSia.aptoTecnicoParaCarga).toBe(true);

    const p2 = await repo.obtenerAnalisisPorExpedienteId(r1.expedienteId);
    expect(p2.analysisSnapshot.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_5'].estadoSlot).toBe('HUMAN_RESOLVED_OK');
    expect(p2.anomaliasYConflictos.some(a => a.categoria === 'VERSION_CONFLICT' && a.estado === 'RESUELTA')).toBe(true);

    // Análisis 3 (Fail-Closed): llega una 3ra variante nueva -> la decisión anterior NO la cubre -> conflicto SE REABRE
    writeSyntheticPdf(solDir, '07_sup_v3.pdf', [
      'INFORME RECIBIDO A SATISFACCIÓN DEL SUPERVISOR Y/O INTERVENTOR PARA PAGO DE HONORARIOS',
      'Código: GC-F05 Versión: 05',
      'TIPO DE INFORME No. DE CONTRATO PERIODO DEL INFORME DESDE HASTA',
      'PARCIAL X FINAL 6100-2026 23/05/2026 22/06/2026',
      'PAGO No. 5',
      'Variante 3 inesperada'
    ].join('\n'));
    const r3 = await procesarValidacionPdf(
      { data: { solicitudId: 10, contrato: '6100-2026', detenerTrasAnalisis: true } },
      v1Deps
    );
    expect(r3.bloqueado).toBe(true);
    expect(r3.motivosBloqueo).toContain('VERSION_CONFLICT_REQUIRES_REVIEW:INFORME_SUPERVISOR::CUENTA_5');
  });

  test('03. API interactiva protege roles (visor 403), aísla PDFs entre solicitudes y bloquea autorización SIA si hay conflictos (409)', async () => {
    const store = {
      11: { id: 11, contrato: '6100-2026', contratista: 'Demo A', numero_pago: '5', origen_documental: 'MANUAL', estado: 'pendiente_aprobacion', fase_actual: 'recepcion', progreso: 5 },
      12: { id: 12, contrato: '6200-2026', contratista: 'Demo B', numero_pago: '1', origen_documental: 'MANUAL', estado: 'pendiente_aprobacion', fase_actual: 'recepcion', progreso: 5 }
    };
    const fakeAuth = (req, res, next) => {
      const role = req.headers['x-test-role'] || 'admin';
      req.user = { id: 1, email: `${role}@demo.local`, nombre: role, rol: role };
      next();
    };
    const addedJobs = [];
    const router = createExpedienteRouter({
      database: {
        solicitudes: {
          obtener: id => store[id] || null,
          actualizarEstado: (id, st, fase, prog) => {
            if (store[id]) { store[id].estado = st; store[id].fase_actual = fase; store[id].progreso = prog; }
          }
        },
        auditoria: { registrar: jest.fn() }
      },
      queueManager: {
        transicionar: jest.fn(async (id, st) => { if (store[id]) store[id].estado = st; }),
        agregarJob: jest.fn(async (q, data) => { addedJobs.push({ q, data }); return { id: `job-${addedJobs.length}` }; })
      },
      auth: fakeAuth,
      requiereRol,
      downloadsRoot,
      getRepository: () => repo
    });

    const app = express();
    app.use(express.json());
    app.use('/api', router);
    const server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;

    try {
      // Preparar conflicto en solicitud 11 y analizar
      const dir11 = path.join(downloadsRoot, 'sol_11_6100-2026_c5');
      writeCompleteWithConflict(dir11, '6100-2026', 5);
      await procesarValidacionPdf(
        { data: { solicitudId: 11, contrato: '6100-2026', detenerTrasAnalisis: true } },
        {
          solicitudes: { obtener: id => store[id] },
          auditoria: { registrar: jest.fn() },
          transicionar: jest.fn(async (id, st) => { store[id].estado = st; }),
          downloadsRoot,
          expedienteRepository: repo,
          pdfParseFn: syntheticPdfParser
        }
      );

      // Visor puede leer expediente (200) pero NO autorizar ni analizar (403)
      const expVisor = await httpRequest(port, { reqPath: '/api/solicitudes/11/expediente', headers: { 'x-test-role': 'visor' } });
      expect(expVisor.status).toBe(200);
      expect(expVisor.json.data.conflictosPendientes).toHaveLength(1);

      const authVisor = await httpRequest(port, {
        method: 'POST',
        reqPath: '/api/solicitudes/11/autorizar-sia',
        headers: { 'x-test-role': 'visor', 'content-type': 'application/json' },
        body: JSON.stringify({ motivo: 'Intento sin permisos de rol' })
      });
      expect(authVisor.status).toBe(403);

      // Supervisor NO puede eludir controles V2 para autorizar SIA mientras hay conflicto (409)
      const authBlocked = await httpRequest(port, {
        method: 'POST',
        reqPath: '/api/solicitudes/11/autorizar-sia',
        headers: { 'x-test-role': 'supervisor', 'content-type': 'application/json' },
        body: JSON.stringify({ motivo: 'Intento de autorización con conflicto abierto' })
      });
      expect(authBlocked.status).toBe(409);
      expect(authBlocked.json.motivosBloqueo).toContain('VERSION_CONFLICT_REQUIRES_REVIEW:INFORME_SUPERVISOR::CUENTA_5');

      // Aislamiento entre solicitudes: solicitud 12 NO puede ver un PDF perteneciente a solicitud 11 (404)
      const hash11 = expVisor.json.data.inventarioFisico[0].hashFisico;
      const pdfOk11 = await httpRequest(port, { reqPath: `/api/solicitudes/11/documentos/${hash11}/ver`, headers: { 'x-test-role': 'visor' } });
      expect(pdfOk11.status).toBe(200);
      expect(pdfOk11.headers['content-type']).toBe('application/pdf');

      const pdfCrossDenied = await httpRequest(port, { reqPath: `/api/solicitudes/12/documentos/${hash11}/ver`, headers: { 'x-test-role': 'admin' } });
      expect(pdfCrossDenied.status).toBe(404);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('04. Integración externa deshabilitada detiene sia-worker limpiamente (0 reintentos, 0 carga falsa)', async () => {
    const dir = path.join(downloadsRoot, 'sol_20_6300-2026_c5');
    fs.mkdirSync(dir, { recursive: true });
    writeSyntheticPdf(dir, 'c.pdf', 'CLAUSULADO COMPLEMENTARIO AL CONTRATO DE PRESTACIÓN DE SERVICIOS ELECTRÓNICO No. 6300-2026\nN°. DE PROCESO DC-SED-CD-630-2026\nCONTRATISTA ANA MARIA GOMEZ\nDOCUMENTO DE IDENTIDAD C.C No. 1.055.331.220 expedida en Popayán (Cauca)\nOBJETO PRESTAR SERVICIOS PROFESIONALES DE APOYO EN INFRAESTRUCTURA.');
    writeSyntheticPdf(dir, 'a.pdf', 'FORMATO Código: F0S-01-GJ Versión: 02 ACTA DE INICIO\nNo. DE CONTRATO 6300-2026\nNo. PROCESO DC-SED-CD-630-2026\nCONTRATISTA ANA MARIA GOMEZ\nPLAZO DEL CONTRATO seis (06) meses.\nEn Popayán, a los veintitrés (23) días del mes de enero de 2026, ANA MARIA GOMEZ C.C 1.055.331.220');
    writeSyntheticPdf(dir, 's.pdf', 'INFORME RECIBIDO A SATISFACCIÓN DEL SUPERVISOR Y/O INTERVENTOR PARA PAGO DE HONORARIOS\nCódigo: GC-F05 Versión: 05\nTIPO DE INFORME No. DE CONTRATO PERIODO DEL INFORME DESDE HASTA\nPARCIAL X FINAL 6300-2026 23/05/2026 22/06/2026\nPAGO No. 5');
    writeSyntheticPdf(dir, 'i.pdf', 'INFORME DE CONTRATISTA PARA PAGO DE HONORARIOS\nCódigo: GC-F04 Versión: 08\nNo. DE CONTRATO 6300-2026\nPERIODO DEL INFORME DESDE 23/05/2026 HASTA 22/06/2026\nPAGO No. 5');
    writeSyntheticPdf(dir, 'e.pdf', 'COMPROBANTE DE EGRESO Nº 5501\nFecha: 02/07/2026\nContrato No. 6300-2026\nConcepto: ACTA PARCIAL # 5');

    const store = { 20: { id: 20, contrato: '6300-2026', numero_pago: '5', estado: 'pendiente_aprobacion' } };
    const transitions = [];
    const deps = {
      solicitudes: { obtener: id => store[id] },
      auditoria: { registrar: jest.fn() },
      transicionar: jest.fn(async (id, st) => { store[id].estado = st; transitions.push(st); }),
      downloadsRoot,
      expedienteRepository: repo,
      pdfParseFn: syntheticPdfParser
    };

    const pRes = await procesarValidacionPdf({ data: { solicitudId: 20, contrato: '6300-2026', detenerTrasAnalisis: true } }, deps);
    expect(pRes.exito).toBe(true);

    repo.registrarDecisionHumana({
      decisionId: 'AUTH-20',
      expedienteId: pRes.expedienteId,
      tipoDecision: 'AUTORIZACION_CARGA_SIA',
      responsable: 'admin@demo.local',
      fechaDecision: new Date().toISOString(),
      motivo: 'Autorización válida de prueba',
      evidencia: { ok: true },
      versionAfectada: pRes.versionConcurrencia,
      objetivoSlotOConflicto: 'SIA_UPLOAD',
      resolucion: { autorizado: true }
    });

    const prevBlock = process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'true';
    try {
      const sRes = await procesarCargaSIA(
        { data: { solicitudId: 20, contrato: '6300-2026', expedienteId: pRes.expedienteId, versionConcurrencia: pRes.versionConcurrencia } },
        deps
      );
      expect(sRes.exito).toBe(false);
      expect(sRes.integracionDeshabilitada).toBe(true);
      expect(sRes.faseBloqueo).toBe('carga_sia');
      expect(sRes.progresoBloqueo).toBe(55);
      expect(transitions).toContain('integracion_deshabilitada');
      expect(deps.transicionar).toHaveBeenCalledWith(
        20,
        'integracion_deshabilitada',
        null,
        { faseOverride: 'carga_sia', progresoOverride: 55 }
      );
    } finally {
      if (prevBlock === undefined) delete process.env.BLOCK_EXTERNAL_INTEGRATIONS;
      else process.env.BLOCK_EXTERNAL_INTEGRATIONS = prevBlock;
    }
  });

  test('05. RC1-BUG-001: extracción determinista con Buffer subvista (byteOffset > 0), diferenciación EXTRACTION_ERROR vs NEEDS_OCR y clasificación genérica de INFORME DEL SUPERVISOR', async () => {
    // 5a. Construir PDF real mínimo (< 4 KB) alojado dentro de un slab de 8192 bytes con byteOffset > 0
    const buildMinimalRealPdf = (line) => {
      const streamBody = `BT /F1 12 Tf 40 720 Td (${line}) Tj ET`;
      const objects = [
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
        `4 0 obj << /Length ${Buffer.byteLength(streamBody, 'latin1')} >> stream\n${streamBody}\nendstream endobj\n`,
        '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n'
      ];
      let pdf = '%PDF-1.4\n';
      const offsets = [0];
      for (const obj of objects) {
        offsets.push(Buffer.byteLength(pdf, 'latin1'));
        pdf += obj;
      }
      const xrefOffset = Buffer.byteLength(pdf, 'latin1');
      pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i < offsets.length; i++) {
        pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      }
      pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
      return Buffer.from(pdf, 'latin1');
    };

    const rawPdf = buildMinimalRealPdf('INFORME DEL SUPERVISOR Contrato No. 9100-2026 Pago No. 2');
    const slab = Buffer.alloc(8192, 0x58); // Simula el Buffer pool de 8 KB de Node.js con datos previos
    rawPdf.copy(slab, 2400);
    const pooledSubarray = slab.subarray(2400, 2400 + rawPdf.length);
    expect(pooledSubarray.byteOffset).toBe(2400);
    expect(pooledSubarray.buffer.byteLength).toBe(8192);

    const extracted = await extractPagesFromPdfBuffer(pooledSubarray);
    expect(extracted.numpages).toBe(1);
    expect(extracted.pages[0].text).toContain('INFORME DEL SUPERVISOR');

    // 5b. Diferenciar estrictamente EXTRACTION_ERROR vs NEEDS_OCR vs evidencia insuficiente vs desconocido
    const classifier = new RuleBasedDocumentClassifier();
    const errCls = classifier.classify({ pages: [], extractionError: 'FormatError: bad XRef entry' });
    expect(errCls.extractionStatus).toBe('EXTRACTION_ERROR');
    expect(errCls.tipoDocumental).toBe('DESCONOCIDO');
    expect(errCls.warnings).toContain('PDF_TEXT_EXTRACTION_ERROR');
    expect(errCls.warnings).not.toContain('NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR');

    const ocrCls = classifier.classify({ pages: [{ pageNumber: 1, text: '' }] });
    expect(ocrCls.extractionStatus).toBe('NEEDS_OCR');
    expect(ocrCls.tipoDocumental).toBe('INDETERMINADO_SIN_TEXTO');

    const unknownCls = classifier.classify({ pages: [{ pageNumber: 1, text: 'Documento administrativo genérico sin encabezados del catálogo SIA.' }] });
    expect(unknownCls.tipoDocumental).toBe('DESCONOCIDO');
    expect(unknownCls.warnings).toContain('UNKNOWN_DOCUMENT_TYPE_WITH_NATIVE_TEXT');

    // 5c. Formato genérico de INFORME DEL SUPERVISOR que menciona "Cuenta de cobro No. 2" y "el informe del contratista" en prosa NO se confunde ni se invalida
    const supGenericText = [
      'INFORME DEL SUPERVISOR',
      'Contrato No. 9100-2026. Cuenta de cobro No. 2. Pago No. 2.',
      'Periodo de la cuenta: del 01/11/2026 al 30/11/2026.',
      'Informe de supervision No. 2. Version 1.',
      'El supervisor certifica el cumplimiento de las obligaciones contractuales durante el periodo indicado.',
      'Se reviso el informe del contratista de la cuenta de cobro No. 2.'
    ].join('\n');
    const supCls = classifier.classify({ pages: [{ pageNumber: 1, text: supGenericText }] });
    expect(supCls.tipoDocumental).toBe('INFORME_SUPERVISOR');
    expect(supCls.extractionStatus).toBe('SUCCESS');

    const conGenericText = [
      'INFORME DEL CONTRATISTA',
      'Contrato No. 9100-2026. Cuenta de cobro No. 2. Pago No. 2.',
      'Informe de actividades No. 2 presentado por el contratista.'
    ].join('\n');
    const conCls = classifier.classify({ pages: [{ pageNumber: 1, text: conGenericText }] });
    expect(conCls.tipoDocumental).toBe('INFORME_CONTRATISTA');
    expect(conCls.extractionStatus).toBe('SUCCESS');
  });

  test('06. SAF-02-R1 Obs. 1 — Horarios UTC explícitos, America/Bogota consistente y cero doble conversión', () => {
    const sqliteAuditTs = '2026-12-11 20:34:03';
    const isoDecisionTs = '2026-12-11T20:34:03.428Z';

    const normAudit = normalizeUtcTimestamp(sqliteAuditTs);
    const normDecision = normalizeUtcTimestamp(isoDecisionTs);

    expect(normAudit).toBe('2026-12-11T20:34:03Z');
    expect(normDecision).toBe(isoDecisionTs);

    // Idempotencia: aplicar normalizeUtcTimestamp varias veces no produce doble conversión
    expect(normalizeUtcTimestamp(normAudit)).toBe('2026-12-11T20:34:03Z');
    expect(normalizeUtcTimestamp('2026-12-11T15:34:03-05:00')).toBe('2026-12-11T15:34:03-05:00');

    // Mismo instante en auditoría SQLite y decisión V2 se renderiza idéntico en America/Bogota
    const bogotaAudit = formatBogotaDateTime(sqliteAuditTs);
    const bogotaDecision = formatBogotaDateTime(isoDecisionTs);
    expect(bogotaAudit).toBe(bogotaDecision);
    expect(bogotaAudit).toContain('15:34:03');

    // Registro de auditoría normalizado preserva el instante sin mutar BD
    const normalizedRow = normalizeAuditoriaRecord({ id: 1, timestamp: sqliteAuditTs, evento: 'AUTORIZACION_CARGA_SIA_REGISTRADA' });
    expect(normalizedRow.timestamp).toBe('2026-12-11T20:34:03Z');
  });

  test('07. SAF-02-R1 Obs. 2 — Cobertura canónica V2 distingue 100%, 0% y Sin analizar (null)', () => {
    // Caso real SAF-02-R1: resumen_json sin porcentajeCoberturaPorTipo, pero completitud_json con 100%
    const pct100 = extractCanonicalCoveragePct({
      completitudJson: JSON.stringify({ coberturaRequisitos: { porcentajeCoberturaPorTipo: 100 } }),
      resumenJson: JSON.stringify({ conflictosVersion: 0, pendientesOcr: 0 })
    });
    expect(pct100).toBe(100);

    // Cobertura 0% en expediente analizado NO se confunde con null (Sin analizar)
    const pctZero = extractCanonicalCoveragePct({
      completitudJson: JSON.stringify({ coberturaRequisitos: { porcentajeCoberturaPorTipo: 0 } }),
      resumenJson: JSON.stringify({})
    });
    expect(pctZero).toBe(0);
    expect(pctZero).not.toBeNull();

    // Fallback a analysis_snapshot_json si completitud_json no contiene el dato
    const pctFromSnap = extractCanonicalCoveragePct({
      completitudJson: null,
      snapshotJson: JSON.stringify({ evaluacionEstado: { coberturaRequisitos: { porcentajeCoberturaPorTipo: 60 } } })
    });
    expect(pctFromSnap).toBe(60);

    // Expediente sin datos de cobertura -> null
    expect(extractCanonicalCoveragePct({ completitudJson: null, snapshotJson: null, resumenJson: null })).toBeNull();
  });

  test('08. SAF-02-R1 Obs. 3 — Etapa y progreso coherentes en bloqueo SECOP (descarga/20%) y bloqueo SIA (carga_sia/55%)', async () => {
    // 8a. Verificación de secop-worker en bloqueo externo -> fase 'descarga', progreso 20 (sin 35% falso)
    const prevBlock = process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'true';
    const transMock = jest.fn(async () => ({ fase: 'descarga', progreso: 20 }));
    const auditMock = { registrar: jest.fn() };
    try {
      const secopRes = await procesarDescargaSecop(
        { data: { solicitudId: 77, contrato: '7700-2026' } },
        { transicionar: transMock, auditoria: auditMock }
      );
      expect(secopRes.exito).toBe(false);
      expect(secopRes.integracionDeshabilitada).toBe(true);
      expect(secopRes.faseBloqueo).toBe('descarga');
      expect(secopRes.progresoBloqueo).toBe(20);
      expect(auditMock.registrar).toHaveBeenCalledWith(
        77,
        'DESCARGA',
        'INTEGRACION_DESHABILITADA',
        expect.stringContaining('SECOP II'),
        'warn'
      );
      expect(transMock).toHaveBeenCalledWith(
        77,
        'integracion_deshabilitada',
        null,
        { faseOverride: 'descarga', progresoOverride: 20 }
      );
    } finally {
      if (prevBlock === undefined) delete process.env.BLOCK_EXTERNAL_INTEGRATIONS;
      else process.env.BLOCK_EXTERNAL_INTEGRATIONS = prevBlock;
    }

    // 8b. Compatibilidad solo-lectura para registros históricos (ej. #5 en SQLite con descarga/35 + auditoría CARGA_SIA)
    const resolvedSiaLegacy = resolveEffectiveBlockedStage(
      { id: 5, estado: 'integracion_deshabilitada', fase_actual: 'descarga', progreso: 35 },
      { workflow: 'CARGA_SIA', evento: 'INTEGRACION_DESHABILITADA', detalle: 'SIA Observa deshabilitada' }
    );
    expect(resolvedSiaLegacy).toEqual({
      fase_actual: 'carga_sia',
      progreso: 55,
      etapaBloqueoIntegracion: 'CARGA_SIA'
    });

    // 8c. Bloqueo histórico en descarga SECOP corrige progreso a 20% sin avanzar falsamente a 35%
    const resolvedSecopLegacy = resolveEffectiveBlockedStage(
      { id: 2, estado: 'integracion_deshabilitada', fase_actual: 'descarga', progreso: 35 },
      { workflow: 'DESCARGA', evento: 'INTEGRACION_DESHABILITADA', detalle: 'Descarga SECOP II deshabilitada' }
    );
    expect(resolvedSecopLegacy).toEqual({
      fase_actual: 'descarga',
      progreso: 20,
      etapaBloqueoIntegracion: 'DESCARGA_SECOP'
    });

    // 8d. normalizeSolicitudRecord normaliza timestamps y etapa efectiva en un solo paso sin mutar el objeto original
    const rawSol = {
      id: 5,
      estado: 'integracion_deshabilitada',
      fase_actual: 'descarga',
      progreso: 35,
      updated_at: '2026-12-11 20:34:15'
    };
    const fakeDb = {
      prepare: () => ({
        get: () => ({ workflow: 'CARGA_SIA', evento: 'INTEGRACION_DESHABILITADA', detalle: 'SIA Observa' })
      })
    };
    const normalizedSol = normalizeSolicitudRecord(rawSol, fakeDb);
    expect(normalizedSol.fase_actual).toBe('carga_sia');
    expect(normalizedSol.progreso).toBe(55);
    expect(normalizedSol.updated_at).toBe('2026-12-11T20:34:15Z');
    expect(rawSol.fase_actual).toBe('descarga'); // Objeto original inmutable
  });

  test('09. SAF-02-R1 Obs. 4 — Visor PDF.js local disponible sin CDN externo', () => {
    const pdfJsPath = require.resolve('pdf-parse/lib/pdf.js/v2.0.550/build/pdf.js');
    const pdfWorkerPath = path.join(path.dirname(pdfJsPath), 'pdf.worker.js');
    expect(fs.existsSync(pdfJsPath)).toBe(true);
    expect(fs.existsSync(pdfWorkerPath)).toBe(true);

    const dashboardHtml = fs.readFileSync(
      path.resolve(__dirname, '../../dashboard/dashboard.html'),
      'utf8'
    );
    expect(dashboardHtml).toContain('<script src="/vendor/pdfjs/pdf.js"></script>');
    expect(dashboardHtml).not.toMatch(/cdnjs|jsdelivr|unpkg|pdfjs.*http/i);

    const appJs = fs.readFileSync(
      path.resolve(__dirname, '../../dashboard/app.js'),
      'utf8'
    );
    expect(appJs).toContain("/vendor/pdfjs/pdf.worker.js");
    expect(appJs).toContain('pdfViewerError');
    expect(appJs).not.toContain('<iframe class="pdf-frame"');
  });
});
