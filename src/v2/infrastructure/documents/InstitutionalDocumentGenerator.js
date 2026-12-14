/**
 * ============================================
 * AGENT-02 — Generación Documental Institucional (Word & Excel sobre V2)
 * ============================================
 * Reglas obligatorias:
 * - Usa exclusivamente `datosContratoConsolidados` y evidencias persistidas del Cerebro Documental V2.
 * - Soporta Persona Natural y Persona Jurídica (incluyendo `EMP_CONTRATISTA`, `NIT` y representante legal).
 * - FAIL-CLOSED: jamás inventa campos, valores financieros, fechas ni textos jurídicos.
 *   Si falta un campo obligatorio o existe contradicción material, bloquea la generación y detalla el faltante.
 * - Versionado estricto en SQLite (`documentos_generados`) y en disco (`sol_<id>/*_v<N>.docx|.xlsx`).
 * - Inmutabilidad: un documento APROBADO jamás se sobrescribe; regenerar crea una nueva versión.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PizZip = require('pizzip');
const Docxtemplater = require('docxtemplater');
const XLSX = require('xlsx');

const { sanitizarNombreArchivo } = require('../../../utils/helpers');
const {
  parseCuentaSolicitada,
  validatePathWithinRoot
} = require('../bridge/DocumentBrainBridge');

const MESES_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

const DIAS_LETRAS_ES = [
  'cero', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
  'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte',
  'veintiún', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho',
  'veintinueve', 'treinta', 'treinta y un'
];

function computeSha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function getBogotaDateParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const [yearStr, monthStr, dayStr] = fmt.format(now).split('-');
  const day = parseInt(dayStr, 10);
  const month = parseInt(monthStr, 10);
  const year = parseInt(yearStr, 10);
  return {
    day,
    dayStr: String(day),
    dayLetters: DIAS_LETRAS_ES[day] || String(day),
    month,
    monthName: MESES_ES[month - 1] || monthStr,
    year,
    yearStr: String(year),
    isoDate: `${yearStr}-${monthStr}-${dayStr}`,
    displayDate: `${dayStr}/${monthStr}/${yearStr}`
  };
}

function unwrapField(consolidado, key) {
  const field = consolidado?.[key];
  if (!field || typeof field !== 'object') {
    return { value: null, estado: 'ABSENT', fuente: null, pagina: null, contradiccion: false };
  }
  const value = field.valorNormalizado ?? field.valorOriginal ?? field.valor ?? null;
  const estado = field.estadoValidacion || (value ? 'VERIFIED' : 'ABSENT');
  const contradiccion = estado === 'CONTRADICTION'
    || (Array.isArray(field.discrepancias) && field.discrepancias.some(d => d.tipo === 'MATERIAL_CONTRADICTION'));
  return {
    value,
    estado,
    fuente: field.fuentePrimaria?.tipoDocumental || null,
    pagina: field.fuentePrimaria?.pagina ?? null,
    contradiccion
  };
}

/**
 * Extrae información complementaria verificable desde segmentos activos (periodo, RP/CDP, supervisión)
 * sin inventar jamás datos ausentes.
 */
function extractSupplementaryFromSnapshot(snap = {}, cuentaNum = null) {
  const segmentos = Array.isArray(snap.segmentosLogicos) ? snap.segmentosLogicos : [];
  const seleccion = snap.seleccionActivaPorSlot || {};

  let periodoDesde = null;
  let periodoHasta = null;
  let fuentePeriodo = null;
  const soportesPresupuestales = [];
  const soportesPago = [];

  for (const slot of Object.values(seleccion)) {
    const activo = slot?.activo;
    if (!activo) continue;
    if ((slot.tipoDocumental === 'INFORME_SUPERVISOR' || slot.tipoDocumental === 'INFORME_CONTRATISTA') && !periodoDesde) {
      const seg = segmentos.find(s => s.segmentId === activo.segmentId) || activo;
      if (seg.periodoDesde || seg.periodoHasta) {
        periodoDesde = seg.periodoDesde || null;
        periodoHasta = seg.periodoHasta || null;
        fuentePeriodo = slot.tipoDocumental;
      }
    }
  }

  for (const seg of segmentos) {
    if (seg.identidadContractual === 'MISMATCH') continue;
    if ((seg.tipoDocumental === 'REGISTRO_PRESUPUESTAL' || seg.tipoDocumental === 'CDP') && seg.numeroSoporte) {
      if (!soportesPresupuestales.includes(seg.numeroSoporte)) {
        soportesPresupuestales.push(seg.numeroSoporte);
      }
    }
    if (seg.tipoDocumental === 'COMPROBANTE_EGRESO' && seg.numeroSoporte) {
      if (!cuentaNum || seg.numeroCuentaDetectada === cuentaNum || seg.numeroCuentaDetectada === null) {
        if (!soportesPago.includes(seg.numeroSoporte)) {
          soportesPago.push(seg.numeroSoporte);
        }
      }
    }
  }

  return {
    periodoDesde,
    periodoHasta,
    periodoTexto: (periodoDesde && periodoHasta)
      ? `${periodoDesde} al ${periodoHasta}`
      : (periodoDesde || periodoHasta || null),
    fuentePeriodo,
    soportesPresupuestales,
    soportesPago
  };
}

/**
 * Construye y valida el modelo canónico de datos para AGENT-02 a partir del expediente V2 persistido.
 * No inventa ningún dato: cualquier campo obligatorio ausente o contradictorio queda reportado.
 */
function evaluarYPrepararDatosDocumentales({
  solicitud,
  persistedExpediente,
  configInstitucional = {}
}) {
  const faltantes = [];
  const advertencias = [];
  const contradicciones = [];

  if (!solicitud) {
    return {
      aptoParaGenerar: false,
      faltantes: [{ campo: 'solicitud', descripcion: 'No existe la solicitud indicada.' }],
      advertencias,
      contradicciones,
      datos: null
    };
  }

  if (!persistedExpediente || !persistedExpediente.analysisSnapshot) {
    return {
      aptoParaGenerar: false,
      faltantes: [{ campo: 'expediente', descripcion: 'El expediente aún no ha sido analizado por el Cerebro Documental V2.' }],
      advertencias,
      contradicciones,
      datos: null
    };
  }

  const snap = persistedExpediente.analysisSnapshot;
  const rawConsolidado = snap.datosContratoConsolidados || persistedExpediente.datosContratoConsolidados || {};
  const consolidado = (rawConsolidado && typeof rawConsolidado.campos === 'object' && rawConsolidado.campos !== null)
    ? rawConsolidado.campos
    : rawConsolidado;

  const fContrato = unwrapField(consolidado, 'codigoContrato');
  const fProceso = unwrapField(consolidado, 'codigoProceso');
  const fTipoPersona = unwrapField(consolidado, 'tipoPersona');
  const fContratista = unwrapField(consolidado, 'contratista');
  const fIdentificacion = unwrapField(consolidado, 'identificacion');
  const fLugarExp = unwrapField(consolidado, 'lugarExpedicion');
  const fRepLegal = unwrapField(consolidado, 'representanteLegal');
  const fObjeto = unwrapField(consolidado, 'objeto');

  const fieldChecks = [
    ['codigoContrato', fContrato],
    ['codigoProceso', fProceso],
    ['tipoPersona', fTipoPersona],
    ['contratista', fContratista],
    ['identificacion', fIdentificacion],
    ['representanteLegal', fRepLegal],
    ['objeto', fObjeto]
  ];
  for (const [k, f] of fieldChecks) {
    if (f.contradiccion) {
      contradicciones.push({
        campo: k,
        descripcion: `Contradicción material detectada en el campo "${k}". Resuelva la inconsistencia antes de generar el documento.`
      });
    }
  }

  const codigoContrato = fContrato.value || null;
  const codigoProceso = fProceso.value || null;
  const rawTipo = String(fTipoPersona.value || '').toUpperCase();
  const tipoPersona = (rawTipo === 'JURIDICA' || rawTipo === 'PERSONA_JURIDICA')
    ? 'JURIDICA'
    : ((rawTipo === 'NATURAL' || rawTipo === 'PERSONA_NATURAL') ? 'NATURAL' : null);

  const contratistaNombre = typeof fContratista.value === 'string' && fContratista.value.trim()
    ? fContratista.value.trim()
    : null;

  let identificacionTipo = null;
  let identificacionNumero = null;
  if (fIdentificacion.value && typeof fIdentificacion.value === 'object') {
    identificacionTipo = fIdentificacion.value.tipo || null;
    identificacionNumero = fIdentificacion.value.numero ? String(fIdentificacion.value.numero).trim() : null;
  } else if (typeof fIdentificacion.value === 'string' && fIdentificacion.value.trim()) {
    identificacionNumero = fIdentificacion.value.trim();
  }

  let representanteLegalNombre = null;
  let representanteLegalId = null;
  let representanteLegalExp = null;
  if (fRepLegal.value && typeof fRepLegal.value === 'object') {
    representanteLegalNombre = fRepLegal.value.nombre ? String(fRepLegal.value.nombre).trim() : null;
    representanteLegalId = fRepLegal.value.numeroIdentificacion
      || fRepLegal.value.identificacion
      || fRepLegal.value.cedula
      || null;
    representanteLegalExp = fRepLegal.value.lugarExpedicion || null;
  } else if (typeof fRepLegal.value === 'string' && fRepLegal.value.trim()) {
    representanteLegalNombre = fRepLegal.value.trim();
  }

  const lugarExpedicion = (typeof fLugarExp.value === 'string' && fLugarExp.value.trim())
    ? fLugarExp.value.trim()
    : null;
  const objeto = (typeof fObjeto.value === 'string' && fObjeto.value.trim())
    ? fObjeto.value.trim()
    : null;

  const numeroCuenta = parseCuentaSolicitada(solicitud.numero_pago);
  const numeroPago = numeroCuenta !== null ? String(numeroCuenta) : (solicitud.numero_pago ? String(solicitud.numero_pago).trim() : null);

  // Validación estricta de campos obligatorios (Fail-Closed: cero invención)
  if (!codigoContrato) {
    faltantes.push({ campo: 'codigoContrato', descripcion: 'Falta el número de contrato consolidado en el expediente V2.' });
  }
  if (!tipoPersona) {
    faltantes.push({ campo: 'tipoPersona', descripcion: 'No se pudo determinar si el contratista es Persona Natural o Persona Jurídica.' });
  }
  if (!contratistaNombre) {
    faltantes.push({ campo: 'contratista', descripcion: 'Falta el nombre del contratista o razón social en el expediente V2.' });
  }
  if (!identificacionNumero) {
    faltantes.push({ campo: 'identificacion', descripcion: 'Falta el número de identificación (C.C. o NIT) del contratista.' });
  }
  if (!objeto) {
    faltantes.push({ campo: 'objeto', descripcion: 'Falta el objeto contractual verificado. RobotSIA no inventa objetos por defecto.' });
  }
  if (!numeroPago) {
    faltantes.push({ campo: 'numeroPago', descripcion: 'Falta el número de cuenta/pago de la solicitud.' });
  }
  if (tipoPersona === 'JURIDICA' && !representanteLegalNombre) {
    faltantes.push({ campo: 'representanteLegal', descripcion: 'Para Persona Jurídica es obligatorio contar con el nombre del representante legal.' });
  }

  // Advertencias no bloqueantes para campos recomendados
  if (!codigoProceso) {
    advertencias.push('No se detectó código de proceso contractual (NUM_PROCESO quedará vacío hasta corroborarse).');
  }
  if (!lugarExpedicion && !representanteLegalExp) {
    advertencias.push('No se detectó lugar de expedición del documento de identidad.');
  }

  const supp = extractSupplementaryFromSnapshot(snap, numeroCuenta);
  const funcionarioProyecta = configInstitucional.funcionarioNombre
    || process.env.FUNCIONARIO_NOMBRE
    || '';
  const supervisorRevisa = configInstitucional.supervisorNombre
    || process.env.SUPERVISOR_NOMBRE
    || '';
  const entidadNombre = configInstitucional.entidadNombre
    || process.env.ENTIDAD_NOMBRE
    || 'Secretaría de Educación del Cauca';

  if (!funcionarioProyecta) {
    advertencias.push('FUNCIONARIO_NOMBRE no está configurado en el entorno (campo PROYECTO quedará vacío).');
  }

  const datos = {
    expedienteId: persistedExpediente.expediente?.id || null,
    versionExpediente: persistedExpediente.versionConcurrencia || 1,
    solicitudId: solicitud.id,
    codigoContrato,
    codigoProceso: codigoProceso || '',
    tipoPersona,
    contratista: contratistaNombre,
    identificacionTipo: identificacionTipo || (tipoPersona === 'JURIDICA' ? 'NIT' : 'CC'),
    identificacionNumero,
    lugarExpedicion: lugarExpedicion || '',
    representanteLegal: representanteLegalNombre || '',
    representanteLegalId: representanteLegalId || '',
    representanteLegalExp: representanteLegalExp || lugarExpedicion || '',
    objeto,
    numeroCuenta,
    numeroPago,
    numeroActa: solicitud.numero_acta ? String(solicitud.numero_acta).trim() : (numeroPago || ''),
    periodoDesde: supp.periodoDesde,
    periodoHasta: supp.periodoHasta,
    periodoTexto: supp.periodoTexto || '',
    fuentePeriodo: supp.fuentePeriodo,
    soportesPresupuestales: supp.soportesPresupuestales,
    soportesPago: supp.soportesPago,
    entidadNombre,
    funcionarioProyecta,
    supervisorRevisa,
    trazabilidadCampos: {
      codigoContrato: { fuente: fContrato.fuente, pagina: fContrato.pagina, estado: fContrato.estado },
      codigoProceso: { fuente: fProceso.fuente, pagina: fProceso.pagina, estado: fProceso.estado },
      tipoPersona: { fuente: fTipoPersona.fuente, pagina: fTipoPersona.pagina, estado: fTipoPersona.estado },
      contratista: { fuente: fContratista.fuente, pagina: fContratista.pagina, estado: fContratista.estado },
      identificacion: { fuente: fIdentificacion.fuente, pagina: fIdentificacion.pagina, estado: fIdentificacion.estado },
      lugarExpedicion: { fuente: fLugarExp.fuente, pagina: fLugarExp.pagina, estado: fLugarExp.estado },
      representanteLegal: { fuente: fRepLegal.fuente, pagina: fRepLegal.pagina, estado: fRepLegal.estado },
      objeto: { fuente: fObjeto.fuente, pagina: fObjeto.pagina, estado: fObjeto.estado }
    }
  };

  return {
    aptoParaGenerar: faltantes.length === 0 && contradicciones.length === 0,
    faltantes,
    advertencias,
    contradicciones,
    datos
  };
}

/**
 * Mapea los datos validados V2 a las etiquetas exactas de las plantillas Word oficiales.
 */
function buildTemplateVariables(datos, now = new Date()) {
  const fecha = getBogotaDateParts(now);
  const numPagoInt = parseInt(datos.numeroPago, 10);

  const vars = {
    NUM_CONTRATO: datos.codigoContrato || '',
    NUM_PROCESO: datos.codigoProceso || '',
    OBJETO: datos.objeto || '',
    NUM_PAGO: datos.numeroPago || '',
    DIA_NUM: fecha.dayStr,
    DIA_LETRAS: fecha.dayLetters,
    MES: fecha.monthName,
    ANIO: fecha.yearStr,
    PROYECTO: datos.funcionarioProyecta || '',
    REVISO: datos.supervisorRevisa || '',
    // Aliases compatibles
    codigoContrato: datos.codigoContrato || '',
    codigoProceso: datos.codigoProceso || '',
    numeroPago: datos.numeroPago || '',
    numeroActa: datos.numeroActa || '',
    fechaEmision: fecha.displayDate,
    periodo: datos.periodoTexto || '',
    entidad: datos.entidadNombre || ''
  };

  if (datos.tipoPersona === 'JURIDICA') {
    Object.assign(vars, {
      EMP_CONTRATISTA: datos.contratista || '',
      NIT: datos.identificacionNumero || '',
      CONTRATISTA: datos.representanteLegal || '',
      CEDULA: datos.representanteLegalId || '',
      LUGAR_EXP: datos.representanteLegalExp || ''
    });
  } else {
    Object.assign(vars, {
      EMP_CONTRATISTA: '',
      NIT: '',
      CONTRATISTA: datos.contratista || '',
      CEDULA: datos.identificacionNumero || '',
      LUGAR_EXP: datos.lugarExpedicion || ''
    });
  }

  for (let i = 1; i <= 12; i++) {
    const marca = (!Number.isNaN(numPagoInt) && numPagoInt >= 1 && i <= numPagoInt) ? 'X' : '';
    vars[`F${i}`] = marca;
    vars[`R${i}`] = marca;
    vars[`I${i}`] = marca;
    vars[`P${i}`] = marca;
  }

  return vars;
}

class InstitutionalDocumentGenerator {
  constructor({
    db,
    storageRoot = path.resolve(process.env.STORAGE_PATH || path.join(__dirname, '../../../../storage')),
    plantillaNatural = process.env.PLANTILLA_NATURAL || path.resolve(__dirname, '../../../../templates/plantilla_persona_natural.docx'),
    plantillaJuridica = process.env.PLANTILLA_JURIDICA || path.resolve(__dirname, '../../../../templates/plantilla_persona_juridica.docx')
  }) {
    this.db = db;
    this.storageRoot = path.resolve(storageRoot);
    this.plantillaNatural = path.resolve(plantillaNatural);
    this.plantillaJuridica = path.resolve(plantillaJuridica);
  }

  _nextVersion(solicitudId) {
    const row = this.db.prepare(`
      SELECT COALESCE(MAX(version_documento), 0) AS max_ver
      FROM documentos_generados
      WHERE solicitud_id = ?
    `).get(solicitudId);
    return (row?.max_ver || 0) + 1;
  }

  listarDocumentos(solicitudId) {
    const rows = this.db.prepare(`
      SELECT * FROM documentos_generados
      WHERE solicitud_id = ?
      ORDER BY version_documento DESC, id DESC
    `).all(solicitudId);
    return rows.map(r => ({
      id: r.id,
      solicitudId: r.solicitud_id,
      expedienteId: r.expediente_id,
      versionDocumento: r.version_documento,
      tipoDocumento: r.tipo_documento,
      tipoPersona: r.tipo_persona,
      nombreArchivo: r.nombre_archivo,
      rutaArchivo: r.ruta_archivo,
      hashSha256: r.hash_sha256,
      tamanoBytes: r.tamano_bytes,
      plantillaUsada: r.plantilla_usada,
      esDocumentoPrueba: Boolean(r.es_documento_prueba),
      estado: r.estado,
      generadoPor: r.generado_por,
      aprobadoPor: r.aprobado_por,
      fechaAprobacion: r.fecha_aprobacion,
      justificacionAprobacion: r.justificacion_aprobacion,
      datosUtilizados: r.datos_utilizados_json ? JSON.parse(r.datos_utilizados_json) : null,
      creadoEn: r.creado_en
    }));
  }

  obtenerDocumento(solicitudId, docId) {
    const row = this.db.prepare(`
      SELECT * FROM documentos_generados
      WHERE id = ? AND solicitud_id = ?
    `).get(docId, solicitudId);
    if (!row) return null;
    const certRoot = path.join(this.storageRoot, 'certificados');
    validatePathWithinRoot(row.ruta_archivo, certRoot);
    return row;
  }

  /**
   * Genera una nueva versión de borrador Word (.docx) + registro Excel (.xlsx)
   * usando exclusivamente datos consolidados V2. Jamás sobrescribe versiones aprobadas.
   */
  generarBorradores({
    solicitud,
    persistedExpediente,
    generadoPor,
    configInstitucional = {},
    incluirExcel = true,
    now = new Date()
  }) {
    const pre = evaluarYPrepararDatosDocumentales({
      solicitud,
      persistedExpediente,
      configInstitucional
    });

    if (!pre.aptoParaGenerar) {
      return {
        generado: false,
        bloqueado: true,
        faltantes: pre.faltantes,
        contradicciones: pre.contradicciones,
        advertencias: pre.advertencias,
        datos: pre.datos
      };
    }

    const { datos } = pre;
    const rutaPlantilla = datos.tipoPersona === 'JURIDICA'
      ? this.plantillaJuridica
      : this.plantillaNatural;

    if (!fs.existsSync(rutaPlantilla)) {
      return {
        generado: false,
        bloqueado: true,
        faltantes: [{
          campo: 'plantilla',
          descripcion: `Plantilla institucional no encontrada para ${datos.tipoPersona}: ${path.basename(rutaPlantilla)}. Configure PLANTILLA_${datos.tipoPersona} en el entorno.`
        }],
        contradicciones: [],
        advertencias: pre.advertencias,
        datos
      };
    }

    const version = this._nextVersion(solicitud.id);
    const solDir = path.join(this.storageRoot, 'certificados', `sol_${solicitud.id}`);
    fs.mkdirSync(solDir, { recursive: true });

    const safeContrato = sanitizarNombreArchivo(datos.codigoContrato);
    const safeContratista = sanitizarNombreArchivo(datos.contratista).slice(0, 40);
    const baseName = `${safeContrato}-${safeContratista}-C${datos.numeroPago}-v${version}`;

    // 1. Generar Word (.docx) con plantilla oficial
    const templateBinary = fs.readFileSync(rutaPlantilla, 'binary');
    const zip = new PizZip(templateBinary);
    const doc = new Docxtemplater(zip, {
      paragraphLoop: true,
      linebreaks: true,
      delimiters: { start: '{{', end: '}}' },
      nullGetter: () => ''
    });

    const variables = buildTemplateVariables(datos, now);
    doc.render(variables);

    const docxBuffer = doc.getZip().generate({
      type: 'nodebuffer',
      compression: 'DEFLATE'
    });
    const docxName = `${baseName}.docx`;
    const docxPath = path.join(solDir, docxName);
    fs.writeFileSync(docxPath, docxBuffer);
    const docxHash = computeSha256Buffer(docxBuffer);

    const datosSnapshot = {
      ...datos,
      variablesRenderizadas: variables,
      advertencias: pre.advertencias,
      generadoEn: now.toISOString()
    };

    const insertStmt = this.db.prepare(`
      INSERT INTO documentos_generados (
        solicitud_id, expediente_id, version_documento, tipo_documento, tipo_persona,
        nombre_archivo, ruta_archivo, hash_sha256, tamano_bytes, plantilla_usada,
        es_documento_prueba, estado, datos_utilizados_json, generado_por
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BORRADOR', ?, ?)
    `);

    const docxRes = insertStmt.run(
      solicitud.id,
      datos.expedienteId,
      version,
      'CERTIFICADO_WORD',
      datos.tipoPersona,
      docxName,
      docxPath,
      docxHash,
      docxBuffer.length,
      path.basename(rutaPlantilla),
      0,
      JSON.stringify(datosSnapshot),
      generadoPor
    );

    const documentosCreados = [{
      id: docxRes.lastInsertRowid,
      versionDocumento: version,
      tipoDocumento: 'CERTIFICADO_WORD',
      nombreArchivo: docxName,
      rutaArchivo: docxPath,
      hashSha256: docxHash,
      tamanoBytes: docxBuffer.length,
      plantillaUsada: path.basename(rutaPlantilla),
      estado: 'BORRADOR'
    }];

    // 2. Generar Registro Excel (.xlsx) versionado por solicitud + hoja de trazabilidad V2
    if (incluirExcel) {
      const fecha = getBogotaDateParts(now);
      const wb = XLSX.utils.book_new();
      const resumenHeaders = [
        'Solicitud ID', 'Expediente ID', 'Versión Doc', 'Código Contrato', 'Código Proceso',
        'Tipo Persona', 'Contratista / Razón Social', 'Tipo ID', 'Número ID', 'Lugar Expedición',
        'Representante Legal', 'Cuenta / Pago', 'Periodo', 'Soportes Presupuestales',
        'Soportes Pago', 'Fecha Emisión', 'Proyectó', 'Revisó', 'Estado Documento'
      ];
      const resumenRow = [
        solicitud.id,
        datos.expedienteId || '',
        `v${version}`,
        datos.codigoContrato,
        datos.codigoProceso,
        datos.tipoPersona === 'JURIDICA' ? 'Persona Jurídica' : 'Persona Natural',
        datos.contratista,
        datos.identificacionTipo,
        datos.identificacionNumero,
        datos.lugarExpedicion,
        datos.representanteLegal,
        datos.numeroPago,
        datos.periodoTexto,
        (datos.soportesPresupuestales || []).join(', '),
        (datos.soportesPago || []).join(', '),
        fecha.displayDate,
        datos.funcionarioProyecta,
        datos.supervisorRevisa,
        'BORRADOR'
      ];
      const wsResumen = XLSX.utils.aoa_to_sheet([resumenHeaders, resumenRow]);
      XLSX.utils.book_append_sheet(wb, wsResumen, 'Registro_SIA');

      const trazHeaders = ['Campo', 'Valor Utilizado', 'Documento Fuente V2', 'Página', 'Estado Validación'];
      const trazRows = Object.entries(datos.trazabilidadCampos || {}).map(([campo, info]) => ([
        campo,
        typeof datos[campo] === 'object' ? JSON.stringify(datos[campo]) : String(datos[campo] ?? ''),
        info.fuente || 'SIN_FUENTE',
        info.pagina ?? '',
        info.estado || ''
      ]));
      const wsTraz = XLSX.utils.aoa_to_sheet([trazHeaders, ...trazRows]);
      XLSX.utils.book_append_sheet(wb, wsTraz, 'Trazabilidad_V2');

      const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const xlsxName = `Registro_${baseName}.xlsx`;
      const xlsxPath = path.join(solDir, xlsxName);
      fs.writeFileSync(xlsxPath, xlsxBuffer);
      const xlsxHash = computeSha256Buffer(xlsxBuffer);

      const xlsxRes = insertStmt.run(
        solicitud.id,
        datos.expedienteId,
        version,
        'REGISTRO_EXCEL',
        datos.tipoPersona,
        xlsxName,
        xlsxPath,
        xlsxHash,
        xlsxBuffer.length,
        'REGISTRO_EXCEL_V2',
        0,
        JSON.stringify(datosSnapshot),
        generadoPor
      );

      documentosCreados.push({
        id: xlsxRes.lastInsertRowid,
        versionDocumento: version,
        tipoDocumento: 'REGISTRO_EXCEL',
        nombreArchivo: xlsxName,
        rutaArchivo: xlsxPath,
        hashSha256: xlsxHash,
        tamanoBytes: xlsxBuffer.length,
        plantillaUsada: 'REGISTRO_EXCEL_V2',
        estado: 'BORRADOR'
      });
    }

    return {
      generado: true,
      bloqueado: false,
      versionDocumento: version,
      documentos: documentosCreados,
      advertencias: pre.advertencias,
      datos: datosSnapshot
    };
  }

  /**
   * Aprueba de forma inmutable un documento generado (Word o Excel).
   * Registra responsable, fecha y justificación; si es Word, actualiza también el registro Excel maestro.
   */
  aprobarDocumento({ solicitudId, docId, aprobadoPor, justificacion }) {
    if (!justificacion || String(justificacion).trim().length < 8) {
      const err = new Error('Debe registrar una justificación de al menos 8 caracteres para aprobar el documento.');
      err.statusCode = 400;
      throw err;
    }

    const row = this.obtenerDocumento(solicitudId, docId);
    if (!row) {
      const err = new Error('Documento generado no encontrado para esta solicitud.');
      err.statusCode = 404;
      throw err;
    }

    if (row.estado === 'APROBADO') {
      const err = new Error(`La versión v${row.version_documento} ya se encuentra APROBADA y es inmutable. Para cambios, genere una nueva versión.`);
      err.statusCode = 409;
      throw err;
    }

    if (!fs.existsSync(row.ruta_archivo)) {
      const err = new Error('El archivo físico del documento ya no existe en el almacenamiento.');
      err.statusCode = 409;
      throw err;
    }

    const currentHash = computeSha256Buffer(fs.readFileSync(row.ruta_archivo));
    if (currentHash !== row.hash_sha256) {
      const err = new Error('Integridad comprometida: el hash SHA-256 del documento no coincide con el registrado.');
      err.statusCode = 409;
      throw err;
    }

    const fechaAprobacion = new Date().toISOString();
    this.db.prepare(`
      UPDATE documentos_generados
      SET estado = 'APROBADO',
          aprobado_por = ?,
          fecha_aprobacion = ?,
          justificacion_aprobacion = ?
      WHERE id = ? AND solicitud_id = ?
    `).run(aprobadoPor, fechaAprobacion, String(justificacion).trim(), docId, solicitudId);

    // Si se aprobó el Word, agregar fila al libro Excel maestro de control
    if (row.tipo_documento === 'CERTIFICADO_WORD') {
      try {
        const datos = row.datos_utilizados_json ? JSON.parse(row.datos_utilizados_json) : {};
        this._appendToMasterExcel(datos, {
          version: row.version_documento,
          aprobadoPor,
          fechaAprobacion
        });
      } catch (_) {
        // No bloquear la aprobación si el Excel maestro está temporalmente bloqueado
      }
    }

    return {
      id: row.id,
      solicitudId,
      versionDocumento: row.version_documento,
      tipoDocumento: row.tipo_documento,
      nombreArchivo: row.nombre_archivo,
      rutaArchivo: row.ruta_archivo,
      hashSha256: row.hash_sha256,
      estado: 'APROBADO',
      aprobadoPor,
      fechaAprobacion,
      justificacionAprobacion: String(justificacion).trim()
    };
  }

  _appendToMasterExcel(datos, { version, aprobadoPor, fechaAprobacion }) {
    const excelPath = process.env.EXCEL_PATH || path.join(this.storageRoot, 'certificados.xlsx');
    fs.mkdirSync(path.dirname(excelPath), { recursive: true });
    let wb;
    if (fs.existsSync(excelPath)) {
      wb = XLSX.readFile(excelPath);
    } else {
      wb = XLSX.utils.book_new();
      const headers = [
        'Código Contrato', 'Código Proceso', 'Nombre/Empresa',
        'Cédula/NIT', 'Expedición', 'Número Pago',
        'Fecha Aprobación', 'Aprobó', 'Tipo Persona', 'Versión'
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers]), 'Hoja1');
    }
    const sheetName = wb.SheetNames[0] || 'Hoja1';
    const ws = wb.Sheets[sheetName];
    XLSX.utils.sheet_add_aoa(ws, [[
      datos.codigoContrato || '',
      datos.codigoProceso || '',
      datos.contratista || '',
      datos.identificacionNumero || '',
      datos.lugarExpedicion || '',
      datos.numeroPago || '',
      fechaAprobacion,
      aprobadoPor,
      datos.tipoPersona === 'JURIDICA' ? 'Persona Jurídica' : 'Persona Natural',
      `v${version}`
    ]], { origin: -1 });
    XLSX.writeFile(wb, excelPath);
  }
}

module.exports = {
  InstitutionalDocumentGenerator,
  evaluarYPrepararDatosDocumentales,
  buildTemplateVariables
};
