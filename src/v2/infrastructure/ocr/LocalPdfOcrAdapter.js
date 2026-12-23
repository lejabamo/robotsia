/**
 * ============================================
 * AGENT-03 — Adaptador OCR Local (Tesseract + Poppler)
 * ============================================
 * Reglas obligatorias:
 * - 100% local (sin APIs ni servicios externos).
 * - Procesa ÚNICAMENTE páginas sin capa de texto suficiente (selectivo por página).
 * - Preserva el PDF original inmutable.
 * - Genera derivado identificable en `_ocr/<hash16>_ocr.json` con SHA-256, motor, páginas y confianza.
 * - Evita OCR repetitivo consultando caché persistente `ocr_artefactos` por `hash_fisico_original`.
 * - Clasifica calidad (`OK`, `AMBIGUOUS`, `INSUFFICIENT`, `FAILED`) y marca `requiereRevisionHumana`
 *   cuando la evidencia OCR es insuficiente o ambigua.
 * - Controles de límites: tamaño de archivo, páginas máximas y timeout por página.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const OCR_QUALITY = Object.freeze({
  OK: 'OK',
  AMBIGUOUS: 'AMBIGUOUS',
  INSUFFICIENT: 'INSUFFICIENT',
  FAILED: 'FAILED',
  NOT_NEEDED: 'NOT_NEEDED',
  SKIPPED_DISABLED: 'SKIPPED_DISABLED'
});

const DEFAULT_OCR_CONFIG = Object.freeze({
  minNativeCharsPerPage: 40,
  maxPages: parseInt(process.env.OCR_MAX_PAGES || '25', 10),
  maxFileMb: parseFloat(process.env.OCR_MAX_FILE_MB || '25'),
  timeoutMs: parseInt(process.env.OCR_TIMEOUT_MS || '45000', 10),
  dpi: parseInt(process.env.OCR_DPI || '200', 10),
  lang: process.env.OCR_LANG || 'spa',
  minConfidenceOk: parseFloat(process.env.OCR_MIN_CONFIDENCE_OK || '65'),
  minConfidenceAmbiguous: parseFloat(process.env.OCR_MIN_CONFIDENCE_AMBIGUOUS || '35'),
  minExtractedCharsOk: 80,
  minExtractedCharsAmbiguous: 40
});

/**
 * Identifica qué páginas carecen de capa de texto nativa suficiente.
 */
function detectPagesNeedingOcr(nativePages = [], { minNativeCharsPerPage = 40 } = {}) {
  if (!Array.isArray(nativePages) || nativePages.length === 0) {
    return { necesitaOcr: true, paginasSinTexto: [], sinPaginasNativas: true };
  }
  const paginasSinTexto = [];
  for (let i = 0; i < nativePages.length; i++) {
    const p = nativePages[i];
    const pageNumber = typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : i + 1;
    const text = typeof p === 'string' ? p : (p?.text || '');
    const clean = text.replace(/\s+/g, ' ').trim();
    const weirdChars = (clean.match(/[^\u0020-\u007E\u00A0-\u00FF\u2010-\u2026\u20AC°ºª]/g) || []).length;
    const isGarbledFont = clean.length >= 40 && (
      (weirdChars / clean.length) >= 0.03 ||
      (clean.length >= 120 && !/\b(?:de|del|la|el|en|por|con|para|que|contrato|informe|cauca|pago|fecha|valor|nombre)\b/i.test(clean))
    );
    if (clean.length < minNativeCharsPerPage || isGarbledFont) {
      paginasSinTexto.push(pageNumber);
    }
  }
  return {
    necesitaOcr: paginasSinTexto.length > 0,
    paginasSinTexto,
    sinPaginasNativas: false
  };
}

/**
 * Parsea la salida TSV de Tesseract para obtener texto limpio y confianza promedio (0..100).
 */
function parseTesseractTsv(tsvOutput = '') {
  const lines = String(tsvOutput || '').split(/\r?\n/);
  if (lines.length <= 1) {
    return { text: '', confidence: 0, wordCount: 0 };
  }
  const words = [];
  let confSum = 0;
  let confCount = 0;
  let lastLineKey = null;
  const textLines = [];
  let currentLine = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const conf = parseFloat(cols[10]);
    const word = (cols[11] || '').trim();
    if (!word) continue;

    const lineKey = `${cols[1]}-${cols[2]}-${cols[3]}-${cols[4]}`;
    if (lastLineKey !== null && lineKey !== lastLineKey && currentLine.length > 0) {
      textLines.push(currentLine.join(' '));
      currentLine = [];
    }
    lastLineKey = lineKey;
    currentLine.push(word);
    words.push(word);

    if (!Number.isNaN(conf) && conf >= 0) {
      confSum += conf;
      confCount++;
    }
  }
  if (currentLine.length > 0) {
    textLines.push(currentLine.join(' '));
  }

  const confidence = confCount > 0 ? Math.round((confSum / confCount) * 100) / 100 : 0;
  return {
    text: textLines.join('\n').trim(),
    confidence,
    wordCount: words.length
  };
}

async function defaultGetPdfPageCount(pdfPath, timeoutMs = 15000) {
  try {
    const { stdout } = await execFileAsync('pdfinfo', [pdfPath], { timeout: timeoutMs });
    const match = String(stdout || '').match(/Pages:\s*(\d+)/i);
    if (match) return parseInt(match[1], 10);
  } catch (_) {
    // fallback: intentar al menos página 1
  }
  return 1;
}

async function defaultCheckBinariesAvailable() {
  try {
    const { stdout } = await execFileAsync('tesseract', ['--version'], { timeout: 5000 });
    await execFileAsync('pdftoppm', ['-v'], { timeout: 5000 }).catch(err => {
      // pdftoppm -v imprime versión en stderr y retorna 0 normalmente
      if (err && err.code === 'ENOENT') throw err;
    });
    const versionLine = String(stdout || '').split(/\r?\n/)[0] || 'tesseract';
    return { available: true, motor: versionLine.trim() };
  } catch (err) {
    return { available: false, motor: 'unavailable', error: err.message };
  }
}

async function defaultOcrSinglePage({ pdfPath, pageNumber, dpi, lang, timeoutMs }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-ocr-'));
  const imgPrefix = path.join(tmpDir, `page_${pageNumber}`);
  try {
    await execFileAsync(
      'pdftoppm',
      ['-png', '-r', String(dpi), '-f', String(pageNumber), '-l', String(pageNumber), pdfPath, imgPrefix],
      { timeout: timeoutMs }
    );

    const pngFiles = fs.readdirSync(tmpDir)
      .filter(f => f.toLowerCase().endsWith('.png'))
      .sort();

    if (pngFiles.length === 0) {
      return { pageNumber, text: '', confidence: 0, wordCount: 0, error: 'NO_RENDERED_IMAGE' };
    }

    const imgPath = path.join(tmpDir, pngFiles[0]);
    const { stdout } = await execFileAsync(
      'tesseract',
      [imgPath, 'stdout', '-l', lang, '--psm', '6', 'tsv'],
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }
    );

    const parsed = parseTesseractTsv(stdout);
    return {
      pageNumber,
      text: parsed.text,
      confidence: parsed.confidence,
      wordCount: parsed.wordCount
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

class LocalPdfOcrAdapter {
  constructor(options = {}) {
    this.config = { ...DEFAULT_OCR_CONFIG, ...(options.config || {}) };
    this.db = options.db || null;
    this.enabled = options.enabled !== undefined
      ? Boolean(options.enabled)
      : (process.env.DISABLE_LOCAL_OCR !== 'true');
    this.ocrPageRunner = options.ocrPageRunner || defaultOcrSinglePage;
    this.pageCountFn = options.pageCountFn || defaultGetPdfPageCount;
    this.checkBinariesFn = options.checkBinariesFn || defaultCheckBinariesAvailable;
    this._binariesStatus = null;
  }

  _readCache(hashFisicoOriginal) {
    if (!this.db || !hashFisicoOriginal) return null;
    try {
      const row = this.db.prepare(`
        SELECT * FROM ocr_artefactos WHERE hash_fisico_original = ?
      `).get(hashFisicoOriginal);
      if (!row) return null;

      if (row.ruta_derivado && fs.existsSync(row.ruta_derivado)) {
        const raw = fs.readFileSync(row.ruta_derivado);
        const actualHash = crypto.createHash('sha256').update(raw).digest('hex');
        if (actualHash === row.hash_derivado) {
          const parsed = JSON.parse(raw.toString('utf8'));
          return {
            ...parsed,
            fromCache: true,
            rutaDerivado: row.ruta_derivado,
            hashDerivado: row.hash_derivado
          };
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  _writeCache({
    hashFisicoOriginal,
    solicitudId = null,
    rutaDerivado,
    hashDerivado,
    motor,
    idioma,
    paginasProcesadas,
    totalPaginas,
    confianzaPromedio,
    estado,
    requiereRevisionHumana,
    duracionMs,
    resumen
  }) {
    if (!this.db || !hashFisicoOriginal) return;
    try {
      this.db.prepare(`
        INSERT INTO ocr_artefactos (
          hash_fisico_original, solicitud_id, ruta_derivado, hash_derivado,
          motor, idioma, paginas_procesadas_json, total_paginas,
          confianza_promedio, estado, requiere_revision_humana, duracion_ms, resumen_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hash_fisico_original) DO UPDATE SET
          solicitud_id = COALESCE(excluded.solicitud_id, ocr_artefactos.solicitud_id),
          ruta_derivado = excluded.ruta_derivado,
          hash_derivado = excluded.hash_derivado,
          motor = excluded.motor,
          idioma = excluded.idioma,
          paginas_procesadas_json = excluded.paginas_procesadas_json,
          total_paginas = excluded.total_paginas,
          confianza_promedio = excluded.confianza_promedio,
          estado = excluded.estado,
          requiere_revision_humana = excluded.requiere_revision_humana,
          duracion_ms = excluded.duracion_ms,
          resumen_json = excluded.resumen_json,
          creado_en = datetime('now')
      `).run(
        hashFisicoOriginal,
        solicitudId,
        rutaDerivado,
        hashDerivado,
        motor,
        idioma,
        JSON.stringify(paginasProcesadas || []),
        totalPaginas || 0,
        confianzaPromedio ?? null,
        estado,
        requiereRevisionHumana ? 1 : 0,
        duracionMs || 0,
        JSON.stringify(resumen || {})
      );
    } catch (_) {
      // No romper el análisis si la tabla caché aún no existe en una DB de prueba antigua
    }
  }

  async _ensureBinaries() {
    if (this.ocrPageRunner !== defaultOcrSinglePage) {
      return { available: true, motor: 'tesseract-injected' };
    }
    if (!this._binariesStatus) {
      this._binariesStatus = await this.checkBinariesFn();
    }
    return this._binariesStatus;
  }

  /**
   * Evalúa un PDF y aplica OCR local selectivo únicamente a las páginas sin texto suficiente.
   * Nunca modifica el PDF original.
   */
  async procesarPdf({
    pdfPath,
    hashFisico,
    nativePages = [],
    tamanoBytes = 0,
    outputDir = null,
    solicitudId = null
  }) {
    const startedAt = Date.now();
    const detection = detectPagesNeedingOcr(nativePages, {
      minNativeCharsPerPage: this.config.minNativeCharsPerPage
    });

    if (!detection.necesitaOcr) {
      return {
        aplicado: false,
        fromCache: false,
        calidadOcr: OCR_QUALITY.NOT_NEEDED,
        requiereRevisionHumana: false,
        pages: nativePages,
        paginasProcesadas: [],
        confianzaPromedio: null,
        motor: null,
        rutaDerivado: null,
        hashDerivado: null
      };
    }

    if (!this.enabled) {
      return {
        aplicado: false,
        fromCache: false,
        calidadOcr: OCR_QUALITY.SKIPPED_DISABLED,
        requiereRevisionHumana: true,
        pages: nativePages,
        paginasProcesadas: [],
        confianzaPromedio: null,
        motor: 'disabled',
        rutaDerivado: null,
        hashDerivado: null,
        motivo: 'OCR_LOCAL_DESHABILITADO'
      };
    }

    // 1. Verificar caché persistente por SHA-256 original (evita OCR repetitivo)
    const cached = this._readCache(hashFisico);
    if (cached && Array.isArray(cached.pages)) {
      return {
        aplicado: true,
        fromCache: true,
        calidadOcr: cached.calidadOcr,
        requiereRevisionHumana: Boolean(cached.requiereRevisionHumana),
        pages: cached.pages,
        paginasProcesadas: cached.paginasProcesadas || [],
        paginasTruncadas: Boolean(cached.paginasTruncadas),
        confianzaPromedio: cached.confianzaPromedio ?? 0,
        motor: cached.motor || 'tesseract-local',
        idioma: cached.idioma || this.config.lang,
        rutaDerivado: cached.rutaDerivado,
        hashDerivado: cached.hashDerivado,
        duracionMs: 0
      };
    }

    // 2. Validar tamaño máximo de archivo
    const maxBytes = this.config.maxFileMb * 1024 * 1024;
    const actualSize = tamanoBytes || (fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0);
    if (actualSize > maxBytes) {
      return {
        aplicado: false,
        fromCache: false,
        calidadOcr: OCR_QUALITY.FAILED,
        requiereRevisionHumana: true,
        pages: nativePages,
        paginasProcesadas: [],
        confianzaPromedio: 0,
        motor: 'tesseract-local',
        rutaDerivado: null,
        hashDerivado: null,
        motivo: `OCR_FILE_TOO_LARGE:${Math.round(actualSize / 1024 / 1024)}MB>${this.config.maxFileMb}MB`
      };
    }

    // 3. Verificar binarios locales (tesseract + pdftoppm)
    const bin = await this._ensureBinaries();
    if (!bin.available) {
      return {
        aplicado: false,
        fromCache: false,
        calidadOcr: OCR_QUALITY.FAILED,
        requiereRevisionHumana: true,
        pages: nativePages,
        paginasProcesadas: [],
        confianzaPromedio: 0,
        motor: 'unavailable',
        rutaDerivado: null,
        hashDerivado: null,
        motivo: `OCR_BINARIES_UNAVAILABLE:${bin.error || 'tesseract/pdftoppm no instalado'}`
      };
    }

    // 4. Determinar páginas exactas a procesar (selectivo y acotado por OCR_MAX_PAGES)
    let totalPages = nativePages.length;
    let targetPages = detection.paginasSinTexto;
    if (detection.sinPaginasNativas) {
      totalPages = await this.pageCountFn(pdfPath, this.config.timeoutMs);
      targetPages = Array.from({ length: totalPages }, (_, idx) => idx + 1);
    }

    const paginasTruncadas = targetPages.length > this.config.maxPages;
    const pagesToOcr = targetPages.slice(0, this.config.maxPages);

    const ocrByPage = new Map();
    const errors = [];
    for (const pageNum of pagesToOcr) {
      try {
        const res = await this.ocrPageRunner({
          pdfPath,
          pageNumber: pageNum,
          dpi: this.config.dpi,
          lang: this.config.lang,
          timeoutMs: this.config.timeoutMs
        });
        ocrByPage.set(pageNum, res);
      } catch (err) {
        errors.push({ pageNumber: pageNum, error: err.message });
        ocrByPage.set(pageNum, { pageNumber: pageNum, text: '', confidence: 0, wordCount: 0, error: err.message });
      }
    }

    // 5. Combinar páginas nativas (intactas) + páginas enriquecidas con OCR
    const maxPageNum = Math.max(totalPages, ...pagesToOcr, 0);
    const nativeByPage = new Map();
    for (let i = 0; i < nativePages.length; i++) {
      const p = nativePages[i];
      const pNum = typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : i + 1;
      nativeByPage.set(pNum, typeof p === 'string' ? p : (p?.text || ''));
    }

    const mergedPages = [];
    let ocrConfSum = 0;
    let ocrConfCount = 0;
    let totalOcrChars = 0;

    for (let pNum = 1; pNum <= maxPageNum; pNum++) {
      const ocrEntry = ocrByPage.get(pNum);
      if (ocrEntry) {
        const cleanOcr = String(ocrEntry.text || '').trim();
        totalOcrChars += cleanOcr.length;
        if (typeof ocrEntry.confidence === 'number' && ocrEntry.confidence > 0) {
          ocrConfSum += ocrEntry.confidence;
          ocrConfCount++;
        }
        mergedPages.push({
          pageNumber: pNum,
          text: cleanOcr || (nativeByPage.get(pNum) || ''),
          source: 'OCR_LOCAL',
          ocrConfidence: ocrEntry.confidence || 0
        });
      } else {
        mergedPages.push({
          pageNumber: pNum,
          text: nativeByPage.get(pNum) || '',
          source: 'NATIVE_PDF'
        });
      }
    }

    const confianzaPromedio = ocrConfCount > 0
      ? Math.round((ocrConfSum / ocrConfCount) * 100) / 100
      : 0;

    let calidadOcr = OCR_QUALITY.INSUFFICIENT;
    if (totalOcrChars >= this.config.minExtractedCharsOk && confianzaPromedio >= this.config.minConfidenceOk && !paginasTruncadas && errors.length === 0) {
      calidadOcr = OCR_QUALITY.OK;
    } else if (totalOcrChars >= this.config.minExtractedCharsAmbiguous && confianzaPromedio >= this.config.minConfidenceAmbiguous) {
      calidadOcr = OCR_QUALITY.AMBIGUOUS;
    } else if (errors.length === pagesToOcr.length && totalOcrChars === 0) {
      calidadOcr = OCR_QUALITY.FAILED;
    }

    // Regla de seguridad AGENT-03: resultados ambiguos, insuficientes, truncados o confianza < 70 requieren revisión humana
    const requiereRevisionHumana = (
      calidadOcr !== OCR_QUALITY.OK
      || confianzaPromedio < 70
      || paginasTruncadas
      || errors.length > 0
    );

    const duracionMs = Date.now() - startedAt;

    // 6. Escribir artefacto derivado identificable (sin alterar jamás el PDF original)
    const targetOutDir = outputDir || path.join(path.dirname(pdfPath), '_ocr');
    fs.mkdirSync(targetOutDir, { recursive: true });
    const artifactPath = path.join(targetOutDir, `${String(hashFisico).slice(0, 16)}_ocr.json`);
    const artifactPayload = {
      schemaVersion: 'agent-03-ocr-v1',
      hashFisicoOriginal: hashFisico,
      motor: bin.motor,
      idioma: this.config.lang,
      dpi: this.config.dpi,
      totalPaginas: maxPageNum,
      paginasProcesadas: pagesToOcr,
      paginasTruncadas,
      confianzaPromedio,
      calidadOcr,
      requiereRevisionHumana,
      errores: errors,
      duracionMs,
      creadoEn: new Date().toISOString(),
      pages: mergedPages
    };

    const artifactContent = JSON.stringify(artifactPayload, null, 2);
    fs.writeFileSync(artifactPath, artifactContent, 'utf8');
    const hashDerivado = crypto.createHash('sha256').update(artifactContent).digest('hex');

    // 7. Persistir en tabla caché SQLite `ocr_artefactos`
    this._writeCache({
      hashFisicoOriginal: hashFisico,
      solicitudId,
      rutaDerivado: artifactPath,
      hashDerivado,
      motor: bin.motor,
      idioma: this.config.lang,
      paginasProcesadas: pagesToOcr,
      totalPaginas: maxPageNum,
      confianzaPromedio,
      estado: calidadOcr,
      requiereRevisionHumana,
      duracionMs,
      resumen: {
        totalOcrChars,
        paginasTruncadas,
        erroresCount: errors.length
      }
    });

    return {
      aplicado: true,
      fromCache: false,
      calidadOcr,
      requiereRevisionHumana,
      pages: mergedPages,
      paginasProcesadas: pagesToOcr,
      paginasTruncadas,
      confianzaPromedio,
      motor: bin.motor,
      idioma: this.config.lang,
      rutaDerivado: artifactPath,
      hashDerivado,
      errores: errors,
      duracionMs
    };
  }
}

module.exports = {
  LocalPdfOcrAdapter,
  OCR_QUALITY,
  DEFAULT_OCR_CONFIG,
  detectPagesNeedingOcr,
  parseTesseractTsv
};
