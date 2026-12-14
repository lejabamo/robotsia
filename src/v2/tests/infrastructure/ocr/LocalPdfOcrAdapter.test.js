const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const {
  LocalPdfOcrAdapter,
  OCR_QUALITY,
  detectPagesNeedingOcr,
  parseTesseractTsv
} = require('../../../infrastructure/ocr/LocalPdfOcrAdapter');
const { analizarExpedienteDesdeDirectorio } = require('../../../infrastructure/bridge/DocumentBrainBridge');
const { SqliteExpedienteRepository } = require('../../../infrastructure/persistence/SqliteExpedienteRepository');

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS ocr_artefactos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash_fisico_original TEXT UNIQUE NOT NULL,
      solicitud_id INTEGER,
      ruta_derivado TEXT NOT NULL,
      hash_derivado TEXT NOT NULL,
      motor TEXT NOT NULL,
      idioma TEXT DEFAULT 'spa',
      paginas_procesadas_json TEXT NOT NULL,
      total_paginas INTEGER DEFAULT 0,
      confianza_promedio REAL,
      estado TEXT NOT NULL,
      requiere_revision_humana INTEGER DEFAULT 0,
      duracion_ms INTEGER DEFAULT 0,
      resumen_json TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return db;
}

describe('AGENT-03 — LocalPdfOcrAdapter e integración con Cerebro Documental V2', () => {
  let tmpDir;
  let db;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-ocr-test-'));
    db = createTestDb();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('detectPagesNeedingOcr identifica selectivamente solo páginas sin capa de texto', () => {
    const res = detectPagesNeedingOcr([
      { pageNumber: 1, text: 'Página digital con contenido contractual suficiente para clasificación determinista en español.' },
      { pageNumber: 2, text: '   ' },
      { pageNumber: 3, text: '12' }
    ]);
    expect(res.necesitaOcr).toBe(true);
    expect(res.paginasSinTexto).toEqual([2, 3]);
    expect(res.sinPaginasNativas).toBe(false);
  });

  test('parseTesseractTsv calcula texto limpio y confianza promedio correctamente', () => {
    const tsv = [
      'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
      '5\t1\t1\t1\t1\t1\t10\t10\t50\t20\t90\tACTA',
      '5\t1\t1\t1\t1\t2\t70\t10\t30\t20\t80\tDE',
      '5\t1\t1\t1\t1\t3\t110\t10\t60\t20\t85\tINICIO'
    ].join('\n');
    const parsed = parseTesseractTsv(tsv);
    expect(parsed.text).toBe('ACTA DE INICIO');
    expect(parsed.confidence).toBe(85);
    expect(parsed.wordCount).toBe(3);
  });

  test('procesa solo páginas sin texto, preserva PDF original y reutiliza caché en segunda ejecución', async () => {
    const pdfPath = path.join(tmpDir, 'escaneado.pdf');
    const originalBytes = Buffer.from('%PDF-1.4\n%%EOF\n');
    fs.writeFileSync(pdfPath, originalBytes);
    const hashOriginal = crypto.createHash('sha256').update(originalBytes).digest('hex');

    const llamadas = [];
    const adapter = new LocalPdfOcrAdapter({
      db,
      enabled: true,
      ocrPageRunner: async ({ pageNumber }) => {
        llamadas.push(pageNumber);
        return {
          pageNumber,
          text: 'GOBERNACIÓN DEL CAUCA - ACTA DE INICIO DEL CONTRATO No. 5501-2026 SUSCRITO EL 15 DE ENERO DE 2026 POR VALOR DE $24.000.000.',
          confidence: 88,
          wordCount: 20
        };
      }
    });

    const nativePages = [
      { pageNumber: 1, text: 'Página 1 ya tiene texto digital suficiente para no requerir procesamiento OCR innecesario.' },
      { pageNumber: 2, text: '' }
    ];

    const res1 = await adapter.procesarPdf({
      pdfPath,
      hashFisico: hashOriginal,
      nativePages,
      outputDir: path.join(tmpDir, '_ocr'),
      solicitudId: 10
    });

    expect(res1.aplicado).toBe(true);
    expect(res1.fromCache).toBe(false);
    expect(res1.paginasProcesadas).toEqual([2]);
    expect(llamadas).toEqual([2]);
    expect(res1.calidadOcr).toBe(OCR_QUALITY.OK);
    expect(res1.requiereRevisionHumana).toBe(false);
    expect(fs.existsSync(res1.rutaDerivado)).toBe(true);
    // Original PDF intacto
    expect(fs.readFileSync(pdfPath).equals(originalBytes)).toBe(true);

    // Segunda ejecución: debe venir de caché sin invocar ocrPageRunner nuevamente
    const res2 = await adapter.procesarPdf({
      pdfPath,
      hashFisico: hashOriginal,
      nativePages,
      outputDir: path.join(tmpDir, '_ocr'),
      solicitudId: 10
    });

    expect(res2.aplicado).toBe(true);
    expect(res2.fromCache).toBe(true);
    expect(llamadas).toEqual([2]); // No se repitió OCR
  });

  test('OCR ambiguo o de baja confianza marca requiereRevisionHumana y bloquea completitud automática en V2', async () => {
    const pdfPath = path.join(tmpDir, 'acta_borrosa.pdf');
    fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF'));

    const lowConfAdapter = new LocalPdfOcrAdapter({
      db,
      enabled: true,
      pageCountFn: async () => 1,
      ocrPageRunner: async ({ pageNumber }) => ({
        pageNumber,
        text: 'ACTA DE INICIO CONTRATO 7701-2026 FECHA INICIO 01/02/2026 GOBERNACION DEL CAUCA',
        confidence: 52, // Ambiguo (< 65)
        wordCount: 12
      })
    });

    const repo = new SqliteExpedienteRepository({ db });
    const result = await analizarExpedienteDesdeDirectorio({
      solicitudId: 77,
      codigoContrato: '7701-2026',
      numeroCuentaSolicitada: 1,
      downloadDir: tmpDir,
      allowedRootDir: tmpDir,
      db,
      expedienteRepository: repo,
      pdfParseFn: async () => ({ numpages: 1, text: '' }), // Sin texto nativo
      ocrAdapter: lowConfAdapter,
      enableOcr: true
    });

    expect(result.ocrResumen.length).toBe(1);
    expect(result.ocrResumen[0].calidadOcr).toBe(OCR_QUALITY.AMBIGUOUS);
    expect(result.ocrResumen[0].requiereRevisionHumana).toBe(true);

    const evalEstado = result.analysisResult.evaluacionEstado;
    expect(evalEstado.completitudFinal.completo).toBe(false);
    expect(evalEstado.completitudFinal.bloqueado).toBe(true);
    expect(evalEstado.integridadEvidencias.documentosConOcr).toBe(1);
    expect(evalEstado.integridadEvidencias.ocrRequiereRevision).toBe(1);
    expect(evalEstado.completitudFinal.motivosBloqueo.some(m => m.startsWith('OCR_REQUIRES_HUMAN_REVIEW:'))).toBe(true);
  });

  test('respeta límite de tamaño máximo de archivo sin lanzar excepción', async () => {
    const pdfPath = path.join(tmpDir, 'grande.pdf');
    fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%%EOF'));

    const adapter = new LocalPdfOcrAdapter({
      db,
      enabled: true,
      config: { maxFileMb: 0.000001 }
    });

    const res = await adapter.procesarPdf({
      pdfPath,
      hashFisico: 'a'.repeat(64),
      nativePages: [],
      tamanoBytes: 5 * 1024 * 1024
    });

    expect(res.aplicado).toBe(false);
    expect(res.calidadOcr).toBe(OCR_QUALITY.FAILED);
    expect(res.requiereRevisionHumana).toBe(true);
    expect(res.motivo).toContain('OCR_FILE_TOO_LARGE');
  });
});
