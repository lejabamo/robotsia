const ESCENARIOS = Object.freeze({
    PRIMERA_CUENTA: 'ESCENARIO_A_PRIMERA_CUENTA',
    CUENTA_POSTERIOR: 'ESCENARIO_B_CUENTA_POSTERIOR'
});

const MAX_CUENTA_NUM = 36;
const FALSE_ACCOUNT_CONTEXT_RE = /\b(?:CUENTA\s+DE\s+AHORROS|CUENTA\s+CORRIENTE|CUENTA\s+BANCARIA|CUENTA\s+CONTABLE|CUENTA\s+CONTRATANTE)\b/i;

/**
 * Parsea una o varias cuentas de cobro solicitadas desde número, arreglo o texto:
 * - "1", 2, [3, 4], "1 y 2", "1, 2 y 3", "1, 2, 3 y 4", "5, 6 y 7", "5-7", "5 al 7", "Cuentas 8, 9 y 10"
 * Devuelve un arreglo inmutable ordenado y sin duplicados de enteros positivos (1..36).
 */
function parsearCuentasSolicitadas(input) {
    if (input === null || input === undefined || input === '') return Object.freeze([]);

    const set = new Set();
    const agregar = (n) => {
        const num = Number(n);
        if (Number.isInteger(num) && num >= 1 && num <= MAX_CUENTA_NUM) {
            set.add(num);
        }
    };

    if (typeof input === 'number') {
        agregar(input);
        return Object.freeze(Array.from(set));
    }

    if (Array.isArray(input)) {
        for (const item of input) {
            for (const n of parsearCuentasSolicitadas(item)) agregar(n);
        }
        return Object.freeze(Array.from(set).sort((a, b) => a - b));
    }

    const texto = String(input)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/(\d)\s*(Y|&|AL)\s*(\d)/g, '$1 $2 $3')
        .replace(/(\d)\s*(Y|&|AL)\s*(\d)/g, '$1 $2 $3');

    // 1. Expandir rangos explícitos: "5-7", "5 AL 7", "5 A LA 7", "5 HASTA 7"
    const textoSinRangos = texto.replace(
        /\b0?(\d{1,2})\s*(?:-|AL|HASTA(?:\s+LA)?|A\s+LA)\s*0?(\d{1,2})\b/g,
        (_m, aStr, bStr) => {
            const a = parseInt(aStr, 10);
            const b = parseInt(bStr, 10);
            if (a >= 1 && b >= a && b <= MAX_CUENTA_NUM && (b - a) <= 24) {
                for (let k = a; k <= b; k++) agregar(k);
            } else {
                agregar(a);
                agregar(b);
            }
            return ' ';
        }
    );

    // 2. Extraer números individuales restantes (evitando años 20xx)
    const tokens = textoSinRangos.match(/\b\d{1,4}\b/g) || [];
    for (const tok of tokens) {
        if (/^20\d{2}$/.test(tok)) continue;
        agregar(parseInt(tok, 10));
    }

    return Object.freeze(Array.from(set).sort((a, b) => a - b));
}

function sonCuentasConsecutivas(cuentas = []) {
    if (!Array.isArray(cuentas) || cuentas.length === 0) return false;
    for (let i = 1; i < cuentas.length; i++) {
        if (cuentas[i] - cuentas[i - 1] !== 1) return false;
    }
    return true;
}

/**
 * Calcula el plan normativo de verificación y descarga de documentos según la primera
 * cuenta del grupo solicitado (Escenario A = comienza en 1; Escenario B = comienza > 1).
 */
function calcularPlanCuentaCobro(input) {
    const cuentas = parsearCuentasSolicitadas(input);
    if (cuentas.length === 0) {
        return Object.freeze({
            valido: false,
            cuentasSolicitadas: Object.freeze([]),
            primeraCuenta: null,
            ultimaCuenta: null,
            esAgrupada: false,
            consecutivas: false,
            escenario: null,
            requiereComprobanteEgreso: false,
            cuentaComprobanteRequerida: null,
            cuentasInformesRequeridas: Object.freeze([]),
            cuentaAnterior: null,
            preferirInformeAgrupadoExacto: false,
            permiteInformeAgrupadoQueIncluyaCuentaAnterior: false
        });
    }

    const primeraCuenta = cuentas[0];
    const ultimaCuenta = cuentas[cuentas.length - 1];
    const esAgrupada = cuentas.length > 1;
    const consecutivas = sonCuentasConsecutivas(cuentas);

    if (primeraCuenta === 1) {
        return Object.freeze({
            valido: true,
            cuentasSolicitadas: cuentas,
            primeraCuenta,
            ultimaCuenta,
            esAgrupada,
            consecutivas,
            escenario: ESCENARIOS.PRIMERA_CUENTA,
            requiereComprobanteEgreso: false,
            cuentaComprobanteRequerida: null,
            cuentasInformesRequeridas: cuentas,
            cuentaAnterior: null,
            preferirInformeAgrupadoExacto: esAgrupada,
            permiteInformeAgrupadoQueIncluyaCuentaAnterior: false
        });
    }

    const cuentaAnterior = primeraCuenta - 1;
    return Object.freeze({
        valido: true,
        cuentasSolicitadas: cuentas,
        primeraCuenta,
        ultimaCuenta,
        esAgrupada,
        consecutivas,
        escenario: ESCENARIOS.CUENTA_POSTERIOR,
        requiereComprobanteEgreso: true,
        cuentaComprobanteRequerida: cuentaAnterior,
        cuentasInformesRequeridas: Object.freeze([cuentaAnterior]),
        cuentaAnterior,
        preferirInformeAgrupadoExacto: false,
        permiteInformeAgrupadoQueIncluyaCuentaAnterior: true
    });
}

/**
 * Extrae números de cuenta individuales o agrupados desde títulos/nombres/textos de documentos,
 * ignorando contextos bancarios o contables.
 */
function extraerCuentasDeTexto(texto) {
    const raw = String(texto || '');
    if (!raw.trim()) return Object.freeze([]);

    const norm = raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();

    const set = new Set();
    const agregarSiValido = (num, idx, len) => {
        if (!Number.isInteger(num) || num < 1 || num > MAX_CUENTA_NUM) return;
        const win = norm.slice(Math.max(0, idx - 25), Math.min(norm.length, idx + len + 25));
        if (FALSE_ACCOUNT_CONTEXT_RE.test(win)) return;
        set.add(num);
    };

    // Grupos explícitos: "CUENTAS 1, 2 y 3", "PAGOS 1 y 2", "CUOTAS 1 AL 4"
    const grupoRe = /\b(?:CUENTAS?|PAGOS?|CUOTAS?|INFORME(?:S)?(?:\s+(?:DE\s+)?(?:SUPERVISI[ÓO]N|CONTRATISTA|ACTIVIDADES))?)\s+(?:DE\s+COBRO\s+)?(?:NO\.?|N[°º]\.?|#)?\s*(0?\d{1,2}(?:\s*(?:,|Y|&|-|AL)\s*0?\d{1,2})+)\b/gi;
    let m;
    while ((m = grupoRe.exec(norm)) !== null) {
        for (const n of parsearCuentasSolicitadas(m[1])) {
            agregarSiValido(n, m.index, m[0].length);
        }
    }

    // Individuales explícitos: "CUENTA No. 2", "PAGO 01", "CE 24607 CUENTA 2"
    const indivRe = /\b(?:CUENTA(?:\s+DE\s+COBRO)?|PAGO|CUOTA|ACTA\s+PARCIAL)\s*(?:NO\.?|N[°º]\.?|#|:)?\s*0?(\d{1,2})\b(?!\s*-\s*20\d{2})/gi;
    while ((m = indivRe.exec(norm)) !== null) {
        agregarSiValido(parseInt(m[1], 10), m.index, m[0].length);
    }

    return Object.freeze(Array.from(set).sort((a, b) => a - b));
}

function normalizarCuentasCandidato(cand) {
    if (!cand || typeof cand !== 'object') return [];
    if (Array.isArray(cand.cuentas) && cand.cuentas.length > 0) {
        return [...parsearCuentasSolicitadas(cand.cuentas)];
    }
    if (typeof cand.numeroCuentaDetectada === 'number' && Number.isInteger(cand.numeroCuentaDetectada)) {
        return [cand.numeroCuentaDetectada];
    }
    return [...extraerCuentasDeTexto(`${cand.nombre || ''} ${cand.texto || ''} ${cand.titulo || ''}`)];
}

function mismosElementosOrdenados(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

/**
 * Selecciona qué documentos corresponden según la política de cuentas de cobro.
 * Nunca sustituye un documento faltante por el de otra cuenta no pertinente.
 */
function seleccionarDocumentosSegunPolitica(candidatos = [], plan, tipoDocumental) {
    const lista = Array.isArray(candidatos) ? candidatos : [];
    if (!plan || !plan.valido) {
        return {
            aplica: true,
            requeridos: lista,
            omitidos: [],
            faltante: null,
            modoSeleccion: 'SIN_PLAN_CUENTAS'
        };
    }

    const normalizados = lista.map((cand) => ({
        cand,
        cuentas: normalizarCuentasCandidato(cand)
    }));

    if (tipoDocumental === 'COMPROBANTE_EGRESO') {
        if (!plan.requiereComprobanteEgreso) {
            return {
                aplica: false,
                requeridos: [],
                omitidos: lista,
                faltante: null,
                modoSeleccion: 'NO_APLICA_PRIMERA_CUENTA'
            };
        }

        const cuentaReq = plan.cuentaComprobanteRequerida;
        const requeridos = normalizados
            .filter(item => item.cuentas.includes(cuentaReq))
            .map(item => item.cand);
        const omitidos = normalizados
            .filter(item => !item.cuentas.includes(cuentaReq))
            .map(item => item.cand);

        if (requeridos.length === 0) {
            return {
                aplica: true,
                requeridos: [],
                omitidos,
                faltante: {
                    tipo: 'COMPROBANTE_EGRESO',
                    cuentaRequerida: cuentaReq,
                    motivo: `Falta el Comprobante de Egreso de la cuenta ${cuentaReq} (requerido para tramitar desde la cuenta ${plan.primeraCuenta})`
                },
                modoSeleccion: 'FALTANTE_COMPROBANTE_EGRESO'
            };
        }

        return {
            aplica: true,
            requeridos,
            omitidos,
            faltante: null,
            modoSeleccion: 'COMPROBANTE_CUENTA_ANTERIOR'
        };
    }

    // INFORME_SUPERVISOR / INFORME_CONTRATISTA
    const reqCuentas = [...plan.cuentasInformesRequeridas];

    if (plan.escenario === ESCENARIOS.PRIMERA_CUENTA) {
        if (reqCuentas.length > 1) {
            // Prioridad absoluta al informe agrupado exacto (ej. 1 y 2 / 1, 2 y 3)
            const agrupadosExactos = normalizados
                .filter(item => mismosElementosOrdenados(item.cuentas, reqCuentas))
                .map(item => item.cand);

            if (agrupadosExactos.length > 0) {
                const exactSet = new Set(agrupadosExactos);
                return {
                    aplica: true,
                    requeridos: agrupadosExactos,
                    omitidos: lista.filter(c => !exactSet.has(c)),
                    faltante: null,
                    modoSeleccion: 'AGRUPADO_EXACTO'
                };
            }

            // Fallback: individuales que cubran exactamente todas las cuentas del grupo
            const individualesDelGrupo = normalizados.filter(item =>
                item.cuentas.length === 1 && reqCuentas.includes(item.cuentas[0])
            );
            const cubiertas = new Set(individualesDelGrupo.map(i => i.cuentas[0]));
            if (reqCuentas.every(c => cubiertas.has(c))) {
                const indSet = new Set(individualesDelGrupo.map(i => i.cand));
                return {
                    aplica: true,
                    requeridos: individualesDelGrupo.map(i => i.cand),
                    omitidos: lista.filter(c => !indSet.has(c)),
                    faltante: null,
                    modoSeleccion: 'INDIVIDUALES_COMPLETOS'
                };
            }

            return {
                aplica: true,
                requeridos: [],
                omitidos: lista,
                faltante: {
                    tipo: tipoDocumental,
                    cuentasRequeridas: reqCuentas,
                    motivo: `Falta ${tipoDocumental} agrupado para las cuentas ${reqCuentas.join(', ')}`
                },
                modoSeleccion: 'FALTANTE_INFORME_AGRUPADO'
            };
        }

        // Solicitud individual de la cuenta 1
        const exactos1 = normalizados
            .filter(item => mismosElementosOrdenados(item.cuentas, [1]))
            .map(item => item.cand);
        if (exactos1.length > 0) {
            const set1 = new Set(exactos1);
            return {
                aplica: true,
                requeridos: exactos1,
                omitidos: lista.filter(c => !set1.has(c)),
                faltante: null,
                modoSeleccion: 'INDIVIDUAL_EXACTO'
            };
        }

        const agrupadosIncluyendo1 = normalizados
            .filter(item => item.cuentas.length > 1 && item.cuentas.includes(1))
            .map(item => item.cand);
        if (agrupadosIncluyendo1.length > 0) {
            const setAg1 = new Set(agrupadosIncluyendo1);
            return {
                aplica: true,
                requeridos: agrupadosIncluyendo1,
                omitidos: lista.filter(c => !setAg1.has(c)),
                faltante: null,
                modoSeleccion: 'AGRUPADO_INCLUYE_CUENTA_1'
            };
        }

        return {
            aplica: true,
            requeridos: [],
            omitidos: lista,
            faltante: {
                tipo: tipoDocumental,
                cuentasRequeridas: [1],
                motivo: `Falta ${tipoDocumental} de la cuenta 1`
            },
            modoSeleccion: 'FALTANTE_INFORME_CUENTA_1'
        };
    }

    // Escenario B: primeraCuenta > 1 -> requiere informe de la cuentaAnterior (individual o agrupado que la incluya)
    const target = plan.cuentaAnterior;
    const exactosAnterior = normalizados
        .filter(item => mismosElementosOrdenados(item.cuentas, [target]))
        .map(item => item.cand);

    if (exactosAnterior.length > 0) {
        const setEx = new Set(exactosAnterior);
        return {
            aplica: true,
            requeridos: exactosAnterior,
            omitidos: lista.filter(c => !setEx.has(c)),
            faltante: null,
            modoSeleccion: 'CUENTA_ANTERIOR_EXACTA'
        };
    }

    // Regla especial: cuenta anterior incluida en un documento agrupado válido (ej. cuentas 1 y 2 juntas cuando se tramita 3 y 4)
    const agrupadosIncluyendoAnterior = normalizados
        .filter(item => item.cuentas.length > 1 && item.cuentas.includes(target))
        .map(item => item.cand);

    if (agrupadosIncluyendoAnterior.length > 0) {
        const setAg = new Set(agrupadosIncluyendoAnterior);
        return {
            aplica: true,
            requeridos: agrupadosIncluyendoAnterior,
            omitidos: lista.filter(c => !setAg.has(c)),
            faltante: null,
            modoSeleccion: 'AGRUPADO_ANTERIOR_INCLUYE_CUENTA'
        };
    }

    return {
        aplica: true,
        requeridos: [],
        omitidos: lista,
        faltante: {
            tipo: tipoDocumental,
            cuentasRequeridas: [target],
            motivo: `Falta ${tipoDocumental} de la cuenta anterior (${target})`
        },
        modoSeleccion: 'FALTANTE_INFORME_ANTERIOR'
    };
}

const INVALID_CONTRACTOR_RE = /^(?:NO_ENCONTRADO|NO ENCONTRADO|SIN_CONTRATISTA|SIN CONTRATISTA|PENDIENTE|DESCONOCIDO|N\/A|NA|NULL|UNDEFINED|-+)$/i;

function esNombreContratistaValido(nombre) {
    if (nombre === null || nombre === undefined) return false;
    const raw = String(nombre).replace(/\s+/g, ' ').trim();
    if (raw.length < 3) return false;
    if (/^\d+$/.test(raw)) return false;
    const norm = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (INVALID_CONTRACTOR_RE.test(norm)) return false;
    return true;
}

function formatearListaCuentas(cuentas = []) {
    if (!Array.isArray(cuentas) || cuentas.length === 0) return null;
    if (cuentas.length === 1) return String(cuentas[0]);
    if (cuentas.length === 2) return `${cuentas[0]} y ${cuentas[1]}`;
    return `${cuentas.slice(0, -1).join(', ')} y ${cuentas[cuentas.length - 1]}`;
}

/**
 * Construye el resumen estructurado del trámite antes y durante la validación documental.
 */
function construirResumenTramite({
    codigoContrato = null,
    contratista = null,
    contratistaVerificado = false,
    fuenteContratista = null,
    cuentasSolicitadas = null,
    analizado = false,
    completo = false,
    bloqueado = false,
    enProceso = false
} = {}) {
    const plan = calcularPlanCuentaCobro(cuentasSolicitadas);
    const cuentasLabel = formatearListaCuentas(plan.cuentasSolicitadas);
    const contratistaLimpio = esNombreContratistaValido(contratista)
        ? String(contratista).replace(/\s+/g, ' ').trim()
        : null;
    const contratistaEncontrado = Boolean(contratistaLimpio);
    const advertenciaContratista = contratistaEncontrado
        ? null
        : 'No se encontró el nombre oficial del contratista para este contrato en el sistema.';

    let icono = '⚠️';
    let titulo = 'CUENTA DE COBRO POR IDENTIFICAR';
    let tipoSolicitud = 'Por identificar';
    let etiquetaCuentas = 'Cuenta por cobrar';
    let comprobanteEgresoEtiqueta = 'Comprobante de egreso';
    let comprobanteEgresoValor = 'Por definir';
    let estadoDefault = 'Pendiente de identificación de cuenta';
    let informesValidacionLabel = 'Por definir';
    let advertenciaCuentas = null;

    if (plan.valido && plan.escenario === ESCENARIOS.PRIMERA_CUENTA) {
        icono = '✅';
        titulo = plan.esAgrupada ? 'PRIMERA SOLICITUD DE COBRO' : 'PRIMERA CUENTA DE COBRO';
        tipoSolicitud = plan.esAgrupada ? 'Primera solicitud agrupada' : 'Primera cuenta';
        etiquetaCuentas = plan.esAgrupada ? 'Cuentas por cobrar' : 'Cuenta por cobrar';
        comprobanteEgresoEtiqueta = 'Comprobante de egreso anterior';
        comprobanteEgresoValor = 'No requerido';
        estadoDefault = 'Listo para validación documental';
        informesValidacionLabel = plan.esAgrupada
            ? `Cuentas ${cuentasLabel} (agrupado)`
            : `Cuenta ${cuentasLabel}`;
    } else if (plan.valido && plan.escenario === ESCENARIOS.CUENTA_POSTERIOR) {
        icono = '📋';
        titulo = 'CUENTAS DE COBRO POR TRAMITAR';
        tipoSolicitud = plan.esAgrupada ? 'Cuentas posteriores agrupadas' : 'Cuenta posterior';
        etiquetaCuentas = plan.esAgrupada ? 'Cuentas por cobrar' : 'Cuenta por cobrar';
        comprobanteEgresoEtiqueta = 'Comprobante de egreso requerido';
        comprobanteEgresoValor = `Cuenta ${plan.cuentaComprobanteRequerida}`;
        estadoDefault = 'Pendiente de validación documental';
        informesValidacionLabel = `Cuenta ${plan.cuentaAnterior} (anterior)`;
    } else {
        advertenciaCuentas = 'No se identificó el número de cuenta de cobro en la solicitud.';
    }

    let estadoValidacion = estadoDefault;
    if (enProceso) {
        estadoValidacion = 'En validación documental';
    } else if (analizado) {
        estadoValidacion = (completo && !bloqueado)
            ? 'Validación documental completa'
            : 'Detenido en validación documental';
    }

    return Object.freeze({
        icono,
        titulo,
        codigoContrato: codigoContrato ? String(codigoContrato).trim() : null,
        contratista: contratistaLimpio,
        contratistaEncontrado,
        contratistaVerificado: Boolean(contratistaEncontrado && contratistaVerificado),
        fuenteContratista: contratistaEncontrado ? (fuenteContratista || null) : null,
        advertenciaContratista,
        advertenciaCuentas,
        cuentasSolicitadas: plan.cuentasSolicitadas,
        cuentasLabel,
        etiquetaCuentas,
        tipoSolicitud,
        esPrimeraCuenta: plan.escenario === ESCENARIOS.PRIMERA_CUENTA,
        esAgrupada: plan.esAgrupada,
        escenario: plan.escenario,
        requiereComprobanteEgreso: plan.requiereComprobanteEgreso,
        cuentaComprobanteRequerida: plan.cuentaComprobanteRequerida,
        comprobanteEgresoEtiqueta,
        comprobanteEgresoValor,
        cuentasInformesRequeridas: plan.cuentasInformesRequeridas,
        informesValidacionLabel,
        estadoValidacion
    });
}

module.exports = Object.freeze({
    ESCENARIOS,
    parsearCuentasSolicitadas,
    sonCuentasConsecutivas,
    calcularPlanCuentaCobro,
    extraerCuentasDeTexto,
    seleccionarDocumentosSegunPolitica,
    esNombreContratistaValido,
    formatearListaCuentas,
    construirResumenTramite
});
