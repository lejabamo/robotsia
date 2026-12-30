const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const pdfParse = require('pdf-parse');

const { parsearCuentasSolicitadas } = require('../core/expediente/domain/valueObjects/CuentaCobroPolicy');
const { extraerCuentasDeContenidoONombre } = require('./ValidarRequisitosSiaObservaService');

const execFileAsync = promisify(execFile);

const ESTADOS_AUDITORIA_CRUZADA = Object.freeze({
  APROBADO: 'APROBADO',
  COINCIDENCIA_PARCIAL: 'COINCIDENCIA_PARCIAL',
  NO_COINCIDE: 'NO_COINCIDE',
  NO_ENCONTRADO: 'NO_ENCONTRADO',
  PENDIENTE_REVISION: 'PENDIENTE_REVISION',
  ERROR_DESCARGA: 'ERROR_DESCARGA'
});

const CATEGORIAS_AUDITORIA_SIA = Object.freeze([
  {
    codigo: 'INFORME_SUPERVISION',
    nombreSIA: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA (AGR)',
    matchPattern: /INFORMES?\s+DE\s+SUPERVISI[ÓO]N/i,
    tiposSecop: ['INFORME_SUPERVISOR']
  },
  {
    codigo: 'INFORME_CONTRATISTA',
    nombreSIA: 'INFORMES POR PARTE DEL CONTRATISTA',
    matchPattern: /INFORMES?\s+POR\s+PARTE\s+DEL\s+CONTRATISTA/i,
    tiposSecop: ['INFORME_CONTRATISTA']
  },
  {
    codigo: 'FACTURAS_CUENTAS_COBRO',
    nombreSIA: 'FACTURAS O CUENTAS DE COBRO (AGR)',
    matchPattern: /FACTURAS?\s+O\s+CUENTAS?\s+DE\s+COBRO/i,
    tiposSecop: ['CUENTA_COBRO', 'FACTURA', 'INFORME_CONTRATISTA']
  },
  {
    codigo: 'PAGOS_REALIZADOS',
    nombreSIA: 'PAGOS REALIZADOS (AGR)',
    matchPattern: /PAGOS\s+REALIZADOS/i,
    tiposSecop: ['COMPROBANTE_EGRESO']
  }
]);

const MESES_ES = Object.freeze({
  ene: '01', enero: '01',
  feb: '02', febrero: '02',
  mar: '03', marzo: '03',
  abr: '04', abril: '04',
  may: '05', mayo: '05',
  jun: '06', junio: '06',
  jul: '07', julio: '07',
  ago: '08', agosto: '08',
  sep: '09', sept: '09', septiembre: '09',
  oct: '10', octubre: '10',
  nov: '11', noviembre: '11',
  dic: '12', diciembre: '12'
});

const STOPWORDS = new Set([
  'PARA', 'COMO', 'CON', 'DEL', 'LAS', 'LOS', 'UNA', 'UNO', 'POR', 'QUE', 'SUS',
  'SOBRE', 'ENTRE', 'DESDE', 'HASTA', 'SEGUN', 'CONTRATO', 'DEPARTAMENTO', 'CAUCA',
  'SECRETARIA', 'EDUCACION', 'CULTURA', 'PAGINA', 'VERSION', 'CODIGO', 'FECHA',
  'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO',
  'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
]);

function normText(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function extraerCodigosContrato(texto, nombreArchivo = '') {
  const combined = `${normText(texto)} ${normText(nombreArchivo)}`
    // Eliminar códigos de proceso SECOP II (ej. DC-SED-CD-306-2026) para evitar falsos positivos
    .replace(/\b[A-Z]{2,5}(?:-[A-Z0-9]{2,6}){1,4}-\d{1,6}-20\d{2}\b/g, ' ');
  const set = new Set();

  for (const m of combined.matchAll(/\b(\d{3,6})[-\s_]+(20\d{2})\b/g)) {
    set.add(`${m[1]}-${m[2]}`);
  }
  for (const m of combined.matchAll(/\b(\d{4})(20\d{2})\b/g)) {
    set.add(`${m[1]}-${m[2]}`);
  }
  const anioEnTexto = combined.match(/\b(20\d{2})\b/)?.[1] || '';
  if (anioEnTexto) {
    for (const m of combined.matchAll(/\bCONTRATO\s+(?:N[°ºO.]?\s*)?(\d{3,6})\b(?!\s*[-/]\s*20\d{2})/g)) {
      set.add(`${m[1]}-${anioEnTexto}`);
    }
  }
  return Array.from(set);
}

function extraerIdentificaciones(texto, nombreArchivo = '') {
  const combined = `${normText(texto)} ${normText(nombreArchivo)}`;
  const set = new Set();
  for (const m of combined.matchAll(/(?:C\.?C\.?|CEDULA|NIT|BENEFICIARIO|IDENTIFICACION)\s*[:.#-]?\s*([0-9][0-9.\s]{5,14}[0-9])/g)) {
    const digits = m[1].replace(/[^\d]/g, '');
    if (digits.length >= 6 && digits.length <= 12) {
      set.add(digits);
    }
  }
  return Array.from(set);
}

function extraerComprobantes(texto, nombreArchivo = '') {
  const combined = `${normText(texto)} ${normText(nombreArchivo)}`;
  const set = new Set();
  for (const m of combined.matchAll(/(?:COMPROBANTE(?:\s+DE\s+EGRESO)?|CE)[_\s#.:-]*(\d{3,8})/g)) {
    set.add(m[1]);
  }
  return Array.from(set);
}

function extraerFechasIso(texto) {
  const str = String(texto || '');
  const set = new Set();

  // YYYY/MM/DD, YYYY-MM-DD, o YYYY -MM -DD (con espacios como en comprobantes de egreso)
  for (const m of str.matchAll(/\b(20\d{2})\s*[\/-]\s*(\d{1,2})\s*[\/-]\s*(\d{1,2})\b/g)) {
    const mo = Number(m[2]);
    const da = Number(m[3]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      set.add(`${m[1]}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`);
    }
  }
  // DD/MM/YYYY o DD-MM-YYYY
  for (const m of str.matchAll(/\b(\d{1,2})[\/-](\d{1,2})[\/-](20\d{2})\b/g)) {
    const da = Number(m[1]);
    const mo = Number(m[2]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      set.add(`${m[3]}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`);
    }
  }
  // Textual español
  const mesKeys = Object.keys(MESES_ES).join('|');
  const reTxt = new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+)?(${mesKeys})\\.?\\s*(?:de(?:l)?\\s+)?(20\\d{2})\\b`, 'gi');
  for (const m of str.matchAll(reTxt)) {
    const mo = MESES_ES[m[2].toLowerCase()];
    const da = Number(m[1]);
    if (mo && da >= 1 && da <= 31) {
      set.add(`${m[3]}-${mo}-${String(da).padStart(2, '0')}`);
    }
  }
  return Array.from(set).sort();
}

function extraerValoresMonetarios(texto) {
  const str = String(texto || '');
  const vals = new Set();
  // Soporta formato colombiano (2.794.400,00) y formato US/SIA (2,794,400.00)
  const re = /(?:\$\s*)?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\$\s*\d{4,}(?:[.,]\d{1,2})?/g;

  for (const m of str.matchAll(re)) {
    const raw = m[0].replace(/[$\s]/g, '');
    if (/^2[.,]0\d{2}$/.test(raw)) continue;

    let normalized = raw;
    if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw)) {
      normalized = raw.replace(/\./g, '').replace(',', '.');
    } else if (/^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(raw)) {
      normalized = raw.replace(/,/g, '');
    } else if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) {
      normalized = raw.replace(/\./g, '');
    } else if (/^\d{1,3}(?:,\d{3})+$/.test(raw)) {
      normalized = raw.replace(/,/g, '');
    } else if (raw.includes(',') && !raw.includes('.')) {
      normalized = raw.replace(',', '.');
    }

    const num = Math.round(Number(normalized));
    if (Number.isFinite(num) && num >= 10000) {
      vals.add(num);
    }
  }
  return Array.from(vals).sort((a, b) => a - b);
}

function extraerTokensContenido(texto) {
  const clean = normText(texto).replace(/[^A-Z0-9 ]/g, ' ');
  const tokens = new Set();
  for (const t of clean.split(' ')) {
    if (t.length >= 5 && !STOPWORDS.has(t) && !/^\d+$/.test(t)) {
      tokens.add(t);
    }
  }
  return tokens;
}

function extraerPerfilDocumental(texto = '', nombreArchivo = '', fechaCarga = null) {
  const norm = normText(texto);
  const cuentasSet = new Set(extraerCuentasDeContenidoONombre({ textoExtraido: texto, nombreArchivo }));

  for (const m of `${norm} ${normText(nombreArchivo)}`.matchAll(/\b(?:INFORME|CUENTA|PAGO|FACTURA)(?:\s+DE\s+(?:SUPERVISOR|INTERVENTOR|CONTRATISTA|COBRO))?\s*(?:NO\.?|#|NRO\.?)\s*0?(\d{1,2})\b/g)) {
    for (const n of parsearCuentasSolicitadas(m[1])) cuentasSet.add(n);
  }
  for (const m of normText(nombreArchivo).matchAll(/\bMES[_\s-]*0?(\d{1,2})\b/g)) {
    for (const n of parsearCuentasSolicitadas(m[1])) cuentasSet.add(n);
  }

  let cuentaPrincipal = null;
  const mPrinTexto = norm.match(/\b(?:INFORME\s+(?:DE\s+)?(?:SUPERVISOR|CONTRATISTA)|CUENTA\s+DE\s+COBRO)\s*(?:NO\.?|#|NRO\.?)?\s*0?(\d{1,2})\b/);
  const mPrinNombre = normText(nombreArchivo).match(/(?:NO\.?[_ -]*0?(\d{1,2})|MES[_ -]*0?(\d{1,2})|PAGO(\d{1,2}))/);
  if (mPrinNombre) {
    cuentaPrincipal = Number(mPrinNombre[1] || mPrinNombre[2] || mPrinNombre[3]);
  } else if (mPrinTexto) {
    cuentaPrincipal = Number(mPrinTexto[1]);
  } else if (cuentasSet.size > 0) {
    cuentaPrincipal = Math.min(...cuentasSet);
  }

  const esPagoEfectivo = /COMPROBANTE\s+DE\s+EGRESO|BENEFICIARIO\s*:|VALOR\s+PAGADO|NETO\s+A\s+PAGAR|ORDEN\s+DE\s+PAGO/i.test(norm)
    || /\bCE[_\s-]?\d{3,}/i.test(nombreArchivo);
  const esInformeOCuentaCobro = /INFORME\s+(?:RECIBIDO\s+A\s+SATISFACCION|DEL\s+SUPERVISOR|DEL\s+CONTRATISTA|DE\s+ACTIVIDADES|DE\s+EJECUCION)|CUENTA\s+DE\s+COBRO/i.test(norm);

  return {
    codigosContrato: extraerCodigosContrato(texto, nombreArchivo),
    identificaciones: extraerIdentificaciones(texto, nombreArchivo),
    cuentas: Array.from(cuentasSet).sort((a, b) => a - b),
    cuentaPrincipal,
    comprobantes: extraerComprobantes(texto, nombreArchivo),
    fechas: extraerFechasIso(texto),
    valoresMonetarios: extraerValoresMonetarios(texto),
    esPagoEfectivo,
    esInformeOCuentaCobro,
    fechaCargaIso: fechaCarga ? String(fechaCarga).replace(/\//g, '-').slice(0, 10) : null,
    tokensContenido: extraerTokensContenido(texto),
    tieneTextoSuficiente: norm.length >= 40
  };
}

/**
 * Selecciona el documento más reciente por número de cuenta, fecha documental y fecha de carga
 * (jamás por posición en la lista).
 */
function seleccionarDocumentoMasReciente(archivosConPerfil = []) {
  if (!Array.isArray(archivosConPerfil) || archivosConPerfil.length === 0) return [];

  const ranked = archivosConPerfil.map((item, idx) => {
    const p = item.perfil || extraerPerfilDocumental(item.textoExtraido, item.nombreArchivo, item.fechaCarga);
    const maxCuenta = p.cuentas.length > 0 ? Math.max(...p.cuentas) : 0;
    const maxFechaDoc = p.fechas.length > 0 ? p.fechas[p.fechas.length - 1] : '';
    const fechaCarga = p.fechaCargaIso || '';
    return { item, idx, maxCuenta, maxFechaDoc, fechaCarga };
  });

  ranked.sort((a, b) => (
    b.maxCuenta - a.maxCuenta
    || b.maxFechaDoc.localeCompare(a.maxFechaDoc)
    || b.fechaCarga.localeCompare(a.fechaCarga)
    || a.idx - b.idx
  ));

  const winnerIdx = ranked[0].idx;
  return archivosConPerfil.map((item, idx) => ({
    ...item,
    esMasReciente: idx === winnerIdx
  }));
}

function calcularSimilitudTokens(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const menor = setA.size <= setB.size ? setA : setB;
  const mayor = setA.size <= setB.size ? setB : setA;
  for (const t of menor) {
    if (mayor.has(t)) inter++;
  }
  return Number((inter / menor.size).toFixed(4));
}

function evaluarCandidatoSecop({ docSia, perfilSia, docSecop, categoria, codigoContrato }) {
  const perfilSecop = docSecop.perfil || extraerPerfilDocumental(docSecop.texto, docSecop.nombreArchivo);
  const coincidencias = [];
  const diferencias = [];

  if (docSia.sha256 && docSecop.sha256 && docSia.sha256 === docSecop.sha256) {
    return {
      puntaje: 100,
      similitudContenido: 1,
      estado: ESTADOS_AUDITORIA_CRUZADA.APROBADO,
      coincidencias: ['Hash SHA-256 idéntico entre SIA Observa y SECOP II'],
      diferencias: [],
      justificacion: 'El archivo descargado de SIA Observa es bit-a-bit idéntico (SHA-256) al publicado en SECOP II.'
    };
  }

  let puntaje = 0;
  const sim = calcularSimilitudTokens(perfilSia.tokensContenido, perfilSecop.tokensContenido);

  // 1. Contrato
  const ctoNorm = normText(codigoContrato);
  const siaTieneCto = perfilSia.codigosContrato.includes(ctoNorm);
  const secopTieneCto = perfilSecop.codigosContrato.includes(ctoNorm);
  if (siaTieneCto && secopTieneCto) {
    puntaje += 15;
    coincidencias.push(`Contrato ${codigoContrato} coincide en ambos documentos`);
  } else if (perfilSecop.codigosContrato.length > 0 && !secopTieneCto) {
    diferencias.push(`SECOP II referencia otro contrato (${perfilSecop.codigosContrato.join(', ')})`);
    puntaje -= 40;
  }

  // 2. Identificación contratista
  const idsComunes = perfilSia.identificaciones.filter(id => perfilSecop.identificaciones.includes(id));
  if (idsComunes.length > 0) {
    puntaje += 15;
    coincidencias.push(`Identificación ${idsComunes[0]} coincide`);
  } else if (perfilSia.identificaciones.length > 0 && perfilSecop.identificaciones.length > 0) {
    diferencias.push(`Identificación difiere (SIA: ${perfilSia.identificaciones.join(', ')} vs SECOP: ${perfilSecop.identificaciones.join(', ')})`);
    puntaje -= 30;
  }

  // 3. Regla específica PAGOS_REALIZADOS: no confundir cuenta de cobro/informe con pago efectivo
  if (categoria.codigo === 'PAGOS_REALIZADOS') {
    if (perfilSia.esPagoEfectivo && !perfilSecop.esPagoEfectivo && perfilSecop.esInformeOCuentaCobro) {
      return {
        puntaje: -50,
        similitudContenido: sim,
        estado: ESTADOS_AUDITORIA_CRUZADA.NO_COINCIDE,
        coincidencias,
        diferencias: ['SIA Observa contiene soporte de pago efectivo, pero el candidato en SECOP II es un informe/cuenta de cobro y no un comprobante de egreso'],
        justificacion: 'No se debe confundir una cuenta de cobro o informe con un pago efectivamente realizado.'
      };
    }
    const compComunes = perfilSia.comprobantes.filter(c => perfilSecop.comprobantes.includes(c));
    if (compComunes.length > 0) {
      puntaje += 25;
      coincidencias.push(`Comprobante de egreso #${compComunes[0]} coincide`);
    } else if (perfilSia.comprobantes.length > 0 && perfilSecop.comprobantes.length > 0) {
      diferencias.push(`Número de comprobante difiere (SIA: ${perfilSia.comprobantes.join(', ')} vs SECOP: ${perfilSecop.comprobantes.join(', ')})`);
      puntaje -= 25;
    }
  }

  // 4. Número de cuenta / factura
  if (perfilSia.cuentaPrincipal && perfilSecop.cuentaPrincipal) {
    if (perfilSia.cuentaPrincipal === perfilSecop.cuentaPrincipal) {
      puntaje += 35;
      coincidencias.push(`Cuenta/Informe principal No. ${perfilSia.cuentaPrincipal} coincide`);
    } else {
      diferencias.push(`Número de informe/cuenta difiere (SIA: No. ${perfilSia.cuentaPrincipal} vs SECOP: No. ${perfilSecop.cuentaPrincipal})`);
      puntaje -= 35;
    }
  } else {
    const cuentasComunes = perfilSia.cuentas.filter(c => perfilSecop.cuentas.includes(c));
    if (cuentasComunes.length > 0) {
      puntaje += 20;
      coincidencias.push(`Cuenta/Informe No. ${cuentasComunes.join(', ')} coincide`);
    } else if (perfilSia.cuentas.length > 0 && perfilSecop.cuentas.length > 0) {
      diferencias.push(`Cuenta difiere (SIA: ${perfilSia.cuentas.join(', ')} vs SECOP: ${perfilSecop.cuentas.join(', ')})`);
      puntaje -= 30;
    }
  }

  // 5. Valores económicos
  const valoresComunes = perfilSia.valoresMonetarios.filter(v => perfilSecop.valoresMonetarios.includes(v));
  if (valoresComunes.length > 0) {
    puntaje += 20;
    coincidencias.push(`Valor económico $${valoresComunes[valoresComunes.length - 1].toLocaleString('es-CO')} coincide`);
  } else if (categoria.codigo === 'PAGOS_REALIZADOS' && perfilSia.valoresMonetarios.length > 0 && perfilSecop.valoresMonetarios.length > 0) {
    diferencias.push(`Valor económico difiere (SIA: $${Math.max(...perfilSia.valoresMonetarios).toLocaleString('es-CO')} vs SECOP: $${Math.max(...perfilSecop.valoresMonetarios).toLocaleString('es-CO')})`);
    puntaje -= 25;
  }

  // 6. Fechas
  const fechasComunes = perfilSia.fechas.filter(f => perfilSecop.fechas.includes(f));
  if (fechasComunes.length > 0) {
    puntaje += 10;
    coincidencias.push(`Fecha documental ${fechasComunes[0]} coincide`);
  }

  // 7. Similitud semántica de contenido
  if (sim >= 0.72) {
    puntaje += 35;
    coincidencias.push(`Similitud de contenido alta (${Math.round(sim * 100)}%)`);
  } else if (sim >= 0.45) {
    puntaje += 18;
    coincidencias.push(`Similitud de contenido media (${Math.round(sim * 100)}%)`);
  } else if (perfilSia.tieneTextoSuficiente && perfilSecop.tieneTextoSuficiente && sim < 0.25) {
    diferencias.push(`Contenido textual divergente (${Math.round(sim * 100)}% de coincidencia)`);
    puntaje -= 15;
  }

  let estado = ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION;
  let justificacion = 'Evidencia insuficiente para confirmar una correspondencia confiable.';

  if (diferencias.length > 0 && puntaje < 35) {
    estado = ESTADOS_AUDITORIA_CRUZADA.NO_COINCIDE;
    justificacion = `Se detectaron contradicciones relevantes: ${diferencias.join('; ')}.`;
  } else if (!perfilSia.tieneTextoSuficiente || !perfilSecop.tieneTextoSuficiente) {
    estado = ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION;
    justificacion = 'Uno o ambos documentos no tienen texto extraíble suficiente para confirmar su contenido.';
  } else if (diferencias.length === 0 && (sim >= 0.65 || (coincidencias.length >= 3 && sim >= 0.45))) {
    estado = ESTADOS_AUDITORIA_CRUZADA.APROBADO;
    justificacion = `Correspondencia verificada por contenido y metadatos (${coincidencias.join('; ')}).`;
  } else if (coincidencias.length >= 2) {
    estado = ESTADOS_AUDITORIA_CRUZADA.COINCIDENCIA_PARCIAL;
    justificacion = diferencias.length > 0
      ? `Coincidencia parcial con diferencias por revisar: ${diferencias.join('; ')}.`
      : `Coincidencia parcial basada en ${coincidencias.join('; ')}, pero con similitud textual moderada (${Math.round(sim * 100)}%).`;
  }

  return { puntaje, similitudContenido: sim, estado, coincidencias, diferencias, justificacion };
}

function compararDocumentoSiaConSecop({ docSia, categoria, documentosSecop = [], codigoContrato }) {
  const baseTrace = {
    categoria: categoria.codigo,
    categoriaNombreSIA: categoria.nombreSIA,
    documentoOrigenSia: docSia.nombreArchivo || null,
    hashSia: docSia.sha256 || null,
    rutaSia: docSia.rutaLocalSia || docSia.urlCompleta || null,
    fechaCargaSia: docSia.fechaCarga || null,
    metodoLecturaSia: docSia.metodoLectura || null,
    esMasReciente: Boolean(docSia.esMasReciente)
  };

  if (docSia.estadoDescarga === 'ERROR_DESCARGA') {
    return {
      ...baseTrace,
      documentoEquivalenteSecop: null,
      hashSecop: null,
      rutaSecop: null,
      estado: ESTADOS_AUDITORIA_CRUZADA.ERROR_DESCARGA,
      similitudContenido: 0,
      criteriosComparacion: ['descarga_integridad_pdf'],
      coincidencias: [],
      diferencias: [`Fallo al descargar/procesar desde SIA Observa (${docSia.metodoLectura || 'ERROR'})`],
      justificacion: `No fue posible obtener o procesar el archivo en SIA Observa (${docSia.metodoLectura || 'ERROR_DESCARGA'}).`
    };
  }

  const perfilSia = docSia.perfil || extraerPerfilDocumental(docSia.textoExtraido, docSia.nombreArchivo, docSia.fechaCarga);

  if (!Array.isArray(documentosSecop) || documentosSecop.length === 0) {
    return {
      ...baseTrace,
      documentoEquivalenteSecop: null,
      hashSecop: null,
      rutaSecop: null,
      estado: ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO,
      similitudContenido: 0,
      criteriosComparacion: ['contrato', 'tipo_documental', 'contenido'],
      coincidencias: [],
      diferencias: ['No existen documentos descargados en SECOP II para comparar'],
      justificacion: 'No se localizó ningún documento equivalente en SECOP II.'
    };
  }

  // Priorizar documentos del mismo tipo, pero permitir buscar en todo el pool si el nombre/clasificación varía
  const evaluados = documentosSecop.map(docSecop => {
    const res = evaluarCandidatoSecop({ docSia, perfilSia, docSecop, categoria, codigoContrato });
    let bonusTipo = categoria.tiposSecop.includes(docSecop.tipoDocumental) ? 30 : 0;
    const headSecop = normText(`${docSecop.nombreArchivo} ${String(docSecop.texto || '').slice(0, 350)}`);
    if (categoria.codigo === 'INFORME_SUPERVISION' && /INFORME.*SUPERVISOR|RECIBIDO\s+A\s+SATISFACCION/.test(headSecop)) {
      bonusTipo += 20;
    } else if ((categoria.codigo === 'INFORME_CONTRATISTA' || categoria.codigo === 'FACTURAS_CUENTAS_COBRO') && /INFORME.*CONTRATISTA|CUENTA\s+DE\s+COBRO/.test(headSecop)) {
      bonusTipo += 20;
    }
    return { docSecop, res, rankScore: res.puntaje + bonusTipo };
  }).sort((a, b) => b.rankScore - a.rankScore);

  const mejor = evaluados[0];
  if (!perfilSia.tieneTextoSuficiente && (!mejor || mejor.res.estado !== ESTADOS_AUDITORIA_CRUZADA.APROBADO)) {
    return {
      ...baseTrace,
      documentoEquivalenteSecop: mejor?.docSecop?.nombreArchivo || null,
      hashSecop: mejor?.docSecop?.sha256 || null,
      rutaSecop: mejor?.docSecop?.rutaLocal || null,
      estado: ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION,
      similitudContenido: 0,
      criteriosComparacion: ['extraccion_texto_ocr', 'hash_sha256'],
      coincidencias: [],
      diferencias: [],
      justificacion: 'El documento en SIA Observa no contiene texto suficiente (ni siquiera tras OCR) para determinar una coincidencia confiable.'
    };
  }

  if (!mejor || (mejor.res.coincidencias.length === 0 && mejor.res.diferencias.length === 0 && mejor.res.similitudContenido < 0.2)) {
    return {
      ...baseTrace,
      documentoEquivalenteSecop: null,
      hashSecop: null,
      rutaSecop: null,
      estado: ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO,
      similitudContenido: 0,
      criteriosComparacion: ['contrato', 'identificacion', 'cuenta', 'valores', 'fechas', 'contenido'],
      coincidencias: [],
      diferencias: ['Ningún documento en SECOP II alcanzó correspondencia mínima con el soporte de SIA Observa'],
      justificacion: `No se encontró documento equivalente en SECOP II para "${docSia.nombreArchivo}".`
    };
  }

  return {
    ...baseTrace,
    documentoEquivalenteSecop: mejor.docSecop.nombreArchivo || null,
    hashSecop: mejor.docSecop.sha256 || null,
    rutaSecop: mejor.docSecop.rutaLocal || null,
    estado: mejor.res.estado,
    similitudContenido: mejor.res.similitudContenido,
    criteriosComparacion: ['hash_sha256', 'contrato', 'identificacion', 'cuenta_comprobante', 'valores_economicos', 'fechas', 'contenido_textual'],
    coincidencias: mejor.res.coincidencias,
    diferencias: mejor.res.diferencias,
    justificacion: mejor.res.justificacion
  };
}

function auditarCruzadoSiaVsSecop({
  codigoContrato,
  siaIdc = null,
  documentosLegalidadAnexados = [],
  documentosSecop = []
} = {}) {
  const categoriasResultados = [];
  const conflictosDetectados = [];

  const conteos = {
    totalCategorias: CATEGORIAS_AUDITORIA_SIA.length,
    totalDocumentosSia: 0,
    aprobados: 0,
    coincidenciaParcial: 0,
    noCoincide: 0,
    noEncontrado: 0,
    pendienteRevision: 0,
    errorDescarga: 0
  };

  for (const cat of CATEGORIAS_AUDITORIA_SIA) {
    const fila = (Array.isArray(documentosLegalidadAnexados) ? documentosLegalidadAnexados : [])
      .find(f => cat.matchPattern.test(normText(f?.descripcion)));

    const rawArchivos = Array.isArray(fila?.archivos) ? fila.archivos : [];
    const archivosMarcados = seleccionarDocumentoMasReciente(rawArchivos);
    conteos.totalDocumentosSia += archivosMarcados.length;

    const comparaciones = archivosMarcados.map(docSia => {
      const comp = compararDocumentoSiaConSecop({
        docSia,
        categoria: cat,
        documentosSecop,
        codigoContrato
      });

      if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.APROBADO) conteos.aprobados++;
      else if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.COINCIDENCIA_PARCIAL) conteos.coincidenciaParcial++;
      else if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.NO_COINCIDE) conteos.noCoincide++;
      else if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO) conteos.noEncontrado++;
      else if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION) conteos.pendienteRevision++;
      else if (comp.estado === ESTADOS_AUDITORIA_CRUZADA.ERROR_DESCARGA) conteos.errorDescarga++;

      if (comp.estado !== ESTADOS_AUDITORIA_CRUZADA.APROBADO) {
        conflictosDetectados.push({
          categoria: cat.codigo,
          categoriaNombreSIA: cat.nombreSIA,
          estado: comp.estado,
          documentoOrigenSia: comp.documentoOrigenSia,
          documentoEquivalenteSecop: comp.documentoEquivalenteSecop,
          justificacion: comp.justificacion,
          diferencias: comp.diferencias
        });
      }
      return comp;
    });

    const docMasReciente = comparaciones.find(c => c.esMasReciente) || comparaciones[0] || null;
    categoriasResultados.push({
      codigo: cat.codigo,
      nombreSIA: cat.nombreSIA,
      etapaFase: fila?.etapaFase || 'Contractual En Ejecución',
      contadorBotonAzul: fila?.cantidadArchivos ?? archivosMarcados.length,
      estadoCategoria: docMasReciente ? docMasReciente.estado : ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO,
      documentoMasReciente: docMasReciente,
      documentos: comparaciones
    });
  }

  let estadoGlobal = ESTADOS_AUDITORIA_CRUZADA.APROBADO;
  if (conteos.totalDocumentosSia === 0) {
    estadoGlobal = ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO;
  } else if (conteos.noCoincide > 0) {
    estadoGlobal = ESTADOS_AUDITORIA_CRUZADA.NO_COINCIDE;
  } else if (conteos.errorDescarga > 0 || conteos.noEncontrado > 0 || conteos.coincidenciaParcial > 0) {
    estadoGlobal = ESTADOS_AUDITORIA_CRUZADA.COINCIDENCIA_PARCIAL;
  } else if (conteos.pendienteRevision > 0) {
    estadoGlobal = ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION;
  }

  return {
    codigoContrato,
    siaIdc,
    estadoGlobal,
    resumen: conteos,
    categorias: categoriasResultados,
    conflictosDetectados,
    fechaAuditoria: new Date().toISOString()
  };
}

async function extraerTextoPdfLocalConOcr(filePath, { maxOcrPages = 3 } = {}) {
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  let texto = '';
  try {
    const parsed = await pdfParse(buf);
    texto = String(parsed?.text || '').replace(/\s+/g, ' ').trim();
  } catch (_) {
    texto = '';
  }

  if ((texto.match(/[a-zA-Z0-9]/g) || []).length >= 40) {
    return { sha256, texto: texto.slice(0, 15000), metodoExtraccion: 'NATIVE_PDF' };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secop-audit-ocr-'));
  try {
    await execFileAsync('pdftoppm', ['-png', '-r', '150', '-f', '1', '-l', String(maxOcrPages), filePath, path.join(tmpDir, 'p')], { timeout: 25000 });
    const pngs = fs.readdirSync(tmpDir).filter(f => f.endsWith('.png')).sort();
    let ocrTxt = '';
    for (const png of pngs) {
      const { stdout } = await execFileAsync('tesseract', [path.join(tmpDir, png), 'stdout', '-l', 'spa'], { timeout: 25000 });
      if (stdout) ocrTxt += ` ${stdout}`;
    }
    ocrTxt = ocrTxt.replace(/\s+/g, ' ').trim();
    return { sha256, texto: (ocrTxt || texto).slice(0, 15000), metodoExtraccion: ocrTxt ? 'OCR_LOCAL' : 'SIN_TEXTO' };
  } catch (_) {
    return { sha256, texto: texto.slice(0, 15000), metodoExtraccion: 'SIN_TEXTO' };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function cargarDocumentosSecopParaAuditoria(downloadDir, expedienteSnapshot = null) {
  if (!downloadDir || !fs.existsSync(downloadDir)) return [];

  const tipoPorArchivo = new Map();
  for (const seg of (expedienteSnapshot?.segmentosLogicos || [])) {
    if (seg.storageLocator) {
      tipoPorArchivo.set(path.basename(seg.storageLocator), seg.tipoDocumental);
    }
  }
  for (const phys of (expedienteSnapshot?.archivosFisicos || [])) {
    if (phys.storageLocator && !tipoPorArchivo.has(path.basename(phys.storageLocator))) {
      tipoPorArchivo.set(path.basename(phys.storageLocator), phys.tipoPrimario);
    }
  }

  const entries = fs.readdirSync(downloadDir, { withFileTypes: true })
    .filter(e => e.isFile() && /\.pdf$/i.test(e.name))
    .map(e => e.name);

  // Priorizar archivos de ejecución y pagos; limitar análisis masivo en contratos con 30+ anexos precontractuales
  const relevantes = entries.filter(name => {
    const tipo = tipoPorArchivo.get(name) || '';
    return /_(?:Doc|PAGO)\d*/i.test(name)
      || /INFORME|SUPERVISOR|CONTRATISTA|EGRESO|CE\b|FACTURA|CUENTA/i.test(name)
      || ['INFORME_SUPERVISOR', 'INFORME_CONTRATISTA', 'COMPROBANTE_EGRESO', 'CUENTA_COBRO', 'FACTURA'].includes(tipo);
  });

  const listaFinal = relevantes.length > 0 ? relevantes : entries.slice(0, 20);
  const docs = [];

  for (const name of listaFinal) {
    const fullPath = path.join(downloadDir, name);
    const ex = await extraerTextoPdfLocalConOcr(fullPath);
    docs.push({
      nombreArchivo: name,
      rutaLocal: fullPath,
      tipoDocumental: tipoPorArchivo.get(name) || null,
      sha256: ex.sha256,
      texto: ex.texto,
      metodoExtraccion: ex.metodoExtraccion
    });
  }

  return docs;
}

module.exports = {
  ESTADOS_AUDITORIA_CRUZADA,
  CATEGORIAS_AUDITORIA_SIA,
  extraerPerfilDocumental,
  seleccionarDocumentoMasReciente,
  compararDocumentoSiaConSecop,
  auditarCruzadoSiaVsSecop,
  cargarDocumentosSecopParaAuditoria
};
