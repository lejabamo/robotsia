const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const pdfParse = require('pdf-parse');

const execFileAsync = promisify(execFile);

const MESES_ES = Object.freeze({
  ene: '01', enero: '01',
  feb: '02', febrero: '02',
  mar: '03', marzo: '03',
  abr: '04', abril: '04',
  may: '05', mayo: '05',
  jun: '06', junio: '06',
  jul: '07', julio: '07',
  ago: '08', agosto: '08',
  sep: '09', sept: '09', septiembre: '09', setiembre: '09',
  oct: '10', octubre: '10',
  nov: '11', noviembre: '11',
  dic: '12', diciembre: '12'
});

const STOPWORDS_OBJETO = new Set([
  'para', 'como', 'con', 'del', 'las', 'los', 'una', 'uno', 'unos', 'unas',
  'por', 'que', 'sus', 'sobre', 'entre', 'hacia', 'desde', 'hasta', 'segun',
  'marco', 'proyecto', 'contrato', 'prestacion', 'servicios'
]);

const TIPOS_OBJETIVO_COTEJO = Object.freeze([
  'ACTA_INICIO',
  'CLAUSULADO_CONTRATO',
  'REGISTRO_PRESUPUESTAL',
  'CDP',
  'ESTUDIOS_PREVIOS'
]);

function normalizarTextoComparacion(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSnippet(texto, index, length = 140) {
  const start = Math.max(0, index - 60);
  const end = Math.min(texto.length, index + length);
  return texto.slice(start, end).replace(/\s+/g, ' ').trim();
}

function isValidDateParts(y, m, d) {
  const yr = Number(y);
  const mo = Number(m);
  const da = Number(d);
  return yr >= 2000 && yr <= 2100 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31;
}

function extraerFechasDeTexto(txt) {
  const texto = String(txt || '');
  const resultados = [];
  const seen = new Set();

  const pushFecha = (iso, raw, index) => {
    const key = `${iso}@${index}`;
    if (!seen.has(key)) {
      seen.add(key);
      resultados.push({
        iso,
        raw,
        index,
        snippet: buildSnippet(texto, index)
      });
    }
  };

  // 1. YYYY/MM/DD o YYYY-MM-DD
  const ymdRegex = /\b(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})\b/g;
  for (const m of texto.matchAll(ymdRegex)) {
    const [raw, y, mo, d] = m;
    if (isValidDateParts(y, mo, d)) {
      pushFecha(`${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, raw, m.index || 0);
    }
  }

  // 2. DD/MM/YYYY o DD-MM-YYYY
  const dmyRegex = /\b(\d{1,2})[\/-](\d{1,2})[\/-](20\d{2})\b/g;
  for (const m of texto.matchAll(dmyRegex)) {
    const [raw, d, mo, y] = m;
    if (isValidDateParts(y, mo, d)) {
      pushFecha(`${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, raw, m.index || 0);
    }
  }

  // 3. Textual en español: "12 de noviembre de 2026" o "22 oct. 2026"
  const mesKeys = Object.keys(MESES_ES).join('|');
  const txtRegex = new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+)?(${mesKeys})\\.?\\s*(?:de(?:l)?\\s+)?(20\\d{2})\\b`, 'gi');
  for (const m of texto.matchAll(txtRegex)) {
    const [raw, d, mesRaw, y] = m;
    const mesNorm = mesRaw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const mo = MESES_ES[mesNorm];
    if (mo && isValidDateParts(y, mo, d)) {
      pushFecha(`${y}-${mo}-${String(d).padStart(2, '0')}`, raw, m.index || 0);
    }
  }

  return resultados;
}

function extraerValoresMonetariosDeTexto(txt) {
  const texto = String(txt || '');
  const resultados = [];
  const moneyRegex = /(?:\$\s*)?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\$\s*\d{4,}(?:[.,]\d{1,2})?/g;

  for (const m of texto.matchAll(moneyRegex)) {
    const raw = m[0].trim();
    // Ignorar años o códigos sueltos con punto como 2.026
    if (/^2\.0\d{2}$/.test(raw)) continue;
    let cleaned = raw.replace(/[$\s]/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replace(/\./g, '');
    } else if (cleaned.includes(',')) {
      cleaned = cleaned.replace(',', '.');
    }
    const valor = Number(cleaned);
    if (Number.isFinite(valor) && valor >= 1000) {
      resultados.push({
        valor,
        raw,
        index: m.index || 0,
        snippet: buildSnippet(texto, m.index || 0)
      });
    }
  }
  return resultados;
}

function limpiarPrefijosObjeto(textoNorm) {
  return String(textoNorm || '')
    .replace(/\bBPIN\s+\d+\b/g, ' ')
    .replace(/\bDC\s+SED\s+CD\s+\d+\s+20\d{2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function calcularSimilitudObjeto(objetoSia, textoDoc) {
  const objNorm = limpiarPrefijosObjeto(normalizarTextoComparacion(objetoSia));
  const docNorm = limpiarPrefijosObjeto(normalizarTextoComparacion(textoDoc));
  if (!objNorm || !docNorm) return 0;
  if (docNorm.includes(objNorm) || objNorm.includes(docNorm)) return 1;

  // Coincidencia de prefijo (común en CDP y RP donde el campo Objeto viene truncado por columna)
  const prefijo = objNorm.slice(0, Math.min(objNorm.length, 70)).trim();
  if (prefijo.length >= 35 && docNorm.includes(prefijo)) {
    return 0.88;
  }

  const tokensObj = Array.from(new Set(
    objNorm.split(' ').filter(t => t.length >= 4 && !STOPWORDS_OBJETO.has(t.toLowerCase()))
  ));
  if (tokensObj.length === 0) return 0;

  let hits = 0;
  for (const tok of tokensObj) {
    if (docNorm.includes(tok)) hits++;
  }
  return Number((hits / tokensObj.length).toFixed(4));
}

function evaluarCampoNombreOCodigo(codigoSia, docs, consolidado) {
  const codigoNorm = normalizarTextoComparacion(codigoSia);
  const [numSolo, anioSolo] = codigoNorm.split(' ');
  const evidencias = [];
  const discrepancias = [];

  const codigoConsolidado = consolidado?.campos?.codigoContrato?.valorNormalizado || consolidado?.campos?.codigoContrato?.valorOriginal;
  if (codigoConsolidado) {
    if (normalizarTextoComparacion(codigoConsolidado) === codigoNorm) {
      evidencias.push({ fuente: 'DATOS_CONSOLIDADOS', estado: 'CONCORDANTE', detalle: `Código consolidado coincide (${codigoConsolidado})` });
    } else {
      discrepancias.push({ fuente: 'DATOS_CONSOLIDADOS', detalle: `Código consolidado "${codigoConsolidado}" difiere de "${codigoSia}"` });
    }
  }

  for (const doc of docs) {
    const docNorm = normalizarTextoComparacion(doc.texto);
    if (!docNorm) continue;
    if (docNorm.includes(codigoNorm)) {
      evidencias.push({ fuente: doc.tipoDocumental, archivo: doc.archivo, estado: 'CONCORDANTE', detalle: `Contiene código exacto ${codigoSia}` });
    } else if (doc.tipoDocumental === 'REGISTRO_PRESUPUESTAL' && numSolo && anioSolo && new RegExp(`CONTRATO\\s+${numSolo}\\b`).test(docNorm) && docNorm.includes(anioSolo)) {
      evidencias.push({ fuente: doc.tipoDocumental, archivo: doc.archivo, estado: 'CONCORDANTE', detalle: `RP referencia Contrato ${numSolo} y vigencia ${anioSolo}` });
    }
  }

  const estado = discrepancias.length > 0
    ? 'DISCREPANCIA'
    : (evidencias.length > 0 ? 'CONCORDANTE' : 'SIN_EVIDENCIA');

  return { campo: 'nombreOCodigo', valorSia: codigoSia, estado, evidencias, discrepancias };
}

function evaluarCampoObjeto(objetoSia, docs, consolidado) {
  const evidencias = [];
  const discrepancias = [];

  const objConsolidado = consolidado?.campos?.objeto?.valorOriginal;
  if (objConsolidado) {
    const simCons = calcularSimilitudObjeto(objetoSia, objConsolidado);
    if (simCons >= 0.78) {
      evidencias.push({ fuente: 'DATOS_CONSOLIDADOS', estado: 'CONCORDANTE', similitud: simCons, detalle: 'Objeto consolidado concordante' });
    } else {
      discrepancias.push({ fuente: 'DATOS_CONSOLIDADOS', similitud: simCons, detalle: `Objeto consolidado tiene similitud baja (${Math.round(simCons * 100)}%)` });
    }
  }

  for (const doc of docs) {
    if (!doc.texto || doc.texto.trim().length < 20) continue;
    const sim = calcularSimilitudObjeto(objetoSia, doc.texto);
    const tieneBloqueObjeto = /\bOBJETO\b/i.test(doc.texto);
    if (sim >= 0.78) {
      evidencias.push({ fuente: doc.tipoDocumental, archivo: doc.archivo, estado: 'CONCORDANTE', similitud: sim, detalle: `Similitud de objeto ${Math.round(sim * 100)}%` });
    } else if (tieneBloqueObjeto && sim < 0.55) {
      discrepancias.push({ fuente: doc.tipoDocumental, archivo: doc.archivo, similitud: sim, detalle: `Bloque OBJETO encontrado con similitud insuficiente (${Math.round(sim * 100)}%)` });
    }
  }

  const estado = discrepancias.length > 0
    ? 'DISCREPANCIA'
    : (evidencias.length > 0 ? 'CONCORDANTE' : 'SIN_EVIDENCIA');

  return { campo: 'objeto', valorSia: objetoSia, estado, evidencias, discrepancias };
}

function evaluarCampoValor(valorSiaObj, docs) {
  const valorObjetivo = valorSiaObj?.valorVigenteNumerico ?? valorSiaObj?.valorInicialNumerico ?? null;
  const valorInicial = valorSiaObj?.valorInicialNumerico ?? valorObjetivo;
  const evidencias = [];
  const discrepancias = [];

  if (valorObjetivo === null) {
    return { campo: 'valor', valorSia: valorSiaObj?.textoOriginal || null, estado: 'SIN_EVIDENCIA', evidencias, discrepancias };
  }

  for (const doc of docs) {
    const montos = extraerValoresMonetariosDeTexto(doc.texto);
    if (montos.length === 0) continue;

    if (doc.tipoDocumental === 'CDP') {
      const maxCdp = Math.max(...montos.map(m => m.valor));
      if (maxCdp + 1 >= valorInicial) {
        evidencias.push({
          fuente: 'CDP',
          archivo: doc.archivo,
          estado: 'COBERTURA_OK',
          valorDetectado: maxCdp,
          detalle: `CDP (${maxCdp.toLocaleString('es-CO')}) cubre el valor del contrato (${valorInicial.toLocaleString('es-CO')})`
        });
      } else {
        discrepancias.push({
          fuente: 'CDP',
          archivo: doc.archivo,
          valorDetectado: maxCdp,
          detalle: `CDP (${maxCdp.toLocaleString('es-CO')}) es inferior al valor del contrato (${valorInicial.toLocaleString('es-CO')})`
        });
      }
      continue;
    }

    const matchExacto = montos.find(m => Math.abs(m.valor - valorInicial) <= 1 || Math.abs(m.valor - valorObjetivo) <= 1);
    if (matchExacto) {
      evidencias.push({
        fuente: doc.tipoDocumental,
        archivo: doc.archivo,
        estado: 'CONCORDANTE',
        valorDetectado: matchExacto.valor,
        detalle: `Valor ${matchExacto.raw} coincide con SIA Observa`
      });
    } else if (doc.tipoDocumental === 'REGISTRO_PRESUPUESTAL') {
      const maxRp = Math.max(...montos.map(m => m.valor));
      discrepancias.push({
        fuente: doc.tipoDocumental,
        archivo: doc.archivo,
        valorDetectado: maxRp,
        detalle: `RP reporta ${maxRp.toLocaleString('es-CO')} y no coincide con SIA (${valorInicial.toLocaleString('es-CO')})`
      });
    }
  }

  const tieneConcordanciaDirecta = evidencias.some(e => e.estado === 'CONCORDANTE');
  const estado = discrepancias.length > 0
    ? 'DISCREPANCIA'
    : ((tieneConcordanciaDirecta || evidencias.length > 0) ? 'CONCORDANTE' : 'SIN_EVIDENCIA');

  return {
    campo: 'valor',
    valorSia: valorSiaObj?.textoOriginal || String(valorObjetivo),
    valorInicialNumerico: valorInicial,
    valorVigenteNumerico: valorObjetivo,
    estado,
    evidencias,
    discrepancias
  };
}

function evaluarCampoFechaContextual({ campo, fechaIso, valorRawSia, docs, consolidadoFecha = null, contextRegex, conflictoRegex }) {
  const evidencias = [];
  const candidatosConflicto = [];

  if (!fechaIso) {
    return { campo, valorSia: valorRawSia || null, estado: 'SIN_EVIDENCIA', evidencias, discrepancias: [] };
  }

  if (consolidadoFecha) {
    const normCons = String(consolidadoFecha).slice(0, 10);
    if (normCons === fechaIso) {
      evidencias.push({ fuente: 'DATOS_CONSOLIDADOS', estado: 'CONCORDANTE', fechaDetectada: normCons, detalle: `Fecha consolidada coincide (${normCons})` });
    } else {
      candidatosConflicto.push({ fuente: 'DATOS_CONSOLIDADOS', fechaDetectada: normCons, detalle: `Fecha consolidada (${normCons}) difiere de SIA (${fechaIso})` });
    }
  }

  for (const doc of docs) {
    const fechas = extraerFechasDeTexto(doc.texto);
    const matches = fechas.filter(f => f.iso === fechaIso);
    if (matches.length > 0) {
      const contextual = matches.find(f => contextRegex.test(f.snippet)) || matches[0];
      evidencias.push({
        fuente: doc.tipoDocumental,
        archivo: doc.archivo,
        estado: 'CONCORDANTE',
        fechaDetectada: contextual.iso,
        detalle: `Coincide ${contextual.raw} (${contextual.iso})`
      });
    } else if (conflictoRegex) {
      const explicitOther = fechas.find(f => conflictoRegex.test(f.snippet) && f.iso !== fechaIso);
      if (explicitOther) {
        candidatosConflicto.push({
          fuente: doc.tipoDocumental,
          archivo: doc.archivo,
          fechaDetectada: explicitOther.iso,
          detalle: `Fecha explícita ${explicitOther.raw} (${explicitOther.iso}) difiere de SIA (${fechaIso})`
        });
      }
    }
  }

  const discrepancias = evidencias.length === 0 ? candidatosConflicto : [];
  const estado = discrepancias.length > 0
    ? 'DISCREPANCIA'
    : (evidencias.length > 0 ? 'CONCORDANTE' : 'SIN_EVIDENCIA');

  return { campo, valorSia: valorRawSia || fechaIso, fechaIso, estado, evidencias, discrepancias };
}

function evaluarCampoAnioSuscripcion(anioSia, docs) {
  const anio = String(anioSia || '').trim();
  const evidencias = [];
  const discrepancias = [];

  if (!/^\d{4}$/.test(anio)) {
    return { campo: 'anioSuscripcion', valorSia: anio || null, estado: 'SIN_EVIDENCIA', evidencias, discrepancias };
  }

  const anioConPunto = `${anio[0]}.${anio.slice(1)}`;
  for (const doc of docs) {
    const txt = String(doc.texto || '');
    if (txt.includes(anio) || txt.includes(anioConPunto)) {
      evidencias.push({ fuente: doc.tipoDocumental, archivo: doc.archivo, estado: 'CONCORDANTE', detalle: `Documento referencia año/vigencia ${anio}` });
    }
  }

  const estado = evidencias.length > 0 ? 'CONCORDANTE' : 'SIN_EVIDENCIA';
  return { campo: 'anioSuscripcion', valorSia: anio, estado, evidencias, discrepancias };
}

function cotejarInformacionBasicaSiaConDocumentos({ informacionBasica, expedienteSnapshot = {}, documentosTexto = [] }) {
  const info = informacionBasica || {};
  const docs = Array.isArray(documentosTexto) ? documentosTexto : [];
  const consolidado = expedienteSnapshot?.datosContratoConsolidados || null;

  const campos = {
    nombreOCodigo: evaluarCampoNombreOCodigo(info.nombreOCodigo, docs, consolidado),
    objeto: evaluarCampoObjeto(info.objeto, docs, consolidado),
    valor: evaluarCampoValor(info.valor, docs),
    fechaSuscripcion: evaluarCampoFechaContextual({
      campo: 'fechaSuscripcion',
      fechaIso: info.fechaSuscripcionIso,
      valorRawSia: info.fechaSuscripcion,
      docs,
      contextRegex: /suscri|contrato|fecha/i,
      conflictoRegex: /fecha\s+de\s+suscripci[oó]n|contrato\s*:\s*\d+.*fecha\s*:/i
    }),
    fechaFinalizacion: evaluarCampoFechaContextual({
      campo: 'fechaFinalizacion',
      fechaIso: info.fechaFinalizacionAmpliadaIso || info.fechaFinalizacionIso,
      valorRawSia: info.fechaFinalizacionAmpliada || info.fechaFinalizacion,
      docs,
      contextRegex: /hasta\s+el|finaliz|terminaci[oó]n|plazo/i,
      conflictoRegex: /plazo\s+de\s+ejecuci[oó]n.*hasta\s+el|fecha\s+de\s+(?:finalizaci[oó]n|terminaci[oó]n)/i
    }),
    fechaActaInicio: evaluarCampoFechaContextual({
      campo: 'fechaActaInicio',
      fechaIso: info.fechaActaInicioIso,
      valorRawSia: info.fechaActaInicio,
      docs,
      consolidadoFecha: consolidado?.fechaInicioContrato || null,
      contextRegex: /inicio|acta\s+de\s+inicio|compromiso/i,
      conflictoRegex: /fecha\s+(?:del\s+)?acta\s+de\s+inicio|fecha\s+de\s+inicio\s*:/i
    }),
    anioSuscripcion: evaluarCampoAnioSuscripcion(info.anioSuscripcion, docs)
  };

  const listaCampos = Object.values(campos);
  const concordantes = listaCampos.filter(c => c.estado === 'CONCORDANTE').length;
  const discrepancias = listaCampos.filter(c => c.estado === 'DISCREPANCIA').length;
  const sinEvidenciaDocumental = listaCampos.filter(c => c.estado === 'SIN_EVIDENCIA').length;

  let estadoGlobal = 'CONCORDANTE';
  if (discrepancias > 0) {
    estadoGlobal = 'DISCREPANCIAS_DETECTADAS';
  } else if (sinEvidenciaDocumental > 0) {
    estadoGlobal = 'VERIFICACION_PARCIAL';
  }

  return {
    codigoContrato: info.nombreOCodigo || expedienteSnapshot?.codigoContrato || null,
    estadoGlobal,
    resumen: {
      totalCampos: listaCampos.length,
      concordantes,
      discrepancias,
      sinEvidenciaDocumental
    },
    documentosAnalizados: docs.map(d => ({
      tipoDocumental: d.tipoDocumental,
      archivo: d.archivo,
      metodoExtraccion: d.metodoExtraccion || 'NATIVE_PDF',
      caracteres: (d.texto || '').length
    })),
    campos,
    fechaCotejo: new Date().toISOString()
  };
}

async function extraerTextoConOcrFallback(filePath, { maxOcrPages = 4 } = {}) {
  const buffer = fs.readFileSync(filePath);
  const parsed = await pdfParse(buffer);
  const nativeText = String(parsed?.text || '').trim();
  const alphaCount = (nativeText.match(/[a-zA-Z0-9]/g) || []).length;

  if (alphaCount >= 40) {
    return { texto: nativeText, metodoExtraccion: 'NATIVE_PDF' };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sia-cotejo-ocr-'));
  try {
    const prefix = path.join(tmpDir, 'page');
    await execFileAsync('pdftoppm', ['-png', '-r', '180', '-f', '1', '-l', String(maxOcrPages), filePath, prefix], { timeout: 30000 });
    const pngs = fs.readdirSync(tmpDir)
      .filter(f => f.endsWith('.png'))
      .sort()
      .map(f => path.join(tmpDir, f));

    let ocrText = '';
    for (const imgPath of pngs) {
      const { stdout } = await execFileAsync('tesseract', [imgPath, 'stdout', '-l', 'spa'], { timeout: 30000 });
      if (stdout) ocrText += `\n${stdout}`;
    }
    return { texto: ocrText.trim(), metodoExtraccion: 'OCR_LOCAL' };
  } catch (err) {
    return { texto: nativeText, metodoExtraccion: `NATIVE_FALLBACK (${err.message})` };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function extraerTextosDocumentosClaveExpediente(expedienteSnapshot = {}, options = {}) {
  const slots = expedienteSnapshot?.seleccionActivaPorSlot || {};
  const segmentos = Array.isArray(expedienteSnapshot?.segmentosLogicos) ? expedienteSnapshot.segmentosLogicos : [];
  const resultados = [];

  for (const tipo of TIPOS_OBJETIVO_COTEJO) {
    let storageLocator = slots[`${tipo}::GLOBAL`]?.activo?.storageLocator || null;

    if (tipo === 'ESTUDIOS_PREVIOS') {
      const estudioPrevioExplicito = segmentos.find(
        s => s.tipoDocumental === 'ESTUDIOS_PREVIOS'
          && s.identidadContractual === 'VERIFIED'
          && /ESTUDIO\s+PREVIO/i.test(s.storageLocator || '')
      );
      if (estudioPrevioExplicito?.storageLocator) {
        storageLocator = estudioPrevioExplicito.storageLocator;
      }
    }

    if (!storageLocator || !fs.existsSync(storageLocator)) continue;

    const extracted = await extraerTextoConOcrFallback(storageLocator, options);
    resultados.push({
      tipoDocumental: tipo,
      archivo: path.basename(storageLocator),
      storageLocator,
      texto: extracted.texto,
      metodoExtraccion: extracted.metodoExtraccion
    });
  }

  return resultados;
}

module.exports = {
  TIPOS_OBJETIVO_COTEJO,
  normalizarTextoComparacion,
  extraerFechasDeTexto,
  extraerValoresMonetariosDeTexto,
  calcularSimilitudObjeto,
  cotejarInformacionBasicaSiaConDocumentos,
  extraerTextosDocumentosClaveExpediente
};
