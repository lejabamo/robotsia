const {
  parsearCuentasSolicitadas,
  formatearListaCuentas
} = require('../core/expediente/domain/valueObjects/CuentaCobroPolicy');

const ESTADOS_VALIDACION_SIA = Object.freeze({
  CUMPLE: 'CUMPLE',
  NO_CUMPLE: 'NO_CUMPLE',
  REQUIERE_VERIFICACION: 'REQUIERE_VERIFICACION'
});

const TIPOS_SOLICITUD_COBRO = Object.freeze({
  PRIMERA_INDIVIDUAL: 'PRIMERA_SOLICITUD_INDIVIDUAL',
  PRIMERA_ACUMULADA: 'PRIMERA_SOLICITUD_ACUMULADA',
  SEGUNDA_SOLICITUD: 'SEGUNDA_SOLICITUD',
  SOLICITUD_POSTERIOR: 'SOLICITUD_POSTERIOR',
  INDETERMINADO: 'INDETERMINADO'
});

const DOCUMENTOS_EJECUCION_SIA = Object.freeze([
  {
    codigo: 'INFORME_SUPERVISOR',
    nombreSIA: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR)',
    matchPattern: /INFORMES?\s+DE\s+SUPERVISI[ÓO]N/i
  },
  {
    codigo: 'INFORME_CONTRATISTA',
    nombreSIA: 'INFORMES POR PARTE DEL CONTRATISTA',
    matchPattern: /INFORMES?\s+POR\s+PARTE\s+DEL\s+CONTRATISTA/i
  },
  {
    codigo: 'PAGOS_REALIZADOS',
    nombreSIA: 'PAGOS REALIZADOS (AGR)',
    matchPattern: /PAGOS\s+REALIZADOS/i
  },
  {
    codigo: 'FACTURAS_CUENTAS_COBRO',
    nombreSIA: 'FACTURAS O CUENTAS DE COBRO(AGR)',
    matchPattern: /FACTURAS?\s+O\s+CUENTAS?\s+DE\s+COBRO/i
  }
]);

const FALSE_ACCOUNT_CONTEXT_RE = /\b(?:CUENTA\s+DE\s+AHORROS|CUENTA\s+CORRIENTE|CUENTA\s+BANCARIA|CUENTA\s+CONTABLE|CUENTA\s+CONTRATANTE)\b/gi;

function normalizarTextoSia(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizarHistorialCobros(historialCobros = []) {
  const list = Array.isArray(historialCobros) ? historialCobros : [];
  const seenKeys = new Set();
  const normalizados = [];

  for (const item of list) {
    if (!item) continue;
    const estado = String(item.estado || '').toLowerCase();
    if (estado === 'rechazado' || estado === 'anulado' || estado === 'cancelado') continue;

    const cuentas = parsearCuentasSolicitadas(
      item.cuentas ?? item.numeroPago ?? item.numero_pago ?? item
    );
    if (cuentas.length === 0) continue;

    const key = cuentas.join(',');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    normalizados.push({
      id: item.id ?? null,
      cuentas,
      primeraCuenta: cuentas[0],
      ultimaCuenta: cuentas[cuentas.length - 1],
      esAcumulado: cuentas.length > 1,
      etiqueta: cuentas.length > 1
        ? `Cuentas ${formatearListaCuentas(cuentas)} (acumulado)`
        : `Cuenta ${cuentas[0]}`,
      estado: item.estado || null
    });
  }

  return normalizados.sort((a, b) => a.primeraCuenta - b.primeraCuenta || a.ultimaCuenta - b.ultimaCuenta);
}

/**
 * Resuelve la secuencia real de cobros (Reglas 2, 3, 4, 5, 6, 7 y 8).
 */
function resolverSecuenciaCobros({
  cuentasSolicitadas,
  historialCobros = [],
  esPrimerCobroExplicito = null
} = {}) {
  const cuentasActuales = parsearCuentasSolicitadas(cuentasSolicitadas);
  const historial = normalizarHistorialCobros(historialCobros);

  if (cuentasActuales.length === 0 && esPrimerCobroExplicito !== true) {
    return {
      cuentasActuales: [],
      esAgrupada: false,
      esPrimerCobro: null,
      tipoSolicitud: TIPOS_SOLICITUD_COBRO.INDETERMINADO,
      cobroAnterior: null,
      requiereDocumentosPreviosSia: null,
      indeterminadoMotivo: 'No se pudo identificar el número de cuenta de cobro solicitada.'
    };
  }

  const primeraCuenta = cuentasActuales[0] ?? 1;
  const esAgrupada = cuentasActuales.length > 1;
  const cobrosPrevios = historial.filter(h => h.ultimaCuenta < primeraCuenta);

  // Regla 2 y Regla 8: primer cobro efectivo del contrato
  if (esPrimerCobroExplicito === true || (primeraCuenta === 1 && cobrosPrevios.length === 0)) {
    return {
      cuentasActuales,
      esAgrupada,
      esPrimerCobro: true,
      tipoSolicitud: esAgrupada ? TIPOS_SOLICITUD_COBRO.PRIMERA_ACUMULADA : TIPOS_SOLICITUD_COBRO.PRIMERA_INDIVIDUAL,
      cobroAnterior: null,
      requiereDocumentosPreviosSia: false,
      indeterminadoMotivo: null
    };
  }

  // Regla 3 y Regla 4: buscar el cobro inmediatamente anterior (incluyendo acumulados)
  const anteriorExacto = cobrosPrevios.find(c => c.ultimaCuenta === primeraCuenta - 1) || null;
  let cobroAnterior = anteriorExacto
    ? { ...anteriorExacto, inferidoPorSecuencia: false, historialIncompleto: false }
    : null;

  if (!cobroAnterior) {
    const prevCuenta = primeraCuenta - 1;
    cobroAnterior = {
      id: null,
      cuentas: [prevCuenta],
      primeraCuenta: prevCuenta,
      ultimaCuenta: prevCuenta,
      esAcumulado: false,
      etiqueta: `Cuenta ${prevCuenta}`,
      inferidoPorSecuencia: true,
      historialIncompleto: primeraCuenta >= 3 && cobrosPrevios.length === 0
    };
  }

  const esSegundo = cobrosPrevios.length === 1 || (cobrosPrevios.length === 0 && primeraCuenta === 2);

  return {
    cuentasActuales,
    esAgrupada,
    esPrimerCobro: false,
    tipoSolicitud: esSegundo ? TIPOS_SOLICITUD_COBRO.SEGUNDA_SOLICITUD : TIPOS_SOLICITUD_COBRO.SOLICITUD_POSTERIOR,
    cobroAnterior,
    requiereDocumentosPreviosSia: true,
    indeterminadoMotivo: null
  };
}

function extraerCodigosContratoDeTexto(texto) {
  const norm = normalizarTextoSia(texto);
  const matches = norm.match(/\b\d{3,6}-20\d{2}\b/g) || [];
  return Array.from(new Set(matches));
}

function extraerCuentasDeContenidoONombre({ textoExtraido = '', nombreArchivo = '' }) {
  const cuentasSet = new Set();
  const limpio = normalizarTextoSia(textoExtraido).replace(FALSE_ACCOUNT_CONTEXT_RE, ' ');

  if (limpio) {
    const patronesTexto = [
      /CUENTAS?\s+(?:DE\s+COBRO\s+)?(?:N[°ºO.]?\s*)?([0-9,\sY&AL-]{1,24})/g,
      /(?:PAGO|CTA\.?)\s*(?:N[°ºO.]?\s*)?(\d{1,2}(?:\s*(?:Y|,|AL|-)\s*\d{1,2})*)/g,
      /(?:INFORME|COMPROBANTE(?:\s+DE\s+EGRESO)?)\s+(?:DE\s+SUPERVISI[ÓO]N\s+|DEL\s+CONTRATISTA\s+)?(?:CUENTA|PAGO)?\s*#?\s*(\d{1,2})/g
    ];
    for (const re of patronesTexto) {
      for (const m of limpio.matchAll(re)) {
        for (const n of parsearCuentasSolicitadas(m[1])) {
          cuentasSet.add(n);
        }
      }
    }
  }

  const nombreNorm = normalizarTextoSia(nombreArchivo);
  if (nombreNorm) {
    const patronesNombre = [
      /(?:CUENTA|CTA|PAGO|COBRO)[_\s#-]*(\d{1,2}(?:[_\s-]*(?:Y|AL|-)[_\s-]*\d{1,2})*)/g,
      /\b(\d{1,2})[_\s-]*Y[_\s-]*(\d{1,2})\b/g
    ];
    for (const re of patronesNombre) {
      for (const m of nombreNorm.matchAll(re)) {
        const raw = m[2] ? `${m[1]} y ${m[2]}` : m[1];
        for (const n of parsearCuentasSolicitadas(raw)) {
          cuentasSet.add(n);
        }
      }
    }
  }

  return Array.from(cuentasSet).sort((a, b) => a - b);
}

/**
 * Verifica que un documento en "Documentos de Legalidad Anexados" exista y
 * corresponda al contrato y al cobro inmediatamente anterior (por contenido o metadatos).
 */
function verificarCorrespondenciaDocumentoSia({
  docRequerido,
  filasAnexados = [],
  codigoContrato,
  cobroAnterior,
  cobroActual = []
}) {
  const filasMatch = (Array.isArray(filasAnexados) ? filasAnexados : []).filter(f => {
    const desc = normalizarTextoSia(f?.descripcion);
    return docRequerido.matchPattern.test(desc);
  });

  const filaEjecucion = filasMatch.find(f => /EN\s+EJECUCI[ÓO]N/i.test(normalizarTextoSia(f?.etapaFase))) || filasMatch[0] || null;
  const archivos = Array.isArray(filaEjecucion?.archivos) ? filaEjecucion.archivos : [];

  if (!filaEjecucion || (archivos.length === 0 && (!filaEjecucion.cantidadArchivos || filaEjecucion.cantidadArchivos === 0))) {
    return {
      codigo: docRequerido.codigo,
      nombreSIA: docRequerido.nombreSIA,
      estado: 'FALTANTE',
      archivoCoincidente: null,
      cuentasDetectadas: [],
      evidencia: `Sin archivos registrados en "${docRequerido.nombreSIA}" dentro de Documentos de Legalidad Anexados.`
    };
  }

  if (archivos.length === 0 && filaEjecucion.cantidadArchivos > 0) {
    return {
      codigo: docRequerido.codigo,
      nombreSIA: docRequerido.nombreSIA,
      estado: 'SIN_CONFIRMACION_CONTENIDO',
      archivoCoincidente: null,
      cuentasDetectadas: [],
      evidencia: `SIA reporta ${filaEjecucion.cantidadArchivos} archivo(s) en "${docRequerido.nombreSIA}", pero no fue posible leer el detalle para confirmar si corresponde a ${cobroAnterior.etiqueta}.`
    };
  }

  const codigoObjNorm = normalizarTextoSia(codigoContrato);
  const requeridas = new Set(cobroAnterior.cuentas);
  const actualesSet = new Set(cobroActual);

  let candidatoSinConfirmacion = null;
  let detalleRechazo = null;

  for (const arch of archivos) {
    const texto = String(arch?.textoExtraido || '');
    const nombre = String(arch?.nombreArchivo || '');
    const codigosEnTexto = extraerCodigosContratoDeTexto(texto);

    if (codigosEnTexto.length > 0 && !codigosEnTexto.includes(codigoObjNorm)) {
      detalleRechazo = `El archivo "${nombre}" hace referencia a otro contrato (${codigosEnTexto.join(', ')}) y no a ${codigoContrato}.`;
      continue;
    }

    const cuentasArch = extraerCuentasDeContenidoONombre({ textoExtraido: texto, nombreArchivo: nombre });
    const cubreAnterior = Array.from(requeridas).every(c => cuentasArch.includes(c));
    const soloActual = cuentasArch.length > 0
      && cuentasArch.every(c => actualesSet.has(c) && !requeridas.has(c));

    if (soloActual) {
      detalleRechazo = `El archivo "${nombre}" corresponde al cobro actual (${formatearListaCuentas(cuentasArch)}) y no al cobro anterior (${cobroAnterior.etiqueta}).`;
      continue;
    }

    if (cubreAnterior) {
      const fuenteEv = texto ? 'contenido del PDF y metadatos' : 'nombre/metadatos del archivo en SIA';
      return {
        codigo: docRequerido.codigo,
        nombreSIA: docRequerido.nombreSIA,
        estado: 'VERIFICADO',
        archivoCoincidente: nombre,
        fechaCarga: arch.fechaCarga || null,
        cuentasDetectadas: cuentasArch,
        evidencia: `Verificado "${nombre}" (${fuenteEv}) para contrato ${codigoContrato} y ${cobroAnterior.etiqueta}.`
      };
    }

    if (!candidatoSinConfirmacion) {
      candidatoSinConfirmacion = {
        nombre,
        fechaCarga: arch.fechaCarga || null,
        cuentasArch,
        tieneTexto: texto.length >= 20
      };
    }
  }

  if (candidatoSinConfirmacion) {
    return {
      codigo: docRequerido.codigo,
      nombreSIA: docRequerido.nombreSIA,
      estado: 'SIN_CONFIRMACION_CONTENIDO',
      archivoCoincidente: candidatoSinConfirmacion.nombre,
      fechaCarga: candidatoSinConfirmacion.fechaCarga,
      cuentasDetectadas: candidatoSinConfirmacion.cuentasArch,
      evidencia: `Existe "${candidatoSinConfirmacion.nombre}" en "${docRequerido.nombreSIA}", pero no contiene información suficiente para confirmar que corresponde a ${cobroAnterior.etiqueta}.`
    };
  }

  return {
    codigo: docRequerido.codigo,
    nombreSIA: docRequerido.nombreSIA,
    estado: 'NO_CORRESPONDE',
    archivoCoincidente: null,
    cuentasDetectadas: [],
    evidencia: detalleRechazo || `Los archivos en "${docRequerido.nombreSIA}" no corresponden al contrato ${codigoContrato} / ${cobroAnterior.etiqueta}.`
  };
}

/**
 * Validación secuencial completa de requisitos en SIA Observa.
 */
function validarRequisitosSiaObserva({
  codigoContrato,
  contratoExisteEnSia,
  siaIdc = null,
  cuentasSolicitadas,
  historialCobros = [],
  esPrimerCobroExplicito = null,
  documentosLegalidadAnexados = []
} = {}) {
  const fechaValidacion = new Date().toISOString();
  const secuencia = resolverSecuenciaCobros({
    cuentasSolicitadas,
    historialCobros,
    esPrimerCobroExplicito
  });

  // Regla 1: contrato debe estar registrado en SIA Observa
  if (contratoExisteEnSia === false) {
    return {
      estado: ESTADOS_VALIDACION_SIA.NO_CUMPLE,
      codigoContrato,
      contratoExisteEnSia: false,
      siaIdc: null,
      secuencia,
      documentosExigidos: [],
      documentosVerificados: [],
      observaciones: [
        {
          documento: 'REGISTRO_CONTRATO_SIA_OBSERVA',
          cuentaOPeriodo: secuencia.cuentasActuales.length > 0
            ? `Cuenta(s) ${formatearListaCuentas(secuencia.cuentasActuales)}`
            : 'Contrato completo',
          motivoExigencia: 'Todo contrato en proceso de cobro debe encontrarse registrado en SIA Observa antes de tramitar cuentas.',
          evidenciaUtilizada: `Consulta directa en SIA Observa (cto_base_buscar.aspx) para código "${codigoContrato}": 0 registros coincidentes.`,
          accionRequerida: `Registrar el contrato ${codigoContrato} en SIA Observa y volver a verificar.`
        }
      ],
      resumenTexto: `NO CUMPLE: El contrato ${codigoContrato} no está registrado en SIA Observa.`,
      fechaValidacion
    };
  }

  if (contratoExisteEnSia !== true) {
    return {
      estado: ESTADOS_VALIDACION_SIA.REQUIERE_VERIFICACION,
      codigoContrato,
      contratoExisteEnSia: null,
      siaIdc,
      secuencia,
      documentosExigidos: [],
      documentosVerificados: [],
      observaciones: [
        {
          documento: 'CONSULTA_CONTRATO_SIA_OBSERVA',
          cuentaOPeriodo: secuencia.cuentasActuales.length > 0
            ? `Cuenta(s) ${formatearListaCuentas(secuencia.cuentasActuales)}`
            : 'Contrato completo',
          motivoExigencia: 'No se ha confirmado aún si el contrato se encuentra registrado en SIA Observa.',
          evidenciaUtilizada: 'Sin resultado de consulta vigente en SIA Observa.',
          accionRequerida: 'Ejecutar la verificación en solo lectura en SIA Observa.'
        }
      ],
      resumenTexto: `REQUIERE VERIFICACIÓN: No se ha confirmado el registro del contrato ${codigoContrato} en SIA Observa.`,
      fechaValidacion
    };
  }

  // Regla 7: si no es posible determinar el cobro actual/anterior
  if (secuencia.tipoSolicitud === TIPOS_SOLICITUD_COBRO.INDETERMINADO) {
    return {
      estado: ESTADOS_VALIDACION_SIA.REQUIERE_VERIFICACION,
      codigoContrato,
      contratoExisteEnSia: true,
      siaIdc,
      secuencia,
      documentosExigidos: [],
      documentosVerificados: [],
      observaciones: [
        {
          documento: 'SECUENCIA_CUENTAS_COBRO',
          cuentaOPeriodo: 'Cuenta no determinada',
          motivoExigencia: 'No es posible determinar si se trata del primer cobro o qué cobro anterior debe verificarse en SIA Observa.',
          evidenciaUtilizada: secuencia.indeterminadoMotivo,
          accionRequerida: 'Confirmar el número de cuenta de cobro solicitada en la solicitud o expediente.'
        }
      ],
      resumenTexto: `REQUIERE VERIFICACIÓN: ${secuencia.indeterminadoMotivo}`,
      fechaValidacion
    };
  }

  // Regla 2: primer cobro efectivo (individual o acumulado) -> solo requiere contrato registrado
  if (secuencia.esPrimerCobro) {
    const descCuentas = formatearListaCuentas(secuencia.cuentasActuales);
    return {
      estado: ESTADOS_VALIDACION_SIA.CUMPLE,
      codigoContrato,
      contratoExisteEnSia: true,
      siaIdc,
      secuencia,
      documentosExigidos: [],
      documentosVerificados: [],
      observaciones: [],
      resumenTexto: `CUMPLE: Contrato ${codigoContrato} registrado en SIA Observa (IDC: ${siaIdc || 'N/A'}). Al ser el primer cobro (${secuencia.esAgrupada ? `cuentas acumuladas ${descCuentas}` : `cuenta ${descCuentas}`}), no se exigen documentos de cobros anteriores.`,
      fechaValidacion
    };
  }

  // Reglas 3, 4 y 5: verificar los 4 documentos del cobro inmediatamente anterior
  const cobroAnt = secuencia.cobroAnterior;
  const verificados = DOCUMENTOS_EJECUCION_SIA.map(docReq =>
    verificarCorrespondenciaDocumentoSia({
      docRequerido: docReq,
      filasAnexados: documentosLegalidadAnexados,
      codigoContrato,
      cobroAnterior: cobroAnt,
      cobroActual: secuencia.cuentasActuales
    })
  );

  const observaciones = [];
  for (const v of verificados) {
    if (v.estado === 'VERIFICADO') continue;

    if (v.estado === 'FALTANTE' || v.estado === 'NO_CORRESPONDE') {
      observaciones.push({
        documento: v.nombreSIA,
        cuentaOPeriodo: cobroAnt.etiqueta,
        motivoExigencia: `Por tratarse de una solicitud posterior (${formatearListaCuentas(secuencia.cuentasActuales)}), el cobro inmediatamente anterior (${cobroAnt.etiqueta}) debe tener cargado "${v.nombreSIA}" en SIA Observa → Documentos de Legalidad Anexados.`,
        evidenciaUtilizada: v.evidencia,
        accionRequerida: `Cargar o corregir "${v.nombreSIA}" correspondiente a ${cobroAnt.etiqueta} en SIA Observa y re-verificar.`
      });
    } else if (v.estado === 'SIN_CONFIRMACION_CONTENIDO') {
      observaciones.push({
        documento: v.nombreSIA,
        cuentaOPeriodo: cobroAnt.etiqueta,
        motivoExigencia: `Se requiere confirmar que el soporte cargado en "${v.nombreSIA}" corresponde realmente al contrato ${codigoContrato} y a ${cobroAnt.etiqueta}.`,
        evidenciaUtilizada: v.evidencia,
        accionRequerida: `Verificar manualmente en SIA Observa que "${v.archivoCoincidente || v.nombreSIA}" pertenezca a ${cobroAnt.etiqueta}.`
      });
    }
  }

  const hayFaltantesONoCorresponde = verificados.some(v => v.estado === 'FALTANTE' || v.estado === 'NO_CORRESPONDE');
  const haySinConfirmacion = verificados.some(v => v.estado === 'SIN_CONFIRMACION_CONTENIDO');

  let estado = ESTADOS_VALIDACION_SIA.CUMPLE;
  let resumenTexto = `CUMPLE: Contrato ${codigoContrato} registrado en SIA Observa y se verificaron los 4 documentos obligatorios del cobro anterior (${cobroAnt.etiqueta}).`;

  if (hayFaltantesONoCorresponde) {
    estado = ESTADOS_VALIDACION_SIA.NO_CUMPLE;
    const falt = verificados.filter(v => v.estado === 'FALTANTE' || v.estado === 'NO_CORRESPONDE').map(v => v.nombreSIA).join(', ');
    resumenTexto = `NO CUMPLE: Faltan o no corresponden documentos del cobro anterior (${cobroAnt.etiqueta}) en SIA Observa: ${falt}.`;
  } else if (haySinConfirmacion || cobroAnt.historialIncompleto) {
    estado = ESTADOS_VALIDACION_SIA.REQUIERE_VERIFICACION;
    resumenTexto = `REQUIERE VERIFICACIÓN: Existen archivos en SIA Observa, pero no fue posible confirmar con certeza el contenido/secuencia de ${cobroAnt.etiqueta}.`;
  }

  return {
    estado,
    codigoContrato,
    contratoExisteEnSia: true,
    siaIdc,
    secuencia,
    documentosExigidos: DOCUMENTOS_EJECUCION_SIA.map(d => d.nombreSIA),
    documentosVerificados: verificados,
    observaciones,
    resumenTexto,
    fechaValidacion
  };
}

module.exports = {
  ESTADOS_VALIDACION_SIA,
  TIPOS_SOLICITUD_COBRO,
  DOCUMENTOS_EJECUCION_SIA,
  normalizarHistorialCobros,
  resolverSecuenciaCobros,
  extraerCuentasDeContenidoONombre,
  verificarCorrespondenciaDocumentoSia,
  validarRequisitosSiaObserva
};
