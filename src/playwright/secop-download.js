/**
 * ============================================
 * WF-02: Descarga Automatizada desde SECOP II
 * ============================================
 * Script Playwright (estrictamente solo lectura) que realiza:
 * 1. Login en SECOP II
 * 2. Búsqueda del contrato por código
 * 3. Descarga de documentos de Sección 5, Ejecución y Plan de Pagos
 *    - Descubrimiento S5 independiente del nombre de archivo
 *    - Verificación explícita de cobertura de Sección 5
 *    - Contabilización estricta de fallos y reintentos controlados
 *    - Conservación de documentos originales y deduplicación por SHA-256
 *
 * USO: node secop-download.js --contrato "2025-OPS-015" --output "./downloads"
 */

const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const PizZip = require('pizzip');

require('dotenv').config();

const { conReintentos, esperar } = require('../utils/helpers');
const { evaluateSecopAccess, isRestrictedEnvironment } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');
const CuentaCobroPolicy = require('../v2/core/expediente/domain/valueObjects/CuentaCobroPolicy');

const log = workflowLogger('WF-02');
const SCREENSHOTS_DIR = path.join(__dirname, '../../screenshots');

const MIN_PDF_BYTES = 64;

const FILTROS_DOC_CONTRACTUALES_ZIP = [
  { clave: 'CDP', regex: /\bCDP\b|DISPONIBILIDAD\s+PRESUPUESTAL/i },
  { clave: 'CONSTANCIA_ESTUDIOS', regex: /(?:CONSTANCIA|CERTIFICADO)\s+(?:DE\s+)?ESTUDIOS?|DIPLOMA|ACTA\s+DE\s+GRADO|TITULO\s+PROFESIONAL/i },
  { clave: 'EXPERIENCIA_LABORAL', regex: /EXPERIENCIA\s+LABORAL|HOJA\s+DE\s+VIDA|CERTIFICACION(?:ES)?\s+LABORAL/i },
  { clave: 'CERTIFICADO_INEXISTENCIA', regex: /^(?!.*SOLICITUD).*INEXISTENCIA/i },
  { clave: 'ESTUDIOS_PREVIOS', regex: /ESTUDIOS?\s+PREVIOS?/i },
  { clave: 'IDONEIDAD', regex: /IDONEIDAD/i },
  { clave: 'OTROSI_MODIFICACION', regex: /OTRO\s*S[IÍ]|MODIFICACION|ADICION|PRORROGA/i },
  { clave: 'REGISTRO_PRESUPUESTAL', regex: /\bRP\b|REGISTRO\s+PRESUPUESTAL/i },
  { clave: 'CERTIFICADO_ARL', regex: /\bARL\b|RIESGOS\s+LABORALES/i },
  { clave: 'DESIGNACION_SUPERVISION', regex: /DESIGNACION.*SUPERVIS/i },
  { clave: 'CLAUSULADO', regex: /CLAUSULADO/i },
  { clave: 'COMPROBANTE_EGRESO', regex: /COMPROBANTE\s+DE\s+EGRESO|ORDEN\s+DE\s+PAGO/i }
];

const ACCIONES_ESCRITURA_RE = /\b(?:eliminar|borrar|quitar|agregar|anadir|añadir|cargar|subir|adjuntar|editar|modificar|guardar|enviar|radicar|firmar|aprobar|rechazar|publicar|anular|delete|remove|upload|create|save|submit|update|edit|addnew)\b/i;
const ACCIONES_NAVEGACION_TEXTO_RE = /^(?:\(?detalle\)?|ver|volver|cancelar|cerrar|imprimir|buscar|siguiente|anterior|inicio|ayuda|salir)$/i;

function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizarNombreArchivo(nombre, fallback = 'Documento.pdf') {
  const limpio = String(nombre || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return limpio || fallback;
}

function guardarUnicoPath(outputDir, nombreArchivo) {
  const limpio = sanitizarNombreArchivo(nombreArchivo);
  let destino = path.join(outputDir, limpio);
  let counter = 1;
  while (fs.existsSync(destino)) {
    const ext = path.extname(limpio);
    const base = path.basename(limpio, ext);
    destino = path.join(outputDir, `${base}_v${counter}${ext}`);
    counter++;
  }
  return destino;
}

function calcularSha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function calcularSha256Archivo(filePath) {
  return calcularSha256Buffer(fs.readFileSync(filePath));
}

function cargarHashesExistentes(outputDir) {
  const hashes = new Map();
  if (!outputDir || !fs.existsSync(outputDir)) return hashes;
  for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('_tmp_')) continue;
    const fullPath = path.join(outputDir, entry.name);
    try {
      const sha = calcularSha256Archivo(fullPath);
      if (!hashes.has(sha)) {
        hashes.set(sha, fullPath);
      }
    } catch (_err) {
      // Ignorar archivos ilegibles al precargar índice
    }
  }
  return hashes;
}

function clasificarNombreDocumento(nombre) {
  const norm = normalizarTexto(nombre).toUpperCase();
  const match = FILTROS_DOC_CONTRACTUALES_ZIP.find(f => f.regex.test(norm));
  return match ? match.clave : 'SIN_CLASIFICAR';
}

function esControlSoloLectura(meta = {}) {
  const textoNorm = normalizarTexto(meta.text || meta.txt || '');
  const titleNorm = normalizarTexto(meta.title || '');
  const idStr = String(meta.id || '');
  const onclickStr = String(meta.onclick || '');
  const hrefStr = String(meta.href || '');

  if (textoNorm && ACCIONES_NAVEGACION_TEXTO_RE.test(textoNorm)) return false;

  const campos = [textoNorm, titleNorm, idStr, onclickStr, hrefStr].join(' ');
  if (ACCIONES_ESCRITURA_RE.test(campos)) return false;

  return true;
}

function esCandidatoDescargaS5(meta = {}, enTablaDocumental = false) {
  if (!esControlSoloLectura(meta)) return false;

  const idStr = String(meta.id || '');
  if (idStr.startsWith('lnkDownloadExecutionDocument_')) return false;

  const textoNorm = normalizarTexto(meta.text || meta.txt || '');
  const titleNorm = normalizarTexto(meta.title || '');
  const onclickStr = String(meta.onclick || '');
  const hrefStr = String(meta.href || '');
  const combinado = `${textoNorm} ${titleNorm}`.trim();

  const tieneAccionDescarga =
    /download|descarg|getfile|getdocument|attachment|document/i.test(idStr) ||
    /download|descarg|getfile|getdocument|attachment/i.test(onclickStr) ||
    /download|getfile|getdocument|attachment|\.(?:pdf|zip|rar|7z)(?:$|\?)/i.test(hrefStr);

  const esArchivoConExtension = /\.(?:pdf|zip|rar|7z)$/i.test(textoNorm) || /\.(?:pdf|zip|rar|7z)$/i.test(titleNorm);
  const esZipContractual = /documentos?\s+(?:contractuales|del\s+proceso|precontractuales)|\.zip$/i.test(combinado);
  const esClausulado = /clausulado/i.test(combinado);
  const coincideFiltro = FILTROS_DOC_CONTRACTUALES_ZIP.some(f => f.regex.test(combinado));

  if (enTablaDocumental) {
    const esEnlaceInteractivo = Boolean(hrefStr && hrefStr !== '#') || Boolean(onclickStr) || tieneAccionDescarga || esArchivoConExtension;
    return esEnlaceInteractivo && Boolean(textoNorm || titleNorm || idStr || tieneAccionDescarga);
  }

  return Boolean(esArchivoConExtension || esZipContractual || esClausulado || coincideFiltro || tieneAccionDescarga);
}

function validarIntegridadPdf(buffer, options = {}) {
  const {
    expectedContentLength = null,
    minBytes = MIN_PDF_BYTES,
    requireEof = true
  } = options;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valido: false, codigo: 'ARCHIVO_CORRUPTO', motivo: 'Archivo vacío (0 bytes)' };
  }

  if (expectedContentLength && Number(expectedContentLength) > 0 && buffer.length < Number(expectedContentLength)) {
    return {
      valido: false,
      codigo: 'DESCARGA_PARCIAL',
      motivo: `Descarga incompleta: recibidos ${buffer.length} de ${expectedContentLength} bytes esperados`
    };
  }

  if (buffer.length < minBytes) {
    return {
      valido: false,
      codigo: 'ARCHIVO_CORRUPTO',
      motivo: `Archivo demasiado pequeño para ser PDF válido (${buffer.length} bytes)`
    };
  }

  const header = buffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    return {
      valido: false,
      codigo: 'ARCHIVO_CORRUPTO',
      motivo: 'Archivo sin cabecera %PDF- válida'
    };
  }

  if (requireEof) {
    const tailLen = Math.min(buffer.length, 2048);
    const tail = buffer.subarray(buffer.length - tailLen).toString('latin1');
    if (!tail.includes('%%EOF')) {
      return {
        valido: false,
        codigo: 'DESCARGA_PARCIAL',
        motivo: 'PDF truncado o corrupto (sin marcador %%EOF)'
      };
    }
  }

  return {
    valido: true,
    codigo: 'OK',
    tamanoBytes: buffer.length,
    sha256: calcularSha256Buffer(buffer)
  };
}

function guardarPdfConDeduplicacion({
  buffer,
  outputDir,
  nombreArchivo,
  hashesVistos,
  expectedContentLength = null,
  minBytes = MIN_PDF_BYTES,
  requireEof = true
}) {
  const validacion = validarIntegridadPdf(buffer, { expectedContentLength, minBytes, requireEof });
  if (!validacion.valido) {
    return {
      ok: false,
      duplicado: false,
      codigo: validacion.codigo,
      error: validacion.motivo
    };
  }

  if (hashesVistos && hashesVistos.has(validacion.sha256)) {
    const rutaExistente = hashesVistos.get(validacion.sha256);
    return {
      ok: true,
      duplicado: true,
      sha256: validacion.sha256,
      ruta: rutaExistente,
      nombre: path.basename(rutaExistente),
      tamano_bytes: validacion.tamanoBytes
    };
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const destino = guardarUnicoPath(outputDir, nombreArchivo);
  fs.writeFileSync(destino, buffer);
  if (hashesVistos) {
    hashesVistos.set(validacion.sha256, destino);
  }

  return {
    ok: true,
    duplicado: false,
    sha256: validacion.sha256,
    ruta: destino,
    nombre: path.basename(destino),
    tamano_bytes: validacion.tamanoBytes
  };
}

function conservarArchivoOriginal({
  sourcePath = null,
  buffer = null,
  outputDir,
  codigoContrato,
  seccion = 'S5',
  nombreOriginal,
  hashesOriginales = null
}) {
  const data = buffer || (sourcePath ? fs.readFileSync(sourcePath) : null);
  if (!data || data.length === 0) {
    throw new Error('ORIGINAL_VACIO: No se puede conservar un archivo original vacío');
  }

  const sha256 = calcularSha256Buffer(data);
  if (hashesOriginales && hashesOriginales.has(sha256)) {
    const existente = hashesOriginales.get(sha256);
    return {
      ruta: existente,
      nombre: path.basename(existente),
      sha256,
      tamano_bytes: data.length,
      duplicado: true
    };
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const nombreDestino = `${codigoContrato}_${seccion}_ORIGINAL_${sanitizarNombreArchivo(nombreOriginal, 'archivo.bin')}`;
  const destino = guardarUnicoPath(outputDir, nombreDestino);
  fs.writeFileSync(destino, data);

  if (hashesOriginales) {
    hashesOriginales.set(sha256, destino);
  }

  return {
    ruta: destino,
    nombre: path.basename(destino),
    sha256,
    tamano_bytes: data.length,
    duplicado: false
  };
}

function extraerPdfsDeArchivoComprimido(archivePath, outputDir, codigoContrato, options = {}) {
  const {
    hashesVistos = new Map(),
    execUnar = null,
    minBytes = MIN_PDF_BYTES,
    requireEof = true
  } = options;

  const extraidos = [];
  const duplicados = [];
  const corruptos = [];
  const errores = [];

  const tmpExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secop_rar_'));
  try {
    try {
      if (typeof execUnar === 'function') {
        execUnar(['-q', '-f', '-o', tmpExtractDir, archivePath], tmpExtractDir);
      } else {
        execFileSync('unar', ['-q', '-f', '-o', tmpExtractDir, archivePath], { timeout: 120000 });
      }
    } catch (unarErr) {
      errores.push(`UNAR_WARNING: ${unarErr.message}`);
    }

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__MACOSX') walk(full);
          continue;
        }
        if (entry.name.startsWith('._') || !entry.name.toLowerCase().endsWith('.pdf')) continue;

        const clave = clasificarNombreDocumento(entry.name);
        const buf = fs.readFileSync(full);
        const res = guardarPdfConDeduplicacion({
          buffer: buf,
          outputDir,
          nombreArchivo: `${codigoContrato}_S5_${clave}_${entry.name}`,
          hashesVistos,
          minBytes,
          requireEof
        });

        if (!res.ok) {
          corruptos.push({ nombre: entry.name, codigo: res.codigo, error: res.error });
        } else if (res.duplicado) {
          duplicados.push({ clave, nombre: res.nombre, sha256: res.sha256, tamano_bytes: res.tamano_bytes });
        } else {
          extraidos.push({ clave, nombre: res.nombre, ruta: res.ruta, sha256: res.sha256, tamano_bytes: res.tamano_bytes });
        }
      }
    };
    walk(tmpExtractDir);
  } finally {
    try { fs.rmSync(tmpExtractDir, { recursive: true, force: true }); } catch (_e) {}
  }

  return { extraidos, duplicados, corruptos, errores };
}

function extraerPdfsDeZip(zipPath, outputDir, codigoContrato, options = {}) {
  const {
    hashesVistos = new Map(),
    minBytes = MIN_PDF_BYTES,
    requireEof = true
  } = options;

  const extraidos = [];
  const duplicados = [];
  const corruptos = [];
  const errores = [];

  let zip;
  try {
    zip = new PizZip(fs.readFileSync(zipPath));
  } catch (err) {
    errores.push(`ZIP_CORRUPTO: ${err.message}`);
    return { extraidos, duplicados, corruptos, errores };
  }

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const baseName = path.basename(entryName);
    if (!baseName || baseName.startsWith('._') || entryName.includes('__MACOSX/')) continue;
    if (!baseName.toLowerCase().endsWith('.pdf')) continue;

    const claveZip = clasificarNombreDocumento(baseName);
    let buffer;
    try {
      buffer = entry.asNodeBuffer();
    } catch (entryErr) {
      corruptos.push({ nombre: baseName, codigo: 'ARCHIVO_CORRUPTO', error: entryErr.message });
      continue;
    }

    const res = guardarPdfConDeduplicacion({
      buffer,
      outputDir,
      nombreArchivo: `${codigoContrato}_S5_${claveZip}_${baseName}`,
      hashesVistos,
      minBytes,
      requireEof
    });

    if (!res.ok) {
      corruptos.push({ nombre: baseName, codigo: res.codigo, error: res.error });
    } else if (res.duplicado) {
      duplicados.push({ clave: claveZip, nombre: res.nombre, sha256: res.sha256, tamano_bytes: res.tamano_bytes });
    } else {
      extraidos.push({
        clave: claveZip,
        nombre: res.nombre,
        ruta: res.ruta,
        sha256: res.sha256,
        tamano_bytes: res.tamano_bytes
      });
    }
  }

  return { extraidos, duplicados, corruptos, errores };
}

function extraerPdfsRequeridosDeZip(zipPath, outputDir, codigoContrato, options = {}) {
  return extraerPdfsDeZip(zipPath, outputDir, codigoContrato, options).extraidos;
}

function esErrorNoReintentablePorDefecto(err) {
  const msg = String((err && err.message) || err || '');
  const code = String((err && err.code) || '');
  return (
    code === 'HTTP_403' ||
    code === 'HTTP_401' ||
    /\bHTTP[_\s-]?403\b|\b403\b|FORBIDDEN|SECOP_HTTP_403|SECOP_MFA_OR_CAPTCHA_REQUIRED|SECOP_AUTH_FAILED/i.test(msg)
  );
}

async function ejecutarConReintentoControlado(operacionFn, options = {}) {
  const {
    maxIntentos = 2,
    delayMs = 400,
    esNoReintentable = esErrorNoReintentablePorDefecto,
    esperarFn = esperar,
    onRetry = null
  } = options;

  let ultimoError = null;
  for (let intento = 1; intento <= Math.max(1, maxIntentos); intento++) {
    try {
      const valor = await operacionFn(intento);
      return {
        ok: true,
        valor,
        intentos: intento,
        error: null,
        codigoError: null
      };
    } catch (err) {
      ultimoError = err;
      const noReintentable = esNoReintentable(err);
      if (noReintentable || intento >= maxIntentos) {
        return {
          ok: false,
          valor: null,
          intentos: intento,
          error: err.message || String(err),
          codigoError: err.code || (/\b403\b|HTTP_403/i.test(String(err.message || '')) ? 'HTTP_403' : 'ERROR_DESCARGA')
        };
      }
      if (typeof onRetry === 'function') {
        onRetry(intento, err);
      }
      if (delayMs > 0) {
        await esperarFn(delayMs * intento);
      }
    }
  }

  return {
    ok: false,
    valor: null,
    intentos: maxIntentos,
    error: ultimoError ? ultimoError.message : 'Error desconocido',
    codigoError: (ultimoError && ultimoError.code) || 'ERROR_DESCARGA'
  };
}

function crearErrorConCodigo(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

function evaluarResultadoDescarga({
  resultadosDescarga = [],
  documentosEncontrados = 0,
  documentosDescargados = 0,
  documentosFallidos = 0,
  documentosDuplicados = 0,
  seccionesNoVerificadas = [],
  seccion5 = null,
  archivosOriginales = []
}) {
  const coberturaNoVerificada = seccionesNoVerificadas.length > 0;
  const seccion5NoVerificada = Boolean(
    (seccion5 && !seccion5.verificada) ||
    seccionesNoVerificadas.some(s => (typeof s === 'string' ? s : s.seccion) === 'SECCION_5')
  );
  const cubiertos = documentosDescargados + documentosDuplicados;
  const descargaParcial = cubiertos > 0 && (documentosFallidos > 0 || cubiertos < documentosEncontrados);
  const exito =
    cubiertos > 0 &&
    documentosFallidos === 0 &&
    !coberturaNoVerificada &&
    !seccion5NoVerificada &&
    cubiertos >= documentosEncontrados;

  return {
    exito,
    resultados: resultadosDescarga,
    descargasExitosas: cubiertos,
    totalDocumentos: documentosEncontrados,
    encontrados: documentosEncontrados,
    descargados: documentosDescargados,
    fallidos: documentosFallidos,
    duplicados: documentosDuplicados,
    descargaParcial,
    coberturaNoVerificada,
    seccion5NoVerificada,
    seccionesNoVerificadas,
    seccion5,
    archivosOriginales
  };
}

async function esperarSeccion5Segura(workPage, options = {}) {
  const { waitTimeoutMs = 20000, logger = log } = options;
  const stepDiv5 = workPage.locator('#stepDiv_5').first();

  if (await stepDiv5.count().catch(() => 0) === 0) {
    return {
      disponible: false,
      contenedorPresente: false,
      tablaPresente: false,
      ajaxOk: false,
      motivo: 'S5_STEP_NO_ENCONTRADO'
    };
  }

  const resp5Promise = typeof workPage.waitForResponse === 'function'
    ? workPage.waitForResponse(r => r.url().includes('StepManagerGoToStep') && r.status() === 200, { timeout: waitTimeoutMs }).catch(() => null)
    : Promise.resolve(null);

  await stepDiv5.click({ force: true });
  const r5 = await resp5Promise;

  const contenedorLoc = workPage.locator('#stphStepsPlaceHolder_stpContractDocumentStep').first();
  const tablaLoc = workPage.locator('#grdContractDocument_tbl').first();

  const contenedorPresente = await contenedorLoc
    .waitFor({ state: 'visible', timeout: waitTimeoutMs })
    .then(() => true)
    .catch(() => false);

  const tablaPresente = await tablaLoc
    .waitFor({ state: 'attached', timeout: Math.min(waitTimeoutMs, 10000) })
    .then(() => true)
    .catch(() => false);

  const s5Class = await stepDiv5.getAttribute('class').catch(() => '');
  logger.info(
    `Sección 5 estado carga: ajax=${Boolean(r5)}, contenedor=${contenedorPresente}, tabla=${tablaPresente}, class="${s5Class}".`
  );

  if (!contenedorPresente && !tablaPresente) {
    return {
      disponible: false,
      contenedorPresente: false,
      tablaPresente: false,
      ajaxOk: Boolean(r5),
      motivo: 'S5_ESTRUCTURA_NO_DETECTADA'
    };
  }

  return {
    disponible: true,
    contenedorPresente,
    tablaPresente,
    ajaxOk: Boolean(r5),
    motivo: null
  };
}

async function esperarSeccion7Segura(workPage, options = {}) {
  const { waitTimeoutMs = 15000, maxIntentos = 2, logger = log } = options;
  const stepDiv7 = workPage.locator('#stepDiv_7').first();

  if ((await stepDiv7.count().catch(() => 0)) === 0) {
    return {
      disponible: false,
      ejecucionPresente: false,
      pagosPresentes: false,
      activa: false,
      ajaxOk: false,
      intentos: 0,
      motivo: 'S7_STEP_NO_ENCONTRADO'
    };
  }

  let activa = false;
  let ajaxOk = false;

  for (let intento = 1; intento <= Math.max(1, maxIntentos); intento++) {
    const resp7Promise = typeof workPage.waitForResponse === 'function'
      ? workPage.waitForResponse(r => r.url().includes('StepManagerGoToStep') && r.status() === 200, { timeout: waitTimeoutMs }).catch(() => null)
      : Promise.resolve(null);

    await stepDiv7.click({ force: true });
    const r7 = await resp7Promise;
    if (r7) ajaxOk = true;

    const s7Locator = workPage.locator('[id^="lnkDownloadExecutionDocument_"], [id^="lnkInvoiceDetailLinkGen_"]');
    await s7Locator.first().waitFor({ state: 'attached', timeout: Math.min(waitTimeoutMs, 10000) }).catch(() => false);

    const ejecucionCount = await workPage.locator('[id^="lnkDownloadExecutionDocument_"]').count().catch(() => 0);
    const pagosCount = await workPage.locator('[id^="lnkInvoiceDetailLinkGen_"]').count().catch(() => 0);
    const s7Class = (await stepDiv7.getAttribute('class').catch(() => '')) || '';
    activa = /LeftMenuButtonOn/i.test(s7Class) || Boolean(r7);

    logger.info(
      `Sección 7 estado carga (intento ${intento}/${maxIntentos}): ajax=${Boolean(r7)}, activa=${activa}, docsEjecucion=${ejecucionCount}, pagos=${pagosCount}, class="${s7Class}".`
    );

    if (ejecucionCount > 0 || pagosCount > 0) {
      return {
        disponible: true,
        ejecucionPresente: ejecucionCount > 0,
        pagosPresentes: pagosCount > 0,
        activa,
        ajaxOk,
        intentos: intento,
        motivo: null
      };
    }

    if (intento < maxIntentos) {
      logger.warn(`Sección 7 sin documentos ni pagos tras intento ${intento}; reintentando clic en #stepDiv_7...`);
      if (typeof workPage.waitForTimeout === 'function') {
        await workPage.waitForTimeout(1500);
      }
    }
  }

  return {
    disponible: false,
    ejecucionPresente: false,
    pagosPresentes: false,
    activa,
    ajaxOk,
    intentos: Math.max(1, maxIntentos),
    motivo: activa ? 'S7_SIN_DOCUMENTOS_NI_PAGOS' : 'S7_NO_CARGADA'
  };
}

async function descubrirYDescargarSeccion5({
  workPage,
  outputDir,
  codigoContrato,
  hashesVistos,
  hashesOriginales,
  resultadosDescarga,
  archivosOriginales,
  screenshotsDir = SCREENSHOTS_DIR,
  logger = log,
  waitTimeoutMs = 20000,
  downloadTimeoutMs = 60000,
  maxIntentos = 2,
  delayMs = 400,
  esperarFn = esperar,
  execUnar = null,
  minBytes = MIN_PDF_BYTES,
  requireEof = true
}) {
  const resumenS5 = {
    estado: 'NO_VERIFICADA',
    verificada: false,
    motivo: null,
    encontrados: 0,
    descargados: 0,
    fallidos: 0,
    duplicados: 0
  };

  const carga = await esperarSeccion5Segura(workPage, { waitTimeoutMs, logger });
  if (!carga.disponible) {
    resumenS5.motivo = carga.motivo;
    logger.warn(`Sección 5 no verificable (${carga.motivo}). Se registra como cobertura no verificada.`);
    try {
      if (typeof workPage.content === 'function') {
        fs.mkdirSync(screenshotsDir, { recursive: true });
        fs.writeFileSync(path.join(screenshotsDir, 'secop_s5_debug.html'), await workPage.content());
      }
    } catch (_e) {}
    return resumenS5;
  }

  const framesList = typeof workPage.frames === 'function'
    ? [workPage, ...workPage.frames().filter(f => typeof workPage.mainFrame !== 'function' || f !== workPage.mainFrame())]
    : [workPage];

  const vistosS5 = new Set();

  for (const frameS5 of framesList) {
    const tablaEnFrame = frameS5.locator('#grdContractDocument_tbl');
    const tieneTablaEnFrame = (await tablaEnFrame.count().catch(() => 0)) > 0;
    const selectorControles = 'a, button, span[onclick], input[type="button"], [id*="Download"], [onclick*="Download"], [onclick*="download"]';

    const scopeLocator = tieneTablaEnFrame
      ? tablaEnFrame.locator(selectorControles)
      : frameS5.locator(`#stphStepsPlaceHolder_stpContractDocumentStep ${selectorControles}, ${selectorControles}`);

    const totalLinksS5 = await scopeLocator.count().catch(() => 0);

    for (let i = 0; i < totalLinksS5; i++) {
      const link = scopeLocator.nth(i);
      const visible = await link.isVisible().catch(() => false);
      if (!visible) continue;

      const rawText = (
        (await link.innerText().catch(() => '')) ||
        (await link.textContent().catch(() => '')) ||
        (await link.getAttribute('title').catch(() => '')) ||
        ''
      ).replace(/\s+/g, ' ').trim();

      const meta = {
        text: rawText,
        title: (await link.getAttribute('title').catch(() => '')) || '',
        id: (await link.getAttribute('id').catch(() => '')) || '',
        onclick: (await link.getAttribute('onclick').catch(() => '')) || '',
        href: (await link.getAttribute('href').catch(() => '')) || ''
      };

      if (!esCandidatoDescargaS5(meta, tieneTablaEnFrame)) continue;

      const claveDom = meta.id || meta.onclick || meta.href || normalizarTexto(rawText || meta.title).toUpperCase();
      if (!claveDom || vistosS5.has(claveDom)) continue;
      vistosS5.add(claveDom);

      const etiqueta = rawText || meta.title || meta.id || `S5_Doc_${resumenS5.encontrados + 1}`;
      resumenS5.encontrados++;
      logger.info(`Sección 5: descargando "${etiqueta}"...`);

      const intentoRes = await ejecutarConReintentoControlado(async () => {
        const dlPromise = workPage.waitForEvent('download', { timeout: downloadTimeoutMs });
        await link.click({ force: true });
        const dl = await dlPromise;
        if (!dl) {
          throw crearErrorConCodigo('DESCARGA_NO_VERIFICADA', `Sin evento de descarga para "${etiqueta}"`);
        }

        const rawSuggested = typeof dl.suggestedFilename === 'function' ? String(dl.suggestedFilename() || '').trim() : '';
        const esNombreGenerico = !rawSuggested || /^download(?:\.[a-z0-9]{1,5})?$/i.test(rawSuggested) || !path.extname(rawSuggested);
        const nombreElegido = (esNombreGenerico && etiqueta) ? etiqueta : (rawSuggested || etiqueta);
        const suggested = sanitizarNombreArchivo(nombreElegido, `S5_Doc_${resumenS5.encontrados}.pdf`);
        const tmpFile = guardarUnicoPath(outputDir, `_tmp_${codigoContrato}_${suggested}`);
        try {
          await dl.saveAs(tmpFile);
          if (!fs.existsSync(tmpFile)) {
            throw crearErrorConCodigo('DESCARGA_NO_VERIFICADA', `Archivo no guardado para "${suggested}"`);
          }
          const buffer = fs.readFileSync(tmpFile);
          return { suggested, buffer };
        } finally {
          try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_e) {}
        }
      }, {
        maxIntentos,
        delayMs,
        esperarFn,
        onRetry: (n, err) => logger.warn(`Sección 5 reintento ${n} para "${etiqueta}": ${err.message}`)
      });

      if (!intentoRes.ok) {
        logger.error(`Error descargando "${etiqueta}" en Sección 5: ${intentoRes.error}`);
        resumenS5.fallidos++;
        resultadosDescarga.push({
          indice: `S5-${resumenS5.encontrados}`,
          nombre: etiqueta,
          tamano_bytes: 0,
          exito: false,
          error: intentoRes.error,
          codigoError: intentoRes.codigoError,
          intentos: intentoRes.intentos
        });
        continue;
      }

      const { suggested, buffer } = intentoRes.valor;
      const normSuggested = normalizarTexto(suggested);
      const normEtiqueta = normalizarTexto(etiqueta);
      const esRar7z = /\.(?:rar|7z)$/i.test(normSuggested) || /\.(?:rar|7z)$/i.test(normEtiqueta);
      const esZip =
        !esRar7z &&
        (normSuggested.toLowerCase().endsWith('.zip') ||
          /documentos?\s+(?:contractuales|del\s+proceso|precontractuales)|\.zip$/i.test(normEtiqueta));

      if (esRar7z || esZip) {
        const original = conservarArchivoOriginal({
          buffer,
          outputDir,
          codigoContrato,
          seccion: 'S5',
          nombreOriginal: suggested,
          hashesOriginales
        });
        archivosOriginales.push({
          seccion: 'SECCION_5',
          nombre: original.nombre,
          ruta: original.ruta,
          sha256: original.sha256,
          tamano_bytes: original.tamano_bytes
        });

        const extraccion = esRar7z
          ? extraerPdfsDeArchivoComprimido(original.ruta, outputDir, codigoContrato, { hashesVistos, execUnar, minBytes, requireEof })
          : extraerPdfsDeZip(original.ruta, outputDir, codigoContrato, { hashesVistos, minBytes, requireEof });

        logger.info(
          `Sección 5 ${esRar7z ? 'RAR/7z' : 'ZIP'} "${suggested}": ${extraccion.extraidos.length} extraído(s), ${extraccion.duplicados.length} duplicado(s) SHA-256, ${extraccion.corruptos.length} corrupto(s).`
        );

        for (const item of extraccion.extraidos) {
          resumenS5.descargados++;
          resultadosDescarga.push({
            indice: `S5-${item.clave}`,
            nombre: item.nombre,
            tamano_bytes: item.tamano_bytes,
            sha256: item.sha256,
            exito: true,
            duplicado: false,
            error: null
          });
        }

        for (const dup of extraccion.duplicados) {
          resumenS5.duplicados++;
          resultadosDescarga.push({
            indice: `S5-${dup.clave}`,
            nombre: dup.nombre,
            tamano_bytes: dup.tamano_bytes,
            sha256: dup.sha256,
            exito: true,
            duplicado: true,
            error: null
          });
        }

        const hayPdfsValidosEnComprimido = extraccion.extraidos.length + extraccion.duplicados.length > 0;
        for (const corr of extraccion.corruptos) {
          if (!hayPdfsValidosEnComprimido) {
            resumenS5.fallidos++;
          }
          resultadosDescarga.push({
            indice: hayPdfsValidosEnComprimido ? 'S5-CORRUPTO-INTERNO' : 'S5-CORRUPTO',
            nombre: corr.nombre,
            tamano_bytes: 0,
            exito: false,
            advertencia: hayPdfsValidosEnComprimido,
            error: `${corr.codigo}: ${corr.error}`,
            codigoError: corr.codigo
          });
        }

        if (extraccion.extraidos.length === 0 && extraccion.duplicados.length === 0 && extraccion.corruptos.length === 0) {
          resumenS5.fallidos++;
          const motivoComp = extraccion.errores.join('; ') || 'Archivo comprimido sin PDFs válidos';
          resultadosDescarga.push({
            indice: `S5-${resumenS5.encontrados}`,
            nombre: suggested,
            tamano_bytes: 0,
            exito: false,
            error: motivoComp,
            codigoError: 'ARCHIVO_CORRUPTO'
          });
        }
      } else {
        const claveS5 = clasificarNombreDocumento(suggested || etiqueta);
        const nombreConPdf = /\.pdf$/i.test(suggested) ? suggested : `${suggested}.pdf`;
        const nombreFinal = `${codigoContrato}_S5_${claveS5}_${nombreConPdf}`;
        const guardado = guardarPdfConDeduplicacion({
          buffer,
          outputDir,
          nombreArchivo: nombreFinal,
          hashesVistos,
          minBytes,
          requireEof
        });

        if (!guardado.ok) {
          resumenS5.fallidos++;
          logger.warn(`Sección 5 "${suggested}" rechazado (${guardado.codigo}): ${guardado.error}`);
          resultadosDescarga.push({
            indice: `S5-${claveS5}`,
            nombre: suggested,
            tamano_bytes: 0,
            exito: false,
            error: `${guardado.codigo}: ${guardado.error}`,
            codigoError: guardado.codigo,
            intentos: intentoRes.intentos
          });
        } else if (guardado.duplicado) {
          resumenS5.duplicados++;
          logger.info(`Sección 5 duplicado SHA-256 omitido: "${suggested}" -> ya existe como ${guardado.nombre}`);
          resultadosDescarga.push({
            indice: `S5-${claveS5}`,
            nombre: guardado.nombre,
            tamano_bytes: guardado.tamano_bytes,
            sha256: guardado.sha256,
            exito: true,
            duplicado: true,
            error: null
          });
        } else {
          resumenS5.descargados++;
          archivosOriginales.push({
            seccion: 'SECCION_5',
            nombre: guardado.nombre,
            ruta: guardado.ruta,
            sha256: guardado.sha256,
            tamano_bytes: guardado.tamano_bytes
          });
          logger.info(`Sección 5 descargado (${claveS5}): ${guardado.nombre} (${guardado.tamano_bytes} bytes)`);
          resultadosDescarga.push({
            indice: `S5-${claveS5}`,
            nombre: guardado.nombre,
            tamano_bytes: guardado.tamano_bytes,
            sha256: guardado.sha256,
            exito: true,
            duplicado: false,
            error: null,
            intentos: intentoRes.intentos
          });
        }
      }
    }
  }

  if (resumenS5.encontrados === 0) {
    resumenS5.estado = carga.tablaPresente ? 'VERIFICADA_VACIA' : 'NO_VERIFICADA';
    resumenS5.verificada = false;
    resumenS5.motivo = carga.tablaPresente ? 'S5_TABLA_VACIA' : 'S5_SIN_DOCUMENTOS_DETECTADOS';
    logger.warn(`Sección 5 sin documentos descargables (${resumenS5.motivo}). Registrada como cobertura no verificada.`);
    try {
      if (typeof workPage.content === 'function') {
        fs.mkdirSync(screenshotsDir, { recursive: true });
        fs.writeFileSync(path.join(screenshotsDir, 'secop_s5_debug.html'), await workPage.content());
      }
    } catch (_e) {}
  } else {
    resumenS5.estado = 'VERIFICADA_CON_DOCUMENTOS';
    resumenS5.verificada = true;
    resumenS5.motivo = null;
  }

  return resumenS5;
}

async function intentarDescargarAdjuntoPago({
  workPage,
  invFrame,
  btn,
  meta,
  pIdx,
  j,
  rowDocName,
  logger = log
}) {
  const rawFrameNow = typeof workPage.frames === 'function'
    ? workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /ContractInvoiceEdit/i.test(f.url()))
    : null;
  const frameBaseUrl = rawFrameNow ? rawFrameNow.url() : (typeof workPage.url === 'function' ? workPage.url() : 'https://community.secop.gov.co/');
  const fallbackName = sanitizarNombreArchivo((rowDocName || '').trim(), `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`);

  let http403Detectado = false;
  let ultimoErrorHttp = null;

  const cleanOnclick = (meta.onclick || '').replace(/'\s*\+\s*'/g, '').replace(/"\s*\+\s*"/g, '');
  const urlMatch0 = (cleanOnclick + ' ' + (meta.href || '')).match(/(?:https?:\/\/[^'"\s),]+|\/[A-Za-z0-9_\/-]*Download[^'"\s),]*)/i);

  if (urlMatch0 && workPage.context && typeof workPage.context === 'function') {
    const targetUrl0 = urlMatch0[0].startsWith('http') ? urlMatch0[0] : new URL(urlMatch0[0], frameBaseUrl).toString();
    logger.info(`Plan de Pagos (Pago #${pIdx + 1}) descarga autenticada: ${targetUrl0.slice(0, 160)}`);
    const reqHeaders = { Referer: frameBaseUrl, 'X-Requested-With': 'XMLHttpRequest' };
    const ctxRequest = workPage.context().request;

    if (ctxRequest) {
      for (const method of ['get', 'post']) {
        if (typeof ctxRequest[method] !== 'function') continue;
        const resp0 = await ctxRequest[method](targetUrl0, { headers: reqHeaders }).catch(() => null);
        if (!resp0) continue;

        const st = resp0.status();
        const headers0 = typeof resp0.headers === 'function' ? resp0.headers() : {};
        const ct = (headers0['content-type'] || '').toLowerCase();
        const cl = parseInt(headers0['content-length'] || '0', 10) || null;

        if (st === 403) {
          http403Detectado = true;
          ultimoErrorHttp = `HTTP 403 en ${method.toUpperCase()} ${targetUrl0.slice(0, 120)}`;
          logger.warn(`Plan de Pagos (Pago #${pIdx + 1}) ${ultimoErrorHttp}`);
          continue;
        }
        if (st >= 400) {
          ultimoErrorHttp = `HTTP ${st} en ${method.toUpperCase()}`;
          continue;
        }

        const buf0 = await resp0.body().catch(() => Buffer.alloc(0));
        logger.info(`Plan de Pagos (Pago #${pIdx + 1}) ${method.toUpperCase()} status=${st} ct="${ct}" bytes=${buf0.length}`);
        if (resp0.ok() && buf0.length > 0 && (ct.includes('pdf') || ct.includes('octet-stream') || buf0.subarray(0, 5).toString('ascii') === '%PDF-')) {
          const cd0 = headers0['content-disposition'] || '';
          const mFn0 = cd0.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
          const orig0 = sanitizarNombreArchivo(mFn0 ? decodeURIComponent(mFn0[1].replace(/"/g, '')) : fallbackName, fallbackName);
          return { buffer: buf0, filename: orig0, expectedContentLength: cl };
        }
      }
    }

    // En SECOP II context.request puede recibir 403 mientras iframe-fetch/click descargan el PDF;
    // continuamos a las demás vías y solo lanzamos HTTP_403 si todas fallan.
    if (rawFrameNow && typeof rawFrameNow.evaluate === 'function') {
      const b64 = await rawFrameNow.evaluate(async (u) => {
        const toB64 = (bytes) => {
          let bin = '';
          const chunk = 0x8000;
          for (let k = 0; k < bytes.length; k += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(k, k + chunk));
          }
          return btoa(bin);
        };
        try {
          let r = await fetch(u, { credentials: 'include' });
          let ab = await r.arrayBuffer();
          let bytes = new Uint8Array(ab);
          let ct = r.headers.get('content-type') || '';
          let cd = r.headers.get('content-disposition') || '';
          let cl = parseInt(r.headers.get('content-length') || '0', 10) || 0;
          let snippet = '';
          let nextUrl = '';

          if (r.status === 403) {
            return { status: 403, ct, cd, cl, len: bytes.length, snippet: '', nextUrl: '', b64: '' };
          }

          if (bytes.length > 0 && bytes.length < 4096 && !/pdf|octet-stream/i.test(ct)) {
            snippet = new TextDecoder('utf-8').decode(bytes).replace(/\s+/g, ' ').trim();
            const mUrl = snippet.match(/(?:https?:\/\/[^'"\s<>()]+|\/[A-Za-z0-9_\/-]+\?[^'"\s<>()]+)/i);
            if (mUrl) {
              nextUrl = mUrl[0].replace(/&amp;/g, '&');
              const absNext = nextUrl.startsWith('http') ? nextUrl : new URL(nextUrl, window.location.href).toString();
              r = await fetch(absNext, { credentials: 'include' });
              ab = await r.arrayBuffer();
              bytes = new Uint8Array(ab);
              ct = r.headers.get('content-type') || '';
              cd = r.headers.get('content-disposition') || '';
              cl = parseInt(r.headers.get('content-length') || '0', 10) || 0;
            }
          }

          return {
            status: r.status,
            ct,
            cd,
            cl,
            len: bytes.length,
            snippet: snippet.slice(0, 350),
            nextUrl: nextUrl.slice(0, 200),
            b64: bytes.length > 0 ? toB64(bytes) : ''
          };
        } catch (e) {
          return { error: e.message };
        }
      }, targetUrl0).catch(() => null);

      if (b64 && !b64.error) {
        if (b64.status === 403) {
          http403Detectado = true;
          ultimoErrorHttp = `HTTP 403 en iframe-fetch para Pago #${pIdx + 1}`;
        } else if (b64.len > 0 && b64.b64) {
          const bufF = Buffer.from(b64.b64, 'base64');
          const mFnF = (b64.cd || '').match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
          const origF = sanitizarNombreArchivo(mFnF ? decodeURIComponent(mFnF[1].replace(/"/g, '')) : fallbackName, fallbackName);
          return { buffer: bufF, filename: origF, expectedContentLength: b64.cl || null };
        }
      }
    }
  }

  const dlPromise = typeof workPage.waitForEvent === 'function'
    ? workPage.waitForEvent('download', { timeout: 15000 }).catch(() => null)
    : Promise.resolve(null);
  const popupPromise = workPage.context && typeof workPage.context === 'function' && typeof workPage.context().waitForEvent === 'function'
    ? workPage.context().waitForEvent('page', { timeout: 15000 }).catch(() => null)
    : Promise.resolve(null);
  const pdfRespPromise = typeof workPage.waitForResponse === 'function'
    ? workPage.waitForResponse(r => {
        const headers = typeof r.headers === 'function' ? r.headers() : {};
        const ct = (headers['content-type'] || '').toLowerCase();
        const cd = (headers['content-disposition'] || '').toLowerCase();
        return r.status() === 403 || (r.status() === 200 && (ct.includes('pdf') || ct.includes('octet-stream') || cd.includes('attachment') || cd.includes('.pdf')));
      }, { timeout: 15000 }).catch(() => null)
    : Promise.resolve(null);

  if (typeof btn.click === 'function') {
    await btn.click({ timeout: 10000 });
  }

  const race = await Promise.race([
    dlPromise.then(v => (v ? { kind: 'download', val: v } : null)),
    popupPromise.then(v => (v ? { kind: 'popup', val: v } : null)),
    pdfRespPromise.then(v => (v ? { kind: 'response', val: v } : null))
  ]);

  if (race && race.kind === 'download') {
    const dl = race.val;
    const orig = sanitizarNombreArchivo((typeof dl.suggestedFilename === 'function' ? dl.suggestedFilename() : '') || fallbackName, fallbackName);
    const tmpFile = path.join(os.tmpdir(), `_secop_pago_${Date.now()}_${Math.random().toString(16).slice(2)}_${orig}`);
    try {
      await dl.saveAs(tmpFile);
      const buf = fs.existsSync(tmpFile) ? fs.readFileSync(tmpFile) : Buffer.alloc(0);
      return { buffer: buf, filename: orig, expectedContentLength: null };
    } finally {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_e) {}
    }
  }

  if (race && race.kind === 'popup') {
    const pop = race.val;
    try {
      const popDl = await pop.waitForEvent('download', { timeout: 12000 }).catch(() => null);
      if (popDl) {
        const orig = sanitizarNombreArchivo(popDl.suggestedFilename() || fallbackName, fallbackName);
        const tmpFile = path.join(os.tmpdir(), `_secop_pop_${Date.now()}_${Math.random().toString(16).slice(2)}_${orig}`);
        try {
          await popDl.saveAs(tmpFile);
          const buf = fs.existsSync(tmpFile) ? fs.readFileSync(tmpFile) : Buffer.alloc(0);
          return { buffer: buf, filename: orig, expectedContentLength: null };
        } finally {
          try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_e) {}
        }
      }
      await pop.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => null);
      const popUrl = pop.url();
      if (popUrl && !popUrl.startsWith('about:')) {
        const resp = await workPage.context().request.get(popUrl).catch(() => null);
        if (resp) {
          if (resp.status() === 403) {
            throw crearErrorConCodigo('HTTP_403', 'Acceso denegado (403) en popup de Plan de Pagos');
          }
          if (resp.ok()) {
            const headers = resp.headers();
            const cl = parseInt(headers['content-length'] || '0', 10) || null;
            const buf = await resp.body();
            const cd = headers['content-disposition'] || '';
            const mFn = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
            const orig = sanitizarNombreArchivo(mFn ? decodeURIComponent(mFn[1].replace(/"/g, '')) : fallbackName, fallbackName);
            return { buffer: buf, filename: orig, expectedContentLength: cl };
          }
        }
      }
    } finally {
      await pop.close().catch(() => {});
    }
  }

  if (race && race.kind === 'response') {
    const resp = race.val;
    if (resp.status() === 403) {
      throw crearErrorConCodigo('HTTP_403', `Acceso denegado (403) al descargar adjunto de Pago #${pIdx + 1}`);
    }
    const headers = typeof resp.headers === 'function' ? resp.headers() : {};
    const cl = parseInt(headers['content-length'] || '0', 10) || null;
    const buf = await resp.body().catch(() => Buffer.alloc(0));
    const cd = headers['content-disposition'] || '';
    const mFn = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
    const orig = sanitizarNombreArchivo(mFn ? decodeURIComponent(mFn[1].replace(/"/g, '')) : fallbackName, fallbackName);
    return { buffer: buf, filename: orig, expectedContentLength: cl };
  }

  if (http403Detectado) {
    throw crearErrorConCodigo('HTTP_403', ultimoErrorHttp || `Acceso denegado (403) en Plan de Pagos (Pago #${pIdx + 1})`);
  }

  throw crearErrorConCodigo('DESCARGA_NO_VERIFICADA', ultimoErrorHttp || `Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] no produjo PDF`);
}

async function descargarPlanDePagos({
  workPage,
  outputDir,
  codigoContrato,
  hashesVistos,
  resultadosDescarga,
  archivosDescargados,
  archivosOriginales,
  screenshotsDir = SCREENSHOTS_DIR,
  logger = log,
  maxIntentos = 2,
  delayMs = 400,
  esperarFn = esperar,
  minBytes = MIN_PDF_BYTES,
  requireEof = true
}) {
  const resumenPagos = {
    pagosDetectados: 0,
    encontrados: 0,
    descargados: 0,
    fallidos: 0,
    duplicados: 0
  };

  const invoiceLinks = workPage.locator('[id^="lnkInvoiceDetailLinkGen_"]');
  const totalPagos = await invoiceLinks.count().catch(() => 0);
  resumenPagos.pagosDetectados = totalPagos;
  if (totalPagos === 0) return resumenPagos;

  logger.info(`Sección 7 Plan de Pagos: ${totalPagos} pago(s) encontrados. Inspeccionando Detalle del pago...`);

  let prevIframeUrl = '';
  let prevFirstOnclick = '';

  for (let pIdx = 0; pIdx < totalPagos; pIdx++) {
    const detLink = workPage.locator(`#lnkInvoiceDetailLinkGen_${pIdx}`).first();
    if ((await detLink.count().catch(() => 0)) === 0) continue;

    logger.info(`Plan de Pagos: abriendo Detalle de Pago #${pIdx + 1}...`);
    await detLink.click({ force: true }).catch(() => {});

    const iframeLoc = workPage.locator('#ContractInvoiceId_iframe').first();
    await iframeLoc.waitFor({ state: 'visible', timeout: 15000 }).catch(() => null);

    const invFrame = workPage.frameLocator('#ContractInvoiceId_iframe');
    const dlBtns = invFrame.locator('a:has-text("Descargar"), a[title*="Descargar"], button:has-text("Descargar"), input[value*="Descargar"]');

    // Si es un pago posterior (#2, #3...), esperar a que el iframe recargue un pago distinto al anterior
    if (pIdx > 0 && (prevIframeUrl || prevFirstOnclick) && typeof workPage.waitForTimeout === 'function') {
      let cambioDetectado = false;
      for (let intentoSync = 0; intentoSync < 16; intentoSync++) {
        await workPage.waitForTimeout(500);
        const curFrame = typeof workPage.frames === 'function'
          ? workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /ContractInvoiceEdit/i.test(f.url()))
          : null;
        const curUrl = curFrame ? curFrame.url() : '';
        const curOnclick = await dlBtns.first().getAttribute('onclick', { timeout: 1000 }).catch(() => '');
        if ((curUrl && curUrl !== prevIframeUrl) || (curOnclick && curOnclick !== prevFirstOnclick)) {
          cambioDetectado = true;
          break;
        }
      }
      logger.info(`Plan de Pagos (Pago #${pIdx + 1}): sincronización de iframe cambioDetectado=${cambioDetectado}.`);
    } else if (typeof workPage.waitForTimeout === 'function') {
      await workPage.waitForTimeout(2500);
    }

    await dlBtns.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => null);

    const cnt = await dlBtns.count().catch(() => 0);
    logger.info(`Plan de Pagos (Pago #${pIdx + 1}): ${cnt} enlace(s) "Descargar" encontrados en #ContractInvoiceId_iframe.`);

    let descargadosPago = 0;
    for (let j = 0; j < cnt; j++) {
      const btn = dlBtns.nth(j);
      const meta = await btn.evaluate(el => ({
        tag: el.tagName,
        id: el.id || '',
        txt: (el.innerText || el.value || '').trim().slice(0, 60),
        title: el.getAttribute('title') || '',
        href: el.getAttribute('href') || '',
        onclick: (el.getAttribute('onclick') || '').slice(0, 260),
        visible: !!(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length))
      })).catch(() => ({}));

      logger.info(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}]: ${JSON.stringify(meta)}`);
      if (!meta.visible) continue;
      if (!esControlSoloLectura(meta)) {
        logger.warn(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] omitido por política de solo lectura.`);
        continue;
      }

      if (j === 0) {
        const curFrameNow = typeof workPage.frames === 'function'
          ? workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /ContractInvoiceEdit/i.test(f.url()))
          : null;
        prevIframeUrl = curFrameNow ? curFrameNow.url() : prevIframeUrl;
        if (meta.onclick) prevFirstOnclick = meta.onclick;
      }

      resumenPagos.encontrados++;
      const rowDocName = await invFrame.locator(`#spnSupplierDocumentNameValue_${j}`).innerText({ timeout: 1500 }).catch(() => '');
      const nombreEsperado = sanitizarNombreArchivo((rowDocName || '').trim(), `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`);

      const intentoRes = await ejecutarConReintentoControlado(async () => {
        if (typeof btn.scrollIntoViewIfNeeded === 'function') {
          await btn.scrollIntoViewIfNeeded().catch(() => {});
        }
        const descarga = await intentarDescargarAdjuntoPago({
          workPage,
          invFrame,
          btn,
          meta,
          pIdx,
          j,
          rowDocName,
          logger
        });

        const guardado = guardarPdfConDeduplicacion({
          buffer: descarga.buffer,
          outputDir,
          nombreArchivo: `${codigoContrato}_PAGO${pIdx + 1}_${descarga.filename}`,
          hashesVistos,
          expectedContentLength: descarga.expectedContentLength,
          minBytes,
          requireEof
        });

        if (!guardado.ok) {
          throw crearErrorConCodigo(guardado.codigo, guardado.error);
        }
        return guardado;
      }, {
        maxIntentos,
        delayMs,
        esperarFn,
        onRetry: (n, err) => logger.warn(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] reintento ${n}: ${err.message}`)
      });

      if (intentoRes.ok) {
        const guardado = intentoRes.valor;
        if (guardado.duplicado) {
          resumenPagos.duplicados++;
          descargadosPago++;
          resultadosDescarga.push({
            indice: `PAGO-${pIdx + 1}-${j}`,
            nombre: guardado.nombre,
            tamano_bytes: guardado.tamano_bytes,
            sha256: guardado.sha256,
            exito: true,
            duplicado: true,
            error: null,
            intentos: intentoRes.intentos
          });
          logger.info(`Plan de Pagos (Pago #${pIdx + 1}) duplicado SHA-256 omitido: ${guardado.nombre}`);
        } else {
          resumenPagos.descargados++;
          descargadosPago++;
          archivosDescargados.push({
            nombre: guardado.nombre,
            ruta: guardado.ruta,
            tamano: guardado.tamano_bytes,
            sha256: guardado.sha256,
            seccion: 'PLAN_DE_PAGOS'
          });
          archivosOriginales.push({
            seccion: 'PLAN_DE_PAGOS',
            nombre: guardado.nombre,
            ruta: guardado.ruta,
            sha256: guardado.sha256,
            tamano_bytes: guardado.tamano_bytes
          });
          resultadosDescarga.push({
            indice: `PAGO-${pIdx + 1}-${j}`,
            nombre: guardado.nombre,
            tamano_bytes: guardado.tamano_bytes,
            sha256: guardado.sha256,
            exito: true,
            duplicado: false,
            error: null,
            intentos: intentoRes.intentos
          });
          logger.info(`Plan de Pagos (Pago #${pIdx + 1}) descargado: ${guardado.nombre} (${guardado.tamano_bytes} bytes)`);
        }
      } else {
        resumenPagos.fallidos++;
        resultadosDescarga.push({
          indice: `PAGO-${pIdx + 1}-${j}`,
          nombre: nombreEsperado,
          tamano_bytes: 0,
          exito: false,
          error: intentoRes.error,
          codigoError: intentoRes.codigoError,
          intentos: intentoRes.intentos
        });
        logger.warn(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] falló tras ${intentoRes.intentos} intento(s): ${intentoRes.error}`);
      }
    }

    if (descargadosPago === 0 && typeof workPage.frames === 'function') {
      const rawFrame = workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /Invoice/i.test(f.url()));
      if (rawFrame) {
        const fHtml = await rawFrame.content().catch(() => '');
        if (fHtml) {
          try {
            const diagDir = process.env.SCREENSHOTS_PATH || screenshotsDir;
            fs.mkdirSync(diagDir, { recursive: true });
            fs.writeFileSync(path.join(diagDir, 'secop_pago_iframe.html'), fHtml);
          } catch (_e) {}
        }
      }
    }

    const closeBtn = workPage.locator('#ContractInvoiceId_close, a.ui-dialog-titlebar-close, .ui-dialog-titlebar-close, button[title="Close"], button[title="Cerrar"], [id*="Invoice"][id*="Close"]').first();
    if ((await closeBtn.count().catch(() => 0)) > 0) {
      await closeBtn.click({ force: true }).catch(() => {});
    } else {
      const innerClose = invFrame.locator('input[value="Cerrar"], button:has-text("Cerrar"), a:has-text("Cerrar"), #btnClose, #btnCancel').first();
      if (innerClose && typeof innerClose.count === 'function' && (await innerClose.count().catch(() => 0)) > 0) {
        await innerClose.click({ force: true }).catch(() => {});
      } else if (workPage.keyboard && typeof workPage.keyboard.press === 'function') {
        await workPage.keyboard.press('Escape').catch(() => {});
      }
    }
    await iframeLoc.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => null);
    if (typeof workPage.waitForTimeout === 'function') {
      await workPage.waitForTimeout(800);
    }
  }

  return resumenPagos;
}

async function detectarBloqueoAutenticacionSecop(page) {
  const resultado = await page.evaluate(() => {
    const visible = el => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0;
    };

    const texto = Array.from(
      document.querySelectorAll('div, span, p, label, h1, h2, h3')
    )
      .filter(visible)
      .map(el => (el.innerText || '').trim())
      .filter(t => t.length > 0 && t.length < 250)
      .join(' ')
      .toLowerCase();

    const desafio = Array.from(
      document.querySelectorAll(
        'iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], .g-recaptcha, .h-captcha, .cf-turnstile'
      )
    ).some(visible);

    const mfa = /introduzca el c[oó]digo de verificaci[oó]n|ingrese el c[oó]digo de verificaci[oó]n|c[oó]digo de autenticaci[oó]n|verificaci[oó]n en dos pasos|autenticaci[oó]n de dos factores/i.test(texto);
    const captcha = /resuelva el captcha|complete el captcha|verifique que es humano|marque la casilla no soy un robot/i.test(texto);
    const authFailed = /usuario o contrase[nñ]a incorrect|credenciales inv[aá]lidas|cuenta bloqueada|invalid username or password/i.test(texto);

    return { desafio, mfa, captcha, authFailed };
  });

  if (resultado.mfa || resultado.captcha) {
    return {
      tipo: 'SECOP_MFA_OR_CAPTCHA_REQUIRED',
      detalle: 'SECOP II requiere verificacion humana. No se intenta evadir el control.'
    };
  }

  if (resultado.authFailed) {
    return {
      tipo: 'SECOP_AUTH_FAILED',
      detalle: 'SECOP II rechazo las credenciales o bloqueo la cuenta.'
    };
  }

  return null;
}

async function descargarDocumentosSecop(codigoContrato, outputDir, options = {}) {
  const secopAccess = evaluateSecopAccess();
  if (!secopAccess.allowed || process.env.SIMULATION_MODE === 'true') {
    const code = !secopAccess.allowed ? secopAccess.code : 'SIMULATION_MODE';
    log.warn(`🚫 Conexión externa a SECOP II bloqueada (${code}) para contrato ${codigoContrato}`);
    throw new Error(`Integración externa SECOP II bloqueada (${code})`);
  }

  const SECOP_URL = process.env.SECOP_URL || 'https://community.secop.gov.co/STS/Users/Login/Index';
  const SECOP_USER = process.env.SECOP_USER || '';
  const SECOP_PASSWORD = process.env.SECOP_PASSWORD || '';
  const SECOP_ENTITY_NAME = (process.env.SECOP_ENTITY_NAME || 'GOBERNACIÓN DEL CAUCA').trim();
  const SECOP_PROFILE_LABEL = (process.env.SECOP_PROFILE_LABEL || '').trim();
  if (!SECOP_USER || !SECOP_PASSWORD) {
    throw new Error('SECOP_CREDENTIALS_MISSING: Configure SECOP_USER y SECOP_PASSWORD en el entorno antes de conectar a SECOP II');
  }

  const defaultTimeout = parseInt(process.env.SECOP_TIMEOUT_MS || '60000', 10) || 60000;
  const defaultHeadless = process.env.SECOP_HEADLESS !== 'false';
  const { headless = defaultHeadless, timeout = defaultTimeout, onProgress = null } = options;
  const reportProgress = async (pct, detalle) => {
    if (typeof onProgress === 'function') {
      try { await onProgress(pct, detalle); } catch (_e) {}
    }
  };

  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  log.info(`Iniciando descarga para contrato: ${codigoContrato}`, { contrato: codigoContrato });

  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 720 }
  });

  const page = await context.newPage();
  let workPage = page;
  page.on('response', response => {
    const url = response.url();
    if (response.status() >= 400 || url.includes('Search') || url.includes('Login') || url.includes('CompanySelectedIndexChanged') || url.includes('ChooseInformation')) {
      log.info(`[NETWORK] ${response.request().method()} ${url} - Status: ${response.status()}`);
    }
  });

  page.setDefaultTimeout(timeout);

  const archivosDescargados = [];
  const archivosOriginales = [];
  const hashesVistos = cargarHashesExistentes(outputDir);
  const hashesOriginales = new Map(hashesVistos);

  try {
    if (!isRestrictedEnvironment() && process.env.SECOP_LEGACY_CACHE === 'true') {
      const legacyFiles = ['Supervisor.pdf', 'Contratista.pdf', 'Pago.pdf', 'Contrato.pdf'];
      const faltantes = legacyFiles.filter(f => !fs.existsSync(path.join(outputDir, `${codigoContrato}_${f}`)));
      if (faltantes.length === 0) {
        log.info(`Caché legado explícito habilitado: documentos presentes para ${codigoContrato}.`);
        return {
          exito: true,
          descargasExitosas: legacyFiles.length,
          totalDocumentos: legacyFiles.length,
          rutaBase: outputDir,
          screenshots: []
        };
      }
    }

    // Paso 1: Login en SECOP II (solo lectura)
    await conReintentos(async () => {
      log.info('Paso 1: Navegando a Login SECOP II...');
      const loginUrl = SECOP_URL.includes('Login/Index') ? SECOP_URL : 'https://community.secop.gov.co/STS/Users/Login/Index';
      const loginResponse = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const loginStatus = loginResponse ? loginResponse.status() : 0;

      if (loginStatus === 403) {
        throw crearErrorConCodigo('SECOP_HTTP_403', 'SECOP II rechazo el acceso HTTP. Verificar autorizacion del servicio.');
      }
      if (loginStatus >= 400) {
        throw crearErrorConCodigo('SECOP_HTTP_ERROR', `HTTP ${loginStatus} al acceder al formulario SECOP II`);
      }

      try {
        await page.waitForSelector('#txtUserName', { state: 'attached', timeout: 15000 });
      } catch (_selErr) {
        throw new Error('SECOP_SELECTOR_NOT_FOUND: No se encontró el selector de usuario (#txtUserName) en la pantalla de login');
      }

      const userInput = await page.$('#txtUserName');
      await userInput.fill(SECOP_USER, { force: true });

      const passInput = await page.$('#txtPassword');
      if (!passInput) {
        throw new Error('SECOP_SELECTOR_NOT_FOUND: No se encontró el selector de contraseña (#txtPassword)');
      }
      await passInput.fill(SECOP_PASSWORD, { force: true });

      const loginBtn = await page.$('#btnIngresar');
      if (loginBtn) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => log.warn('Timeout waiting for nav after login (might be SPA)')),
          loginBtn.click()
        ]);
      } else {
        await passInput.press('Enter');
      }

      await page.waitForTimeout(1500);
      const postBlock = await detectarBloqueoAutenticacionSecop(page);
      if (postBlock) {
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `secop_auth_blocked_${Date.now()}.png`), fullPage: true }).catch(() => null);
        throw new Error(`${postBlock.tipo}: ${postBlock.detalle}`);
      }

      const postLoginSelectors = [
        '.home-dashboard',
        '#UserNameSpan',
        ':has-text("Seleccionar la Entidad Estatal")',
        '#divEntitySelection',
        '#quickSearchGlobal'
      ];
      if (SECOP_PROFILE_LABEL) {
        postLoginSelectors.push(`:has-text("${SECOP_PROFILE_LABEL.replace(/"/g, '')}")`);
      }

      try {
        await page.waitForSelector(postLoginSelectors.join(', '), { state: 'visible', timeout: 30000 });
      } catch (err) {
        const blockCheck = await detectarBloqueoAutenticacionSecop(page);
        if (blockCheck) {
          throw new Error(`${blockCheck.tipo}: ${blockCheck.detalle}`);
        }
        log.warn('No se detectó confirmación visual de login SECOP II, guardando diagnóstico...');
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `debug_login_timeout_${Date.now()}.png`), fullPage: true }).catch(() => null);
        throw new Error(`SECOP_AUTH_OR_SELECTOR_TIMEOUT: ${err.message}`);
      }

      try {
        await page.waitForTimeout(1500);
        const entityNormalized = normalizarTexto(SECOP_ENTITY_NAME).toUpperCase();

        if (SECOP_PROFILE_LABEL) {
          const profileLocator = page.getByText(SECOP_PROFILE_LABEL, { exact: false }).first();
          if (await profileLocator.count() > 0) {
            log.info(`Perfil SECOP configurado detectado ("${SECOP_PROFILE_LABEL}"), abriendo selector de entidad...`);
            await profileLocator.click({ force: true });
            await page.waitForTimeout(1500);

            const entityLink = page.getByText(SECOP_ENTITY_NAME, { exact: false }).first();
            if (await entityLink.count() > 0) {
              log.info(`Seleccionando entidad configurada "${SECOP_ENTITY_NAME}"...`);
              await Promise.all([
                page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null),
                entityLink.click({ force: true })
              ]);
            }
          }
        }

        const entitySelects = await page.$$('select');
        let optionFound = false;
        for (const select of entitySelects) {
          const optionsList = await select.$$eval('option', opts => opts.map(o => ({ value: o.value, text: o.textContent || '' })));
          const matchOpt = optionsList.find(o => normalizarTexto(o.text).toUpperCase().includes(entityNormalized));
          if (matchOpt) {
            await select.selectOption(matchOpt.value);
            optionFound = true;
            log.info(`Entidad "${SECOP_ENTITY_NAME}" seleccionada en <select>. Esperando actualización AJAX...`);
            await page.waitForResponse(resp => resp.url().includes('CompanySelectedIndexChanged') && resp.status() === 200, { timeout: 15000 }).catch(() => log.warn('Timeout esperando CompanySelectedIndexChanged'));
            await page.waitForTimeout(1500);

            const entrarBtn = page.locator('#btnButton1, #btnIngresar, input[value="Entrar"], input[title="Entrar"], button:has-text("Entrar"), a:has-text("Entrar")').first();
            if (await entrarBtn.count() > 0) {
              await Promise.all([
                page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null),
                entrarBtn.click({ force: true })
              ]);
            }
            break;
          }
        }

        if (!optionFound) {
          log.info(`Sin selector desplegable adicional para entidad "${SECOP_ENTITY_NAME}" (cuenta ya posicionada en contexto activo).`);
        }
      } catch (err) {
        log.warn(`Advertencia durante selección de entidad SECOP II: ${err.message}`);
      }

      log.info('Login y contexto SECOP II preparados correctamente (solo lectura).');
    }, {
      operacion: 'Login SECOP II',
      maxRetries: 1
    });

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_login_${codigoContrato}.png`),
      fullPage: false
    });
    await reportProgress(15, 'Login SECOP II');

    // Paso 2: Buscar contrato
    await conReintentos(async () => {
      try {
        log.info(`Paso 2: Buscando contrato ${codigoContrato}... URL actual: ${page.url()}`);
        const searchInput = await page.waitForSelector('#quickSearchGlobal', { state: 'attached', timeout: 15000 });
        await searchInput.fill(codigoContrato, { force: true });
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `secop_search_before_${Date.now()}.png`) });
        await searchInput.press('Enter', { force: true });
        await page.waitForTimeout(5000);

        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `secop_search_results_${Date.now()}.png`) });
        fs.writeFileSync(path.join(SCREENSHOTS_DIR, `secop_search_results_${Date.now()}.html`), await page.content());

        const diagInfo = { url_antes: page.url(), title_antes: await page.title() };
        const detalleLink = page.locator(`tr:has-text("${codigoContrato}") a[title="Detalle"], tr:has-text("${codigoContrato}") a:has-text("Detalle")`).first();

        if (await detalleLink.count() === 0) {
          log.error(`SECOP_CONTRACT_NOT_FOUND: No se encontró el enlace Detalle para el contrato ${codigoContrato}`);
          throw new Error(`SECOP_CONTRACT_NOT_FOUND: No se encontró el enlace Detalle en SECOP II para el contrato ${codigoContrato}`);
        }

        diagInfo.href = await detalleLink.getAttribute('href');
        const popupPromise = page.waitForEvent('popup', { timeout: 15000 }).catch(() => null);
        const mainNavPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);

        await detalleLink.click();
        const results = await Promise.all([popupPromise, mainNavPromise]);
        await page.waitForTimeout(5000);

        const activePage = results[0] || page;
        workPage = activePage;

        diagInfo.url_despues = activePage.url();
        diagInfo.title_despues = await activePage.title();
        diagInfo.tipo_nav = results[0] ? 'NUEVA_PESTANA' : (results[1] !== null ? 'MAIN_FRAME' : 'SIN_NAVEGACION_DETECTADA');
        diagInfo.iframes_despues = activePage.frames().length;

        fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'nav_diagnostico.json'), JSON.stringify(diagInfo, null, 2));
        await activePage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'nav_despues.png'), fullPage: true });
        fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'nav_despues.html'), await activePage.content());
      } catch (err) {
        log.warn('Falla en Paso 2. URL actual: ' + page.url() + ' | Error: ' + err.message);
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'debug_falla_paso2_url.png'), fullPage: true }).catch(() => null);
        throw err;
      }
    }, {
      operacion: 'Buscar contrato SECOP II',
      maxRetries: 3
    });

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_contrato_${codigoContrato}.png`),
      fullPage: true
    });
    await reportProgress(30, 'Contrato encontrado');

    // Paso 3: Descargar documentos (Sección 5 + Ejecución + Plan de Pagos)
    const resultadosDescarga = [];
    const seccionesNoVerificadas = [];
    let documentosEncontrados = 0;
    let documentosDescargados = 0;
    let documentosFallidos = 0;
    let documentosDuplicados = 0;
    let seccion5Resumen = null;

    try {
      // Paso 3A: Sección 5 (Documentos del contrato)
      await reportProgress(45, 'Sección 5');
      try {
        log.info("Navegando a la sección 5 'Documentos del contrato' (modo solo lectura)...");
        seccion5Resumen = await descubrirYDescargarSeccion5({
          workPage,
          outputDir,
          codigoContrato,
          hashesVistos,
          hashesOriginales,
          resultadosDescarga,
          archivosOriginales,
          screenshotsDir: SCREENSHOTS_DIR,
          logger: log
        });
        documentosEncontrados += seccion5Resumen.encontrados;
        documentosDescargados += seccion5Resumen.descargados;
        documentosFallidos += seccion5Resumen.fallidos;
        documentosDuplicados += seccion5Resumen.duplicados;

        if (!seccion5Resumen.verificada) {
          seccionesNoVerificadas.push({
            seccion: 'SECCION_5',
            estado: seccion5Resumen.estado,
            motivo: seccion5Resumen.motivo || 'S5_NO_VERIFICADA'
          });
        }
      } catch (err5) {
        log.warn('Advertencia en Sección 5 (Documentos del contrato): ' + err5.message);
        seccion5Resumen = {
          estado: 'NO_VERIFICADA',
          verificada: false,
          motivo: `S5_ERROR: ${err5.message}`,
          encontrados: 0,
          descargados: 0,
          fallidos: 0,
          duplicados: 0
        };
        seccionesNoVerificadas.push({
          seccion: 'SECCION_5',
          estado: 'NO_VERIFICADA',
          motivo: seccion5Resumen.motivo
        });
      }

      // Paso 3B: Sección 7 (Ejecución del contrato)
      await reportProgress(65, 'Ejecución S7');
      log.info("Navegando a la sección 'Ejecución del contrato' (modo solo lectura)...");
      const cargaS7 = await esperarSeccion7Segura(workPage, { logger: log });
      if (!cargaS7.disponible) {
        log.warn(`Sección 7 'Ejecución del contrato' no verificable (${cargaS7.motivo}). Registrada como cobertura no verificada.`);
        try {
          if (typeof workPage.content === 'function') {
            fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
            fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'secop_s7_debug.html'), await workPage.content());
          }
        } catch (_e) {}
        seccionesNoVerificadas.push({
          seccion: 'SECCION_7',
          estado: 'NO_VERIFICADA',
          motivo: cargaS7.motivo || 'S7_NO_CARGADA'
        });
      } else {
        log.info('Sección de Ejecución del contrato abierta.');
      }

      const downloadLinks = workPage.locator('[id^="lnkDownloadExecutionDocument_"]');
      const count = await downloadLinks.count();
      documentosEncontrados += count;
      log.info(`Se encontraron ${count} documentos de ejecución para descargar.`);

      for (let i = 0; i < count; i++) {
        const link = downloadLinks.nth(i);
        log.info(`Intentando descargar documento de ejecución ${i}...`);

        const intentoRes = await ejecutarConReintentoControlado(async () => {
          const downloadPromise = workPage.waitForEvent('download', { timeout: 30000 });
          await link.click({ force: true });
          const download = await downloadPromise;
          if (!download) {
            throw crearErrorConCodigo('DESCARGA_NO_VERIFICADA', 'No se detectó evento de descarga');
          }

          let suggested = (download.suggestedFilename() || '').trim();
          const esGenericoExec = !suggested || /^download(?:\.[a-z0-9]{1,5})?$/i.test(suggested) || !path.extname(suggested);
          if (esGenericoExec) {
            const nombreFila = await link.evaluate(el => {
              const row = el.closest('tr');
              if (!row) return '';
              const textos = Array.from(row.querySelectorAll('td, span, a'))
                .map(n => (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim())
                .filter(t => t.length >= 4 && t.length <= 160)
                .filter(t => !/^(?:descargar|ver|detalle|eliminar|editar|si|no|\d+(?:[.,]\d+)?\s*(?:kb|mb|bytes?)|\d{1,2}\/\d{1,2}\/\d{2,4}.*)$/i.test(t));
              const conPdf = textos.find(t => /\.pdf$/i.test(t));
              return conPdf || textos[0] || '';
            }).catch(() => '');
            suggested = nombreFila || `Documento_${i}.pdf`;
          }
          suggested = sanitizarNombreArchivo(suggested, `Documento_${i}.pdf`);
          if (!/\.pdf$/i.test(suggested)) suggested = `${suggested}.pdf`;

          const tmpPath = guardarUnicoPath(outputDir, `_tmp_exec_${codigoContrato}_${suggested}`);
          try {
            await download.saveAs(tmpPath);
            const buf = fs.readFileSync(tmpPath);
            const guardado = guardarPdfConDeduplicacion({
              buffer: buf,
              outputDir,
              nombreArchivo: `${codigoContrato}_Doc${i}_${suggested}`,
              hashesVistos
            });
            if (!guardado.ok) {
              throw crearErrorConCodigo(guardado.codigo, guardado.error);
            }
            return guardado;
          } finally {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_e) {}
          }
        }, {
          maxIntentos: 2,
          delayMs: 400,
          onRetry: (n, err) => log.warn(`Documento ejecución ${i} reintento ${n}: ${err.message}`)
        });

        if (intentoRes.ok) {
          const guardado = intentoRes.valor;
          if (guardado.duplicado) {
            documentosDuplicados++;
            log.info(`Documento ${i} duplicado SHA-256 omitido: ${guardado.nombre}`);
          } else {
            documentosDescargados++;
            archivosOriginales.push({
              seccion: 'EJECUCION',
              nombre: guardado.nombre,
              ruta: guardado.ruta,
              sha256: guardado.sha256,
              tamano_bytes: guardado.tamano_bytes
            });
            log.info(`Documento ${i} descargado exitosamente: ${guardado.nombre} (${guardado.tamano_bytes} bytes)`);
          }
          resultadosDescarga.push({
            indice: i,
            nombre: guardado.nombre,
            tamano_bytes: guardado.tamano_bytes,
            sha256: guardado.sha256,
            exito: true,
            duplicado: guardado.duplicado,
            error: null,
            intentos: intentoRes.intentos
          });
        } else {
          log.error(`Error descargando documento ${i}: ${intentoRes.error}`);
          documentosFallidos++;
          resultadosDescarga.push({
            indice: i,
            nombre: `Documento_${i}`,
            tamano_bytes: 0,
            exito: false,
            error: intentoRes.error,
            codigoError: intentoRes.codigoError,
            intentos: intentoRes.intentos
          });
        }
      }

      // Paso 3C: Plan de Pagos (Sección 7)
      await reportProgress(85, 'Plan de Pagos');
      try {
        const resumenPagos = await descargarPlanDePagos({
          workPage,
          outputDir,
          codigoContrato,
          hashesVistos,
          resultadosDescarga,
          archivosDescargados,
          archivosOriginales,
          screenshotsDir: SCREENSHOTS_DIR,
          logger: log
        });
        documentosEncontrados += resumenPagos.encontrados;
        documentosDescargados += resumenPagos.descargados;
        documentosFallidos += resumenPagos.fallidos;
        documentosDuplicados += resumenPagos.duplicados;
      } catch (pagoErr) {
        log.warn(`Advertencia en Plan de Pagos (Sección 7): ${pagoErr.message}`);
        seccionesNoVerificadas.push({
          seccion: 'PLAN_DE_PAGOS',
          estado: 'NO_VERIFICADA',
          motivo: `PLAN_PAGOS_ERROR: ${pagoErr.message}`
        });
      }
    } catch (err) {
      log.warn('Falla en Paso 3: ' + err.message);
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `debug_falla_paso3_${Date.now()}.png`), fullPage: true }).catch(() => null);
      throw err;
    }

    // Paso 4: Verificación final
    const resumenFinal = evaluarResultadoDescarga({
      resultadosDescarga,
      documentosEncontrados,
      documentosDescargados,
      documentosFallidos,
      documentosDuplicados,
      seccionesNoVerificadas,
      seccion5: seccion5Resumen,
      archivosOriginales
    });

    log.info(
      `Descarga completada. Resumen: Encontrados=${resumenFinal.encontrados}, Descargados=${resumenFinal.descargados}, Duplicados=${resumenFinal.duplicados}, Fallidos=${resumenFinal.fallidos}, CoberturaNoVerificada=${resumenFinal.coberturaNoVerificada}, Exito=${resumenFinal.exito}`
    );

    if (resumenFinal.fallidos > 0) {
      const fallidosStr = resultadosDescarga.filter(d => !d.exito).map(d => `Doc ${d.indice}: ${d.error}`).join('; ');
      log.warn(`Documentos con error: ${fallidosStr}`);
    }

    await reportProgress(100, 'Descarga lista');
    return resumenFinal;
  } catch (error) {
    log.error(`Error fatal en descarga SECOP II: ${error.message}`);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_error_${codigoContrato}_${Date.now()}.png`),
      fullPage: true
    }).catch(() => null);
    throw error;
  } finally {
    await browser.close();
    log.info('Navegador cerrado');
  }
}

// --- Ejecución directa desde CLI ---
if (require.main === module) {
  const args = process.argv.slice(2);
  const contratoIdx = args.indexOf('--contrato');
  const outputIdx = args.indexOf('--output');

  if (contratoIdx === -1) {
    console.error('Uso: node secop-download.js --contrato "CODIGO" [--output "./downloads"]');
    process.exit(1);
  }

  const contrato = args[contratoIdx + 1];
  const output = outputIdx !== -1 ? args[outputIdx + 1] : './downloads';

  descargarDocumentosSecop(contrato, output, { headless: true })
    .then(result => {
      console.log('\n=== Resultado ===');
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.exito ? 0 : 1);
    })
    .catch(err => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}

function filtrarEnlacesPorPoliticaCuentas(candidatos = [], cuentasSolicitadas, tipoDocumental) {
  const plan = CuentaCobroPolicy.calcularPlanCuentaCobro(cuentasSolicitadas);
  return {
    plan,
    ...CuentaCobroPolicy.seleccionarDocumentosSegunPolitica(candidatos, plan, tipoDocumental)
  };
}

module.exports = {
  descargarDocumentosSecop,
  descubrirYDescargarSeccion5,
  descargarPlanDePagos,
  esperarSeccion5Segura,
  esperarSeccion7Segura,
  extraerPdfsDeZip,
  extraerPdfsRequeridosDeZip,
  extraerPdfsDeArchivoComprimido,
  guardarPdfConDeduplicacion,
  conservarArchivoOriginal,
  validarIntegridadPdf,
  calcularSha256Buffer,
  calcularSha256Archivo,
  cargarHashesExistentes,
  esControlSoloLectura,
  esCandidatoDescargaS5,
  clasificarNombreDocumento,
  ejecutarConReintentoControlado,
  evaluarResultadoDescarga,
  filtrarEnlacesPorPoliticaCuentas
};
