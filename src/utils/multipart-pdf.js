/**
 * Parser seguro multipart/form-data sin dependencias externas para carga múltiple de PDFs.
 * Aplica límites de tamaño por archivo y por lote, conteo máximo, sanitización de nombre
 * y verificación estricta de magic bytes (%PDF-).
 */
const crypto = require('crypto');
const path = require('path');

const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB (permite PDFs reales antes de compresión no destructiva)
const DEFAULT_MAX_TOTAL_BYTES = 200 * 1024 * 1024; // 200 MB por lote
const DEFAULT_MAX_FILES = 50;

function sanitizeUploadedPdfName(rawName, index = 0) {
  const base = path.basename(String(rawName || `documento_${index + 1}.pdf`))
    .replace(/\0/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  const noTraversal = base.replace(/\.{2,}/g, '_').replace(/^\.+/, '');
  const trimmed = noTraversal.slice(0, 140) || `documento_${index + 1}.pdf`;
  return trimmed.toLowerCase().endsWith('.pdf') ? trimmed : `${trimmed}.pdf`;
}

function isPdfBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5) return false;
  return buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function extractBoundary(contentType) {
  if (!contentType || typeof contentType !== 'string') return null;
  if (!contentType.toLowerCase().includes('multipart/form-data')) return null;
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? (match[1] || match[2]) : null;
}

function parseMultipartBuffer(rawBuffer, boundary, {
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  maxFiles = DEFAULT_MAX_FILES
} = {}) {
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  const fields = {};
  const files = [];

  let offset = rawBuffer.indexOf(delimiter);
  if (offset === -1) {
    const err = new Error('Cuerpo multipart inválido: delimitador no encontrado');
    err.statusCode = 400;
    throw err;
  }

  while (offset !== -1) {
    const partStart = offset + delimiter.length;
    // Verificar cierre final `--`
    if (rawBuffer[partStart] === 0x2d && rawBuffer[partStart + 1] === 0x2d) {
      break;
    }

    const nextOffset = rawBuffer.indexOf(delimiter, partStart);
    if (nextOffset === -1) break;

    // Saltar CRLF inicial de la parte
    let contentStart = partStart;
    if (rawBuffer[contentStart] === 0x0d && rawBuffer[contentStart + 1] === 0x0a) {
      contentStart += 2;
    }

    // Quitar CRLF final antes del siguiente boundary
    let contentEnd = nextOffset;
    if (contentEnd >= 2 && rawBuffer[contentEnd - 2] === 0x0d && rawBuffer[contentEnd - 1] === 0x0a) {
      contentEnd -= 2;
    }

    const partBuf = rawBuffer.subarray(contentStart, contentEnd);
    const sepIdx = partBuf.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerStr = partBuf.subarray(0, sepIdx).toString('utf8');
      const bodyBuf = partBuf.subarray(sepIdx + headerSep.length);

      const dispMatch = headerStr.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
      if (dispMatch) {
        const disp = dispMatch[1];
        const nameMatch = disp.match(/\bname="([^"]+)"/i);
        const filenameMatch = disp.match(/\bfilename="([^"]*)"/i);
        const fieldName = nameMatch ? nameMatch[1] : 'file';

        if (filenameMatch) {
          const originalName = filenameMatch[1];
          if (originalName) {
            if (files.length >= maxFiles) {
              const err = new Error(`Se excedió el máximo permitido de ${maxFiles} archivos por carga`);
              err.statusCode = 400;
              throw err;
            }
            if (bodyBuf.length === 0) {
              const err = new Error(`El archivo "${originalName}" está vacío`);
              err.statusCode = 400;
              throw err;
            }
            if (bodyBuf.length > maxFileBytes) {
              const maxMb = (maxFileBytes / (1024 * 1024)).toFixed(1);
              const err = new Error(`El archivo "${originalName}" excede el límite de carga de ${maxMb} MB`);
              err.statusCode = 413;
              throw err;
            }
            if (!originalName.toLowerCase().endsWith('.pdf') || !isPdfBuffer(bodyBuf)) {
              const err = new Error(`El archivo "${originalName}" no es un PDF válido (se requiere extensión .pdf y encabezado %PDF-)`);
              err.statusCode = 400;
              throw err;
            }

            const bufferCopy = Buffer.from(bodyBuf);
            const sha256 = crypto.createHash('sha256').update(bufferCopy).digest('hex');
            files.push({
              fieldName,
              originalName,
              safeName: sanitizeUploadedPdfName(originalName, files.length),
              buffer: bufferCopy,
              sizeBytes: bufferCopy.length,
              sha256
            });
          }
        } else {
          fields[fieldName] = bodyBuf.toString('utf8');
        }
      }
    }

    offset = nextOffset;
  }

  return { fields, files };
}

function parseMultipartPdfUpload(req, options = {}) {
  const maxFileBytes = options.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes || DEFAULT_MAX_TOTAL_BYTES;
  const maxFiles = options.maxFiles || DEFAULT_MAX_FILES;

  return new Promise((resolve, reject) => {
    const boundary = extractBoundary(req.headers['content-type']);
    if (!boundary) {
      const err = new Error('Content-Type debe ser multipart/form-data con boundary válido');
      err.statusCode = 400;
      return reject(err);
    }

    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxTotalBytes) {
        aborted = true;
        const maxMb = (maxTotalBytes / (1024 * 1024)).toFixed(0);
        const err = new Error(`El tamaño total de carga excede el máximo permitido (${maxMb} MB)`);
        err.statusCode = 413;
        return reject(err);
      }
      chunks.push(chunk);
    });

    req.on('error', (err) => {
      if (!aborted) {
        aborted = true;
        reject(err);
      }
    });

    req.on('end', () => {
      if (aborted) return;
      try {
        const rawBuffer = Buffer.concat(chunks);
        const parsed = parseMultipartBuffer(rawBuffer, boundary, { maxFileBytes, maxFiles });
        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    });
  });
}

module.exports = {
  parseMultipartPdfUpload,
  parseMultipartBuffer,
  sanitizeUploadedPdfName,
  isPdfBuffer,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_MAX_FILES
};
