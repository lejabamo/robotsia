/**
 * ============================================
 * WF-03: Validación y Compresión NO Destructiva de PDFs
 * ============================================
 * Garantías AGENT-01.5:
 * - Preserva INMUTABLE el PDF original (nunca sobrescribe in-place).
 * - Calcula SHA-256 del original y del derivado.
 * - Escribe derivados exclusivamente en <dir>/_derived/<sha12>_<nivel>.pdf.
 * - Verifica integridad (%PDF- magic bytes y tamaño <= límite).
 * - Soporta inyección de compressorFn para pruebas deterministas.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
require('dotenv').config();

const { workflowLogger } = require('./logger');
const log = workflowLogger('WF-03');

const MAX_SIZE_MB = parseFloat(process.env.PDF_MAX_SIZE_MB || '4');
const MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024;
const GHOSTSCRIPT_PATH = process.env.GHOSTSCRIPT_PATH || 'gs';
const DERIVED_SUBDIR_NAME = '_derived';

function computeFileSha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hasValidPdfMagicBytes(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(5);
    const bytesRead = fs.readSync(fd, header, 0, 5, 0);
    fs.closeSync(fd);
    return bytesRead === 5 && header.toString('ascii') === '%PDF-';
  } catch (_) {
    return false;
  }
}

async function defaultGhostscriptCompressor({ inputPath, outputPath, calidad }) {
  await execFileAsync(
    GHOSTSCRIPT_PATH,
    [
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.4',
      `-dPDFSETTINGS=${calidad}`,
      '-dNOPAUSE',
      '-dBATCH',
      '-dQUIET',
      `-sOutputFile=${outputPath}`,
      inputPath
    ],
    { timeout: 120000 }
  );
}

/**
 * Valida integridad y comprime PDFs de forma NO destructiva si exceden el límite.
 *
 * @param {string[]} rutasPdf - Array de rutas a archivos PDF originales
 * @param {Object} [options]
 * @param {number} [options.maxSizeBytes]
 * @param {Function} [options.compressorFn]
 * @returns {Promise<Object>} Resultado con trazabilidad original -> derivado
 */
async function validarYComprimirPDFs(rutasPdf, options = {}) {
  const maxSizeBytes = options.maxSizeBytes || MAX_SIZE_BYTES;
  const maxSizeMB = maxSizeBytes / (1024 * 1024);
  const compressorFn = options.compressorFn || defaultGhostscriptCompressor;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  log.info(`Validando ${rutasPdf.length} archivos PDF (límite: ${maxSizeMB.toFixed(2)} MB)`);

  const resultados = [];

  for (let i = 0; i < rutasPdf.length; i++) {
    const rutaPdf = rutasPdf[i];
    const nombreArchivo = path.basename(rutaPdf);
    if (onProgress) {
      try { await onProgress(i + 1, rutasPdf.length, nombreArchivo); } catch (_e) {}
    }

    if (!fs.existsSync(rutaPdf)) {
      log.error(`Archivo no encontrado: ${nombreArchivo}`);
      resultados.push({
        archivo: nombreArchivo,
        rutaOriginal: rutaPdf,
        rutaDerivado: null,
        hashOriginal: null,
        hashDerivado: null,
        metodoTransformacion: 'NONE',
        integridadDerivadoOk: false,
        cumpleLimiteTamano: false,
        comprimido: false,
        exito: false,
        error: 'Archivo no encontrado'
      });
      continue;
    }

    if (!hasValidPdfMagicBytes(rutaPdf)) {
      log.error(`Integridad PDF inválida (magic bytes): ${nombreArchivo}`);
      resultados.push({
        archivo: nombreArchivo,
        rutaOriginal: rutaPdf,
        rutaDerivado: null,
        hashOriginal: computeFileSha256(rutaPdf),
        hashDerivado: null,
        metodoTransformacion: 'NONE',
        integridadDerivadoOk: false,
        cumpleLimiteTamano: false,
        comprimido: false,
        exito: false,
        error: 'Integridad PDF inválida (encabezado %PDF- ausente)'
      });
      continue;
    }

    const stats = fs.statSync(rutaPdf);
    const tamanoMB = stats.size / (1024 * 1024);
    const hashOriginal = computeFileSha256(rutaPdf);

    if (stats.size <= maxSizeBytes) {
      resultados.push({
        archivo: nombreArchivo,
        ruta: rutaPdf,
        rutaOriginal: rutaPdf,
        rutaDerivado: rutaPdf,
        hashOriginal,
        hashDerivado: hashOriginal,
        tamanoOriginalBytes: stats.size,
        tamanoDerivadoBytes: stats.size,
        tamanoOriginalMB: tamanoMB.toFixed(2),
        metodoTransformacion: 'NONE',
        integridadDerivadoOk: true,
        cumpleLimiteTamano: true,
        comprimido: false,
        exito: true
      });
      continue;
    }

    // Excede límite: generar derivado en _derived/ SIN modificar el PDF original
    log.warn(`Archivo excede ${maxSizeMB.toFixed(2)} MB (${tamanoMB.toFixed(2)} MB). Generando derivado no destructivo...`);

    const derivedDir = path.join(path.dirname(rutaPdf), DERIVED_SUBDIR_NAME);
    fs.mkdirSync(derivedDir, { recursive: true });

    const uncompressibleMarker = path.join(derivedDir, `${hashOriginal.slice(0, 12)}_uncompressible.json`);
    let cachedUncompressible = false;
    if (fs.existsSync(uncompressibleMarker)) {
      try {
        const markerData = JSON.parse(fs.readFileSync(uncompressibleMarker, 'utf8'));
        if (markerData && markerData.hashOriginal === hashOriginal && Number(markerData.maxSizeBytes) === Number(maxSizeBytes)) {
          cachedUncompressible = true;
        }
      } catch (_e) {}
    }
    if (cachedUncompressible) {
      log.warn(`Omitiendo recompresión repetida (caché negativa): ${nombreArchivo}`);
      resultados.push({
        archivo: nombreArchivo,
        ruta: rutaPdf,
        rutaOriginal: rutaPdf,
        rutaDerivado: null,
        hashOriginal,
        hashDerivado: null,
        tamanoOriginalBytes: stats.size,
        tamanoDerivadoBytes: 0,
        tamanoOriginalMB: tamanoMB.toFixed(2),
        metodoTransformacion: 'FAILED_COMPRESSION',
        integridadDerivadoOk: false,
        cumpleLimiteTamano: false,
        comprimido: false,
        exito: false,
        cachedFailure: true,
        error: `No se pudo generar derivado válido por debajo de ${maxSizeMB.toFixed(2)} MB. Requiere re-escaneo manual.`
      });
      continue;
    }

    const nivelesCompresion = [
      { nombre: 'ebook', calidad: '/ebook', metodo: 'GHOSTSCRIPT_EBOOK' },
      { nombre: 'screen', calidad: '/screen', metodo: 'GHOSTSCRIPT_SCREEN' },
      { nombre: 'printer', calidad: '/printer', metodo: 'GHOSTSCRIPT_PRINTER' }
    ];

    let comprimido = false;

    for (const nivel of nivelesCompresion) {
      const rutaDerivado = path.join(derivedDir, `${hashOriginal.slice(0, 12)}_${nivel.nombre}.pdf`);
      try {
        // Reutilización determinista: si el derivado ya existe con %PDF- válido y tamaño <= límite, no recomprimir
        const alreadyValidDerived = fs.existsSync(rutaDerivado)
          && fs.statSync(rutaDerivado).size > 0
          && fs.statSync(rutaDerivado).size <= maxSizeBytes
          && hasValidPdfMagicBytes(rutaDerivado);

        if (!alreadyValidDerived) {
          await compressorFn({
            inputPath: rutaPdf,
            outputPath: rutaDerivado,
            calidad: nivel.calidad,
            nivel: nivel.nombre
          });
        }

        if (fs.existsSync(rutaDerivado)) {
          const statsDerivado = fs.statSync(rutaDerivado);
          const integridadOk = statsDerivado.size > 0 && hasValidPdfMagicBytes(rutaDerivado);
          const cumpleLimite = statsDerivado.size <= maxSizeBytes;

          if (integridadOk && cumpleLimite) {
            const hashDerivado = computeFileSha256(rutaDerivado);
            resultados.push({
              archivo: nombreArchivo,
              ruta: rutaDerivado,
              rutaOriginal: rutaPdf,
              rutaDerivado,
              hashOriginal,
              hashDerivado,
              tamanoOriginalBytes: stats.size,
              tamanoDerivadoBytes: statsDerivado.size,
              tamanoOriginalMB: tamanoMB.toFixed(2),
              tamanoComprimidoMB: (statsDerivado.size / (1024 * 1024)).toFixed(2),
              nivelCompresion: nivel.nombre,
              metodoTransformacion: nivel.metodo,
              integridadDerivadoOk: true,
              cumpleLimiteTamano: true,
              comprimido: true,
              exito: true
            });
            comprimido = true;
            break;
          } else {
            fs.unlinkSync(rutaDerivado);
          }
        }
      } catch (error) {
        log.error(`Error en compresión nivel "${nivel.nombre}": ${error.message}`);
        if (fs.existsSync(rutaDerivado)) {
          try { fs.unlinkSync(rutaDerivado); } catch (_) {}
        }
      }
    }

    if (!comprimido) {
      try {
        fs.writeFileSync(
          uncompressibleMarker,
          JSON.stringify({
            hashOriginal,
            maxSizeBytes,
            motivo: 'EXCEEDS_MAX_SIZE_ALL_LEVELS',
            timestamp: new Date().toISOString()
          })
        );
      } catch (_e) {}
      resultados.push({
        archivo: nombreArchivo,
        ruta: rutaPdf,
        rutaOriginal: rutaPdf,
        rutaDerivado: null,
        hashOriginal,
        hashDerivado: null,
        tamanoOriginalBytes: stats.size,
        tamanoDerivadoBytes: 0,
        tamanoOriginalMB: tamanoMB.toFixed(2),
        metodoTransformacion: 'FAILED_COMPRESSION',
        integridadDerivadoOk: false,
        cumpleLimiteTamano: false,
        comprimido: false,
        exito: false,
        error: `No se pudo generar derivado válido por debajo de ${maxSizeMB.toFixed(2)} MB. Requiere re-escaneo manual.`
      });
    }
  }

  const exitosos = resultados.filter(r => r.exito).length;
  const fallidos = resultados.filter(r => !r.exito);

  return {
    exito: exitosos === rutasPdf.length,
    totalArchivos: rutasPdf.length,
    exitosos,
    fallidos: fallidos.length,
    detalleArchivos: resultados,
    requiereIntervencion: fallidos.length > 0,
    archivosFallidos: fallidos.map(f => ({
      archivo: f.archivo,
      hashOriginal: f.hashOriginal,
      motivo: f.error
    }))
  };
}

module.exports = {
  validarYComprimirPDFs,
  computeFileSha256,
  hasValidPdfMagicBytes,
  DERIVED_SUBDIR_NAME
};
