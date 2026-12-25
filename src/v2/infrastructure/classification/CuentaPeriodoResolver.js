const TipoDocumentalCatalog = require('../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const CuentaCobroPolicy = require('../../core/expediente/domain/valueObjects/CuentaCobroPolicy');
const { SECURITY_FLAGS } = require('../security/DocumentTextSanitizer');
const { buildSafeEvidenceText } = require('./RuleBasedDocumentClassifier');

const {
    CODIGOS,
    PERTINENCIA_CUENTA_ORIGEN,
    RELACION_DOCUMENTAL,
    POLITICA_CONFLICTO_VERSION,
    OBLIGATORIOS_CUENTA_DEFAULT
} = TipoDocumentalCatalog;

const SPANISH_MONTHS = Object.freeze({
    enero: 1, ene: 1,
    febrero: 2, feb: 2,
    marzo: 3, mar: 3,
    abril: 4, abr: 4,
    mayo: 5, may: 5,
    junio: 6, jun: 6,
    julio: 7, jul: 7,
    agosto: 8, ago: 8,
    septiembre: 9, setiembre: 9, sep: 9, sept: 9,
    octubre: 10, oct: 10,
    noviembre: 11, nov: 11,
    diciembre: 12, dic: 12
});

const REGULAR_PERIOD_MIN_DAYS = 24;
const REGULAR_PERIOD_MAX_DAYS = 35;
const MAX_REASONABLE_ACCOUNT_NUMBER = 24;
const MS_PER_DAY = 86400000;

function pad2(n) {
    return String(n).padStart(2, '0');
}

function toIsoDate(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
        return null;
    }
    return `${y}-${pad2(m)}-${pad2(d)}`;
}

function parseIsoToUtcMs(iso) {
    if (typeof iso !== 'string') return null;
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const verified = toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (!verified) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function parseFlexibleDate(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().replace(/\s+/g, ' ');

    // ISO: YYYY-MM-DD (tolerando espacios alrededor de guiones, ej. "2026 -07 -02")
    let m = cleaned.match(/^(\d{4})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{1,2})$/);
    if (m) return toIsoDate(m[1], m[2], m[3]);

    // DD/MM/YYYY o DD-MM-YYYY
    m = cleaned.match(/^(\d{1,2})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{4})$/);
    if (m) return toIsoDate(m[3], m[2], m[1]);

    // "23 de enero de 2026" o "15 jul. 2026"
    m = cleaned.match(/^(\d{1,2})\s+(?:de\s+)?([a-záéíóúñ]+)\.?\s+(?:de\s+|del\s+)?(\d{4})$/i);
    if (m) {
        const monthKey = m[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const month = SPANISH_MONTHS[monthKey];
        if (month) return toIsoDate(m[3], month, m[1]);
    }

    return null;
}

function normalizeContractCode(code) {
    if (typeof code !== 'string') return null;
    const cleaned = code.replace(/\s+/g, '').replace(/\./g, '').toUpperCase();
    const m = cleaned.match(/^(\d{2,6})-?(20\d{2})$/);
    if (m) return `${m[1]}-${m[2]}`;
    return cleaned || null;
}

function normalizePagesSafe(input = {}) {
    const rawPages = Array.isArray(input.pages) && input.pages.length > 0
        ? input.pages.map((p, idx) => ({
            pageNumber: typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : idx + 1,
            text: typeof p === 'string' ? p : (p.text || '')
        }))
        : (typeof input.rawText === 'string'
            ? input.rawText.split('\f').map((text, idx) => ({ pageNumber: idx + 1, text }))
            : []);

    const safePages = [];
    const securityFlags = new Set();
    let excludedLinesTotal = 0;

    for (const p of rawPages) {
        const res = buildSafeEvidenceText(p.text);
        excludedLinesTotal += res.excludedLinesCount;
        for (const f of res.sanitized.securityFlags) securityFlags.add(f);
        safePages.push({
            pageNumber: p.pageNumber,
            safeText: res.safeText
        });
    }

    return {
        safePages,
        fullSafeText: safePages.map(p => p.safeText).filter(Boolean).join('\n\n'),
        securityFlags: Array.from(securityFlags),
        excludedLinesTotal
    };
}

/**
 * Extrae números de contrato declarados en el contenido seguro del documento.
 * Soporta formatos NNNN-YYYY, "No. DE CONTRATO ... NNNN-YYYY",
 * y formatos presupuestales donde Contrato y Vigencia aparecen en campos separados.
 */
function extractContractCodesFromPages(safePages) {
    const found = new Map(); // code -> { regla, pagina, fragmento }

    const register = (rawCode, regla, pagina, fragmento) => {
        const normalized = normalizeContractCode(rawCode);
        if (!normalized) return;
        if (!found.has(normalized)) {
            found.set(normalized, {
                codigo: normalized,
                regla,
                pagina,
                fragmento: String(fragmento).replace(/\s+/g, ' ').trim().slice(0, 120)
            });
        }
    };

    for (const page of safePages) {
        const text = page.safeText;
        if (!text) continue;

        // 1. Declaración directa: "CONTRATO [ELECTRÓNICO] [DE PRESTACIÓN...] [No.] NNNN-YYYY"
        const directRe = /\b(?:NO\.?\s*DE\s+CONTRATO|CONTRATO(?:\s+ELECTR[ÓO]NICO)?(?:\s+DE\s+PRESTACI[ÓO]N\s+DE\s+SERVICIOS(?:\s+ELECTR[ÓO]NICO)?)?(?:\s+(?:NO\.?|N[°º]\.?|#))?|CTO\.?\s*(?:NO\.?|N[°º]\.?|#)?)\s*:?\s*(\d{2,6}\s*-\s*20\d{2})\b/gi;
        let m;
        while ((m = directRe.exec(text)) !== null) {
            register(m[1], 'CONTRACT_DIRECT_PATTERN', page.pageNumber, m[0]);
        }

        // 2. Tabla cabecera GC-F05 / GC-F04 donde "No. DE CONTRATO" precede al valor en la fila siguiente
        const tableHeaderRe = /NO\.?\s*DE\s+CONTRATO\b[\s\S]{0,140}?(\d{2,6}\s*-\s*20\d{2})/gi;
        // 2b. Formato tabla OCR donde el código aparece justo antes de "CONTRATO" (ej. "4940-2026 CONTRATO")
        const beforeContratoRe = /\b(\d{2,6}\s*-\s*20\d{2})\s+CONTRATO\b/gi;
        while ((m = beforeContratoRe.exec(text)) !== null) {
            register(m[1], 'CONTRACT_BEFORE_LABEL_OCR', page.pageNumber, m[0]);
        }
        // 2c. Formato OCR donde "No. DE 4968-2026" o tabla "NÚMERODE | NÚMERO ..." separa la palabra CONTRATO
        const ocrNoDeRe = /\b(?:NO\.?|N[°º]\.?|N[ÚU]MERO)\s*DE\s+(\d{2,6}\s*-\s*20\d{2})\b/gi;
        while ((m = ocrNoDeRe.exec(text)) !== null) {
            register(m[1], 'CONTRACT_NO_DE_OCR', page.pageNumber, m[0]);
        }
        const ocrNumeroDeTableRe = /\bN[ÚU]MERO\s*DE\b[\s\S]{0,600}?\b(\d{2,6}\s*-\s*20\d{2})\b/gi;
        while ((m = ocrNumeroDeTableRe.exec(text)) !== null) {
            register(m[1], 'CONTRACT_NUMERO_DE_TABLE_OCR', page.pageNumber, m[0]);
        }
        while ((m = tableHeaderRe.exec(text)) !== null) {
            register(m[1], 'CONTRACT_TABLE_HEADER_PATTERN', page.pageNumber, m[0]);
        }

        // 3. Formato presupuestal RP / CDP: "Vigencia [Fiscal]: 2.026" + "Contrato: NNNN" o "AL CTO NNNN"
        const vigenciaMatch = text.match(/\bVIGENCIA(?:\s+FISCAL)?\s*:?\s*(2\.?0\d{2})\b/i);
        if (vigenciaMatch) {
            const year = vigenciaMatch[1].replace(/\./g, '');
            const rpContractRe = /\b(?:CONTRATO\s*:|AL\s+CTO\.?)\s*(\d{2,6})\b/gi;
            while ((m = rpContractRe.exec(text)) !== null) {
                register(`${m[1]}-${year}`, 'CONTRACT_BUDGET_VIGENCIA_PATTERN', page.pageNumber, `${m[0]} (Vigencia ${year})`);
            }
        }
    }

    return Array.from(found.values());
}

/**
 * Extrae el periodo de ejecución (desde / hasta) y la naturaleza (PARCIAL / FINAL)
 * desde las páginas pertinentes del documento.
 */
function extractPeriodAndNature(safePages) {
    const evidences = [];
    const contradictions = [];

    let periodoDesde = null;
    let periodoHasta = null;
    let hasParcial = false;
    let hasFinal = false;

    const dateToken = '(?:\\d{1,2}\\s*[-/]\\s*\\d{1,2}\\s*[-/]\\s*\\d{4}|\\d{4}\\s*[-/]\\s*\\d{1,2}\\s*[-/]\\s*\\d{1,2}|\\d{1,2}\\s+(?:de\\s+)?[a-záéíóúñ]+\\.?\\s+(?:de\\s+|del\\s+)?\\d{4})';

    const labeledRangeRe = new RegExp(
        `\\b(?:PERIODO\\s+(?:DEL\\s+INFORME|EJECUTADO|DE\\s+EJECUCI[ÓO]N|A\\s+COBRAR|CERTIFICADO)|DESDE\\s+EL)\\b[\\s\\S]{0,80}?(${dateToken})\\s*(?:AL|HASTA|A|-)\\s*(${dateToken})`,
        'i'
    );
    const tablePeriodRe = new RegExp(
        `\\bPERIODO\\s+DEL\\s+INFORME\\b[\\s\\S]{0,160}?(${dateToken})\\s+(${dateToken})`,
        'i'
    );
    const desdeHastaInlineRe = new RegExp(
        `\\bDESDE\\s*:?\\s*(${dateToken})[\\s\\S]{0,30}?\\bHASTA\\s*:?\\s*(${dateToken})`,
        'i'
    );

    for (const page of safePages) {
        const text = page.safeText;
        if (!text) continue;

        if (/\bPARCIAL\s+X\b/i.test(text)) hasParcial = true;
        if (/\bFINAL\s+X\b/i.test(text)) hasFinal = true;

        if (!periodoDesde || !periodoHasta) {
            for (const [regla, re] of [
                ['PERIOD_LABELED_RANGE', labeledRangeRe],
                ['PERIOD_TABLE_HEADER', tablePeriodRe],
                ['PERIOD_DESDE_HASTA', desdeHastaInlineRe]
            ]) {
                const m = text.match(re);
                if (m) {
                    const d1 = parseFlexibleDate(m[1]);
                    const d2 = parseFlexibleDate(m[2]);
                    if (d1 && d2) {
                        periodoDesde = d1;
                        periodoHasta = d2;
                        evidences.push(Object.freeze({
                            regla,
                            pagina: page.pageNumber,
                            fragmento: m[0].replace(/\s+/g, ' ').trim().slice(0, 140)
                        }));
                        break;
                    }
                }
            }
        }
    }

    let esInformeFinal = false;
    if (hasParcial && hasFinal) {
        esInformeFinal = null;
        contradictions.push(Object.freeze({
            type: 'CONFLICTING_REPORT_NATURE',
            values: ['PARCIAL', 'FINAL'],
            description: 'El documento marca simultáneamente PARCIAL y FINAL'
        }));
    } else if (hasFinal) {
        esInformeFinal = true;
    }

    let duracionDias = null;
    let periodoIrregular = false;

    if (periodoDesde && periodoHasta) {
        const msDesde = parseIsoToUtcMs(periodoDesde);
        const msHasta = parseIsoToUtcMs(periodoHasta);
        if (msDesde !== null && msHasta !== null) {
            if (msHasta < msDesde) {
                contradictions.push(Object.freeze({
                    type: 'INVALID_PERIOD_RANGE',
                    values: [periodoDesde, periodoHasta],
                    description: `Periodo inválido: fecha final (${periodoHasta}) anterior a fecha inicial (${periodoDesde})`
                }));
                periodoDesde = null;
                periodoHasta = null;
            } else {
                duracionDias = Math.round((msHasta - msDesde) / MS_PER_DAY) + 1;
                if (duracionDias < REGULAR_PERIOD_MIN_DAYS || duracionDias > REGULAR_PERIOD_MAX_DAYS) {
                    periodoIrregular = true;
                }
            }
        }
    }

    return {
        periodoDesde,
        periodoHasta,
        duracionDias,
        periodoIrregular,
        esInformeFinal,
        evidences,
        contradictions
    };
}

/**
 * Extrae declaraciones EXPLÍCITAS de número de cuenta o pago dentro del contenido seguro,
 * protegiendo contra falsos positivos (cuenta de ahorros, cuenta bancaria, cuenta contable, etc.).
 */
function extractExplicitAccountNumbers(safePages) {
    const matches = new Map(); // num -> { regla, pagina, fragmento }

    const explicitPatterns = [
        {
            regla: 'EXPLICIT_CUENTA_NO',
            regex: /\bCUENTA\s+(?:DE\s+COBRO\s+)?(?:NO\.?|N[°º]\.?|#)\s*0?(\d{1,2})\b(?!\s*-\s*20\d{2})/gi
        },
        {
            regla: 'EXPLICIT_NUMERO_CUENTA',
            regex: /\bN[ÚU]MERO\s+DE\s+CUENTA\s*(?:QUE\s+SE\s+TRAMITA|A\s+COBRAR|DE\s+COBRO)?\s*[:#-]?\s*0?(\d{1,2})\b(?!\d)/gi
        },
        {
            regla: 'EXPLICIT_PAGO_NO',
            regex: /\b(?:PAGO|CUOTA|ACTA\s+PARCIAL)\s+(?:NO\.?|N[°º]\.?|#)\s*0?(\d{1,2})\b(?:\s+DE\s+\d{1,2})?/gi
        },
        {
            regla: 'EXPLICIT_INFORME_NO',
            regex: /\bINFORME\s+(?:DE\s+ACTIVIDADES\s+)?(?:NO\.?|N[°º]\.?|#)\s*0?(\d{1,2})\b(?:\s+DE\s+\d{1,2})?/gi
        }
    ];

    const falseContextRe = /\b(?:CUENTA\s+DE\s+AHORROS|CUENTA\s+CORRIENTE|CUENTA\s+BANCARIA|CUENTA\s+CONTABLE|CUENTA\s+CONTRATANTE)\b/i;

    for (const page of safePages) {
        const text = page.safeText;
        if (!text) continue;

        // Soporta listas y rangos agrupados: "CUENTAS 1 y 2", "CUENTAS 1, 2 y 3", "CUENTAS 1, 2, 3 y 4", "PAGOS 1 al 3"
        const multiCuentaRe = /\b(?:CUENTAS?|PAGOS?|CUOTAS?)\s+(?:DE\s+COBRO\s+)?(?:NO\.?|N[°º]\.?|#)?\s*(0?\d{1,2}(?:\s*(?:,|Y|&|-|AL)\s*0?\d{1,2})+)\b/gi;
        let mm;
        while ((mm = multiCuentaRe.exec(text)) !== null) {
            const win = text.slice(Math.max(0, mm.index - 25), Math.min(text.length, mm.index + mm[0].length + 25));
            if (falseContextRe.test(win)) continue;
            for (const num of CuentaCobroPolicy.parsearCuentasSolicitadas(mm[1])) {
                if (num >= 1 && num <= MAX_REASONABLE_ACCOUNT_NUMBER && !matches.has(num)) {
                    matches.set(num, { numeroCuenta: num, regla: 'EXPLICIT_CUENTA_CONSOLIDADA', pagina: page.pageNumber, fragmento: mm[0] });
                }
            }
        }

        for (const { regla, regex } of explicitPatterns) {
            regex.lastIndex = 0;
            let m;
            while ((m = regex.exec(text)) !== null) {
                const startCtx = Math.max(0, m.index - 25);
                const endCtx = Math.min(text.length, m.index + m[0].length + 25);
                const windowCtx = text.slice(startCtx, endCtx);
                if (falseContextRe.test(windowCtx)) continue;

                const num = parseInt(m[1], 10);
                if (num >= 1 && num <= MAX_REASONABLE_ACCOUNT_NUMBER && !matches.has(num)) {
                    matches.set(num, Object.freeze({
                        numeroCuenta: num,
                        regla,
                        pagina: page.pageNumber,
                        fragmento: m[0].replace(/\s+/g, ' ').trim().slice(0, 120)
                    }));
                }
            }
        }
    }

    return Array.from(matches.values()).sort((a, b) => a.numeroCuenta - b.numeroCuenta);
}

/**
 * Infiere el número de cuenta a partir del periodo del documento y la fecha de inicio
 * del contrato, contemplando suspensiones, prórrogas, adiciones y periodos irregulares.
 */
function inferAccountFromPeriod({
    periodoDesde,
    periodoHasta,
    duracionDias,
    periodoIrregular,
    contextoContrato = {}
}) {
    const warnings = [];
    const contradictions = [];

    if (!periodoDesde || !periodoHasta) {
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    if (periodoIrregular) {
        warnings.push(`IRREGULAR_PERIOD_REQUIRES_REVIEW:days=${duracionDias}`);
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    const fechaInicioIso = parseFlexibleDate(contextoContrato.fechaInicioContrato || '');
    if (!fechaInicioIso) {
        warnings.push('MISSING_CONTRACT_START_DATE_FOR_INFERENCE');
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    if (contextoContrato.tieneSuspensionesSinFechas === true) {
        warnings.push('UNMODELED_SUSPENSION_PREVENTS_INFERENCE');
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    const msStart = parseIsoToUtcMs(fechaInicioIso);
    const msDesde = parseIsoToUtcMs(periodoDesde);
    const msHasta = parseIsoToUtcMs(periodoHasta);

    if (msDesde < msStart - MS_PER_DAY) {
        contradictions.push(Object.freeze({
            type: 'PERIOD_BEFORE_CONTRACT_START',
            values: [periodoDesde, fechaInicioIso],
            description: `Periodo del documento (${periodoDesde}) inicia antes de la fecha de inicio contractual (${fechaInicioIso})`
        }));
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    // Evaluar suspensiones estructuradas si existen
    const suspensiones = Array.isArray(contextoContrato.suspensiones) ? contextoContrato.suspensiones : [];
    let suspendedDaysBefore = 0;

    for (const susp of suspensiones) {
        const sDesdeIso = parseFlexibleDate(susp && susp.desde ? susp.desde : '');
        const sHastaIso = parseFlexibleDate(susp && susp.hasta ? susp.hasta : '');
        if (!sDesdeIso || !sHastaIso) {
            warnings.push('MALFORMED_SUSPENSION_INTERVAL_PREVENTS_INFERENCE');
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }
        const msSDesde = parseIsoToUtcMs(sDesdeIso);
        const msSHasta = parseIsoToUtcMs(sHastaIso);
        if (msSHasta < msSDesde) {
            warnings.push('INVALID_SUSPENSION_INTERVAL_PREVENTS_INFERENCE');
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }

        // Traslape entre el periodo del documento y una suspensión
        if (msDesde <= msSHasta && msHasta >= msSDesde) {
            contradictions.push(Object.freeze({
                type: 'PERIOD_OVERLAPS_SUSPENSION',
                values: [`${periodoDesde}..${periodoHasta}`, `${sDesdeIso}..${sHastaIso}`],
                description: `El periodo reportado (${periodoDesde} a ${periodoHasta}) se traslapa con una suspensión (${sDesdeIso} a ${sHastaIso})`
            }));
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }

        if (msSHasta < msDesde) {
            suspendedDaysBefore += Math.round((msSHasta - msSDesde) / MS_PER_DAY) + 1;
        }
    }

    let inferredIndex = null;
    if (suspendedDaysBefore === 0) {
        const startDt = new Date(msStart);
        const desdeDt = new Date(msDesde);
        const monthsDiff = (desdeDt.getUTCFullYear() - startDt.getUTCFullYear()) * 12
            + (desdeDt.getUTCMonth() - startDt.getUTCMonth());

        // Verificar alineación del día respecto al ancla contractual (tolerando fin de mes feb/30/31)
        const expectedAnchorDt = new Date(Date.UTC(
            startDt.getUTCFullYear(),
            startDt.getUTCMonth() + monthsDiff,
            startDt.getUTCDate()
        ));
        const dayDelta = Math.abs(Math.round((msDesde - expectedAnchorDt.getTime()) / MS_PER_DAY));
        if (dayDelta > 4) {
            warnings.push(`PERIOD_ALIGNMENT_AMBIGUOUS:deltaDays=${dayDelta}`);
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }
        inferredIndex = monthsDiff + 1;
    } else {
        const effectiveElapsedDays = Math.round((msDesde - msStart) / MS_PER_DAY) - suspendedDaysBefore;
        if (effectiveElapsedDays < -2) {
            warnings.push('PERIOD_ALIGNMENT_AFTER_SUSPENSION_AMBIGUOUS');
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }
        const approxMonths = Math.round(effectiveElapsedDays / 30.4375);
        const expectedDays = approxMonths * 30.4375;
        if (Math.abs(effectiveElapsedDays - expectedDays) > 5) {
            warnings.push(`PERIOD_ALIGNMENT_AFTER_SUSPENSION_AMBIGUOUS:effectiveDays=${effectiveElapsedDays}`);
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }
        inferredIndex = approxMonths + 1;
        warnings.push(`SUSPENSION_ADJUSTMENT_APPLIED:suspendedDays=${suspendedDaysBefore}`);
    }

    if (inferredIndex < 1 || inferredIndex > MAX_REASONABLE_ACCOUNT_NUMBER) {
        warnings.push(`INFERRED_ACCOUNT_OUT_OF_RANGE:${inferredIndex}`);
        return { numeroCuenta: null, warnings, contradictions, evidencia: null };
    }

    // Evaluar prórrogas / adiciones contractuales
    const plazoOriginal = typeof contextoContrato.plazoMesesOriginal === 'number'
        ? contextoContrato.plazoMesesOriginal
        : null;
    const plazoTotal = typeof contextoContrato.plazoMesesTotal === 'number'
        ? contextoContrato.plazoMesesTotal
        : null;
    const hasModifications = Boolean(contextoContrato.tieneProrrogas || contextoContrato.tieneAdiciones);

    if (plazoOriginal !== null && inferredIndex > plazoOriginal) {
        if (plazoTotal !== null && inferredIndex <= plazoTotal) {
            warnings.push(`ACCOUNT_IN_EXTENDED_TERM:cuenta=${inferredIndex}:plazoOriginal=${plazoOriginal}:plazoTotal=${plazoTotal}`);
        } else if (hasModifications) {
            warnings.push(`EXTENSION_WITHOUT_STRUCTURED_CALENDAR:cuenta=${inferredIndex}:plazoOriginal=${plazoOriginal}`);
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        } else {
            warnings.push(`PERIOD_EXCEEDS_ORIGINAL_TERM:cuenta=${inferredIndex}:plazoOriginal=${plazoOriginal}`);
            return { numeroCuenta: null, warnings, contradictions, evidencia: null };
        }
    } else if (hasModifications) {
        warnings.push('CONTRACT_HAS_MODIFICATION_VERIFY_SCHEDULE');
    }

    return {
        numeroCuenta: inferredIndex,
        warnings,
        contradictions,
        evidencia: Object.freeze({
            regla: suspendedDaysBefore > 0 ? 'INFERRED_PERIOD_WITH_SUSPENSION_ADJUSTMENT' : 'INFERRED_PERIOD_FROM_ACTA_INICIO',
            pagina: null,
            fragmento: `${periodoDesde}..${periodoHasta} vs inicio ${fechaInicioIso} -> Cuenta ${inferredIndex}`
        })
    };
}

/**
 * Extrae la fecha de inicio contractual y el plazo original en meses desde el contenido
 * de un ACTA_INICIO (de forma totalmente genérica).
 */
function extractContractTimelineFromActaInicio(input = {}) {
    const { fullSafeText } = normalizePagesSafe(input);
    if (!fullSafeText) {
        return Object.freeze({ fechaInicioContrato: null, plazoMesesOriginal: null });
    }

    const dateToken = '(\\d{1,2}\\s*[-/]\\s*\\d{1,2}\\s*[-/]\\s*\\d{4}|\\d{4}\\s*[-/]\\s*\\d{1,2}\\s*[-/]\\s*\\d{1,2}|\\d{1,2}\\s+(?:de\\s+)?[a-záéíóúñ]+\\.?\\s+(?:de\\s+|del\\s+)?\\d{4})';

    const startPatterns = [
        new RegExp(`\\bFECHA\\s+DE\\s+INICIO\\b[\\s\\S]{0,60}?${dateToken}`, 'i'),
        new RegExp(`\\b(?:A\\s+PARTIR\\s+DEL|INICIA\\s+EL|DAN\\s+INICIO\\s+EL)\\b[\\s\\S]{0,40}?${dateToken}`, 'i')
    ];

    let fechaInicioContrato = null;
    for (const re of startPatterns) {
        const m = fullSafeText.match(re);
        if (m) {
            const parsed = parseFlexibleDate(m[1]);
            if (parsed) {
                fechaInicioContrato = parsed;
                break;
            }
        }
    }

    // Formato jurídico estándar colombiano de actas: "a los veintitrés (23) días del mes de enero de 2026"
    if (!fechaInicioContrato) {
        const actaProseDateRe = /\ba\s+los\s+[^()\n]{0,40}\((\d{1,2})\)\s*d[íi]as\s+del\s+mes\s+de\s+([a-záéíóúñ]+)\s+(?:de|del)\s+(\d{4})\b/i;
        const proseMatch = fullSafeText.match(actaProseDateRe);
        if (proseMatch) {
            const parsed = parseFlexibleDate(`${proseMatch[1]} de ${proseMatch[2]} de ${proseMatch[3]}`);
            if (parsed) {
                fechaInicioContrato = parsed;
            }
        }
    }

    let plazoMesesOriginal = null;
    const plazoMatch = fullSafeText.match(/\bPLAZO\s+(?:DEL\s+CONTRATO|DE\s+EJECUCI[ÓO]N)\b[\s\S]{0,120}?(?:\((\d{1,2})\)|\b(\d{1,2})\b)\s*mes(?:es)?\b/i);
    if (plazoMatch) {
        const months = parseInt(plazoMatch[1] || plazoMatch[2], 10);
        if (months >= 1 && months <= 60) {
            plazoMesesOriginal = months;
        }
    }

    return Object.freeze({
        fechaInicioContrato,
        plazoMesesOriginal
    });
}

class CuentaPeriodoResolver {
    /**
     * Resuelve pertinencia contractual, periodo y número de cuenta para un documento clasificado.
     *
     * Reglas de seguridad e integridad:
     * - Jamás usa el nombre del archivo.
     * - Jamás usa líneas con prompt injection como evidencia.
     * - Jamás infiere la cuenta de un COMPROBANTE_EGRESO a partir de su fecha de pago.
     * - Diferencia estrictamente EXPLICIT | INFERRED | INDETERMINATE.
     */
    resolveDocument({
        tipoDocumental,
        pages,
        rawText,
        segmentosDetectados = [],
        codigoContratoEsperado = null,
        numeroCuentaSolicitada = null,
        contextoContrato = {}
    } = {}) {
        const { safePages, fullSafeText, securityFlags, excludedLinesTotal } = normalizePagesSafe({ pages, rawText });
        const warnings = [];
        const contradictions = [];
        const evidencias = [];
        const securityFlagsSet = new Set(securityFlags);

        if (excludedLinesTotal > 0) {
            warnings.push(`RESOLVER_EXCLUDED_MALICIOUS_LINES:count=${excludedLinesTotal}`);
        }

        // Si el documento es compuesto, priorizar las páginas de los segmentos del tipo primario
        // para extracción de periodo y cuenta explícita (evitando contaminar con RP/CDP/Clausulado anexos).
        let targetAccountPages = safePages;
        if (Array.isArray(segmentosDetectados) && segmentosDetectados.length > 0 && tipoDocumental) {
            const primaryPageNums = new Set();
            for (const seg of segmentosDetectados) {
                if (seg.tipoDocumental === tipoDocumental && Array.isArray(seg.paginasDetectadas)) {
                    for (const pNum of seg.paginasDetectadas) primaryPageNums.add(pNum);
                }
            }
            if (primaryPageNums.size > 0) {
                const filtered = safePages.filter(p => primaryPageNums.has(p.pageNumber));
                if (filtered.length > 0) targetAccountPages = filtered;
            }
        }

        // 1. Pertinencia contractual (sobre todas las páginas seguras)
        const extractedContracts = extractContractCodesFromPages(safePages);
        const expectedNorm = normalizeContractCode(codigoContratoEsperado);
        let codigoContratoDetectado = null;
        let coincideContrato = null;
        let relacionContrato = 'INDETERMINATE';

        if (extractedContracts.length === 1) {
            codigoContratoDetectado = extractedContracts[0].codigo;
            evidencias.push(Object.freeze({
                regla: extractedContracts[0].regla,
                pagina: extractedContracts[0].pagina,
                fragmento: extractedContracts[0].fragmento
            }));
            if (expectedNorm) {
                coincideContrato = codigoContratoDetectado === expectedNorm;
                relacionContrato = coincideContrato ? 'MATCH' : RELACION_DOCUMENTAL.CONTRATO_DISTINTO;
                if (!coincideContrato) {
                    securityFlagsSet.add('CONTRACT_MISMATCH');
                    warnings.push(`CONTRACT_MISMATCH:expected=${expectedNorm}:detected=${codigoContratoDetectado}`);
                }
            }
        } else if (extractedContracts.length > 1) {
            const expectedMatch = expectedNorm ? extractedContracts.find(c => c.codigo === expectedNorm) : null;
            const isNarrativeReport = tipoDocumental === CODIGOS.INFORME_CONTRATISTA || tipoDocumental === CODIGOS.INFORME_SUPERVISOR;
            if (expectedMatch && isNarrativeReport && safePages.length >= 3) {
                codigoContratoDetectado = expectedMatch.codigo;
                coincideContrato = true;
                relacionContrato = 'MATCH';
                evidencias.push(Object.freeze({
                    regla: expectedMatch.regla,
                    pagina: expectedMatch.pagina,
                    fragmento: expectedMatch.fragmento
                }));
                warnings.push(`MULTIPLE_CONTRACT_NUMBERS_IN_REPORT:expected=${expectedNorm}:all=${extractedContracts.map(c => c.codigo).join(',')}`);
            } else {
                const codes = extractedContracts.map(c => c.codigo);
                contradictions.push(Object.freeze({
                    type: 'MULTIPLE_CONTRACT_NUMBERS',
                    values: codes,
                    description: `Múltiples números de contrato detectados en el documento: ${codes.join(', ')}`
                }));
                securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
                relacionContrato = RELACION_DOCUMENTAL.CONTRADICCION;
                coincideContrato = false;
            }
        }

        // 2. Periodo y naturaleza del informe
        const periodInfo = extractPeriodAndNature(targetAccountPages);
        evidencias.push(...periodInfo.evidences);
        for (const c of periodInfo.contradictions) {
            contradictions.push(c);
            securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
        }

        // 3. Resolución de cuenta (solo si el tipo documental requiere pertinencia de cuenta)
        const aplicaCuenta = TipoDocumentalCatalog.requierePertinenciaCuenta(tipoDocumental);
        let numeroCuentaDetectada = null;
        let cuentasDetectadas = [];
        let esDocumentoAgrupado = false;
        let origenPertinenciaCuenta = aplicaCuenta ? PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE : null;

        if (aplicaCuenta) {
            const explicitAccounts = extractExplicitAccountNumbers(targetAccountPages);
            const hasConsolidatedTag = explicitAccounts.length > 1 && explicitAccounts.some(a => a.regla === 'EXPLICIT_CUENTA_CONSOLIDADA');
            const solNum = numeroCuentaSolicitada !== null && numeroCuentaSolicitada !== undefined ? Number(numeroCuentaSolicitada) : null;

            if (tipoDocumental === CODIGOS.COMPROBANTE_EGRESO) {
                // RESTRICCIÓN OBLIGATORIA: Jamás inferir cuenta de un CE por su fecha de pago.
                if (explicitAccounts.length === 1) {
                    numeroCuentaDetectada = explicitAccounts[0].numeroCuenta;
                    cuentasDetectadas = [numeroCuentaDetectada];
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.EXPLICIT;
                    evidencias.push(Object.freeze({
                        regla: explicitAccounts[0].regla,
                        pagina: explicitAccounts[0].pagina,
                        fragmento: explicitAccounts[0].fragmento
                    }));
                } else if (explicitAccounts.length > 1 && hasConsolidatedTag) {
                    cuentasDetectadas = explicitAccounts.map(a => a.numeroCuenta);
                    esDocumentoAgrupado = true;
                    const consolidadaMatch = solNum !== null
                        ? explicitAccounts.find(a => a.numeroCuenta === solNum)
                        : explicitAccounts[0];
                    const chosen = consolidadaMatch || explicitAccounts[0];
                    numeroCuentaDetectada = chosen.numeroCuenta;
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.EXPLICIT;
                    evidencias.push(Object.freeze({
                        regla: chosen.regla,
                        pagina: chosen.pagina,
                        fragmento: chosen.fragmento
                    }));
                } else if (explicitAccounts.length > 1) {
                    contradictions.push(Object.freeze({
                        type: 'MULTIPLE_ACCOUNT_NUMBERS',
                        values: explicitAccounts.map(a => a.numeroCuenta),
                        description: `Múltiples números de cuenta explícitos en Comprobante de Egreso: ${explicitAccounts.map(a => a.numeroCuenta).join(', ')}`
                    }));
                    securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE;
                } else {
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE;
                    warnings.push('CE_PAYMENT_DATE_NOT_SUFFICIENT_FOR_ACCOUNT_INFERENCE');
                }
            } else {
                // INFORME_SUPERVISOR / INFORME_CONTRATISTA
                const inferredResult = inferAccountFromPeriod({
                    periodoDesde: periodInfo.periodoDesde,
                    periodoHasta: periodInfo.periodoHasta,
                    duracionDias: periodInfo.duracionDias,
                    periodoIrregular: periodInfo.periodoIrregular,
                    contextoContrato
                });
                warnings.push(...inferredResult.warnings);
                for (const c of inferredResult.contradictions) {
                    contradictions.push(c);
                    securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
                }

                if (explicitAccounts.length > 1) {
                    const consolidadaMatch = hasConsolidatedTag
                        ? ((solNum !== null ? explicitAccounts.find(a => a.numeroCuenta === solNum) : null) || explicitAccounts[0])
                        : null;
                    if (consolidadaMatch) {
                        cuentasDetectadas = explicitAccounts.map(a => a.numeroCuenta);
                        esDocumentoAgrupado = true;
                        numeroCuentaDetectada = consolidadaMatch.numeroCuenta;
                        origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.EXPLICIT;
                        evidencias.push(Object.freeze({
                            regla: consolidadaMatch.regla,
                            pagina: consolidadaMatch.pagina,
                            fragmento: consolidadaMatch.fragmento
                        }));
                    } else {
                        contradictions.push(Object.freeze({
                            type: 'MULTIPLE_ACCOUNT_NUMBERS',
                            values: explicitAccounts.map(a => a.numeroCuenta),
                            description: `Múltiples números de cuenta explícitos declarados: ${explicitAccounts.map(a => a.numeroCuenta).join(', ')}`
                        }));
                        securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
                        numeroCuentaDetectada = null;
                        origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE;
                    }
                } else if (explicitAccounts.length === 1) {
                    const explicitNum = explicitAccounts[0].numeroCuenta;
                    if (inferredResult.numeroCuenta !== null && inferredResult.numeroCuenta !== explicitNum) {
                        contradictions.push(Object.freeze({
                            type: 'EXPLICIT_ACCOUNT_CONTRADICTS_PERIOD',
                            values: [explicitNum, inferredResult.numeroCuenta],
                            description: `Cuenta explícita (${explicitNum}) contradice la inferida por periodo (${inferredResult.numeroCuenta})`
                        }));
                        securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
                        numeroCuentaDetectada = null;
                        origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE;
                    } else {
                        numeroCuentaDetectada = explicitNum;
                        cuentasDetectadas = [explicitNum];
                        origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.EXPLICIT;
                        evidencias.push(Object.freeze({
                            regla: explicitAccounts[0].regla,
                            pagina: explicitAccounts[0].pagina,
                            fragmento: explicitAccounts[0].fragmento
                        }));
                    }
                } else if (inferredResult.numeroCuenta !== null && inferredResult.contradictions.length === 0) {
                    numeroCuentaDetectada = inferredResult.numeroCuenta;
                    cuentasDetectadas = [numeroCuentaDetectada];
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INFERRED;
                    if (inferredResult.evidencia) {
                        evidencias.push(inferredResult.evidencia);
                    }
                } else {
                    numeroCuentaDetectada = null;
                    origenPertinenciaCuenta = PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE;
                }
            }
        }

        // 4. Coincidencia contra cuenta solicitada
        let coincideCuentaSolicitada = null;
        if (typeof numeroCuentaSolicitada === 'number' && numeroCuentaSolicitada >= 1 && aplicaCuenta) {
            if (cuentasDetectadas.length > 0) {
                coincideCuentaSolicitada = cuentasDetectadas.includes(numeroCuentaSolicitada);
            } else if (numeroCuentaDetectada !== null) {
                coincideCuentaSolicitada = numeroCuentaDetectada === numeroCuentaSolicitada;
            } else {
                coincideCuentaSolicitada = null;
            }
        }

        return Object.freeze({
            aplicaCuenta,
            codigoContratoDetectado,
            coincideContrato,
            relacionContrato,
            numeroCuentaDetectada,
            cuentasDetectadas: Object.freeze(cuentasDetectadas),
            esDocumentoAgrupado,
            origenPertinenciaCuenta,
            periodoDesde: periodInfo.periodoDesde,
            periodoHasta: periodInfo.periodoHasta,
            duracionDias: periodInfo.duracionDias,
            periodoIrregular: periodInfo.periodoIrregular,
            esInformeFinal: periodInfo.esInformeFinal,
            coincideCuentaSolicitada,
            evidencias: Object.freeze(evidencias),
            contradictions: Object.freeze(contradictions),
            securityFlags: Object.freeze(Array.from(securityFlagsSet)),
            warnings: Object.freeze(warnings),
            tieneTextoSeguro: fullSafeText.length > 0
        });
    }

    /**
     * Evalúa una colección de documentos ya clasificados de forma 100% determinista
     * e independiente del orden de entrada:
     * - Deduplica físicamente por SHA-256 (DUPLICADO_FISICO).
     * - Detecta variantes con distinto SHA-256 para el mismo slot/cuenta (VERSION_VARIANTE / REQUIRES_REVIEW)
     *   sin seleccionar jamás automáticamente la última versión como vigente.
     * - Detecta CONTRATO_DISTINTO y CONTRADICCION.
     * - Verifica pertinencia obligatoria para numeroCuentaSolicitada antes de permitir completitud.
     */
    evaluarColeccion(documentos = [], opciones = {}) {
        const codigoContratoEsperado = normalizeContractCode(opciones.codigoContratoEsperado || null);
        const numeroCuentaSolicitada = typeof opciones.numeroCuentaSolicitada === 'number'
            ? opciones.numeroCuentaSolicitada
            : null;

        // 1. Ordenamiento canónico determinista (independiente del orden de entrada)
        const canonicalSorted = [...documentos].sort((a, b) => {
            const hashA = String(a.hashFisico || '');
            const hashB = String(b.hashFisico || '');
            if (hashA !== hashB) return hashA.localeCompare(hashB);
            const tipoA = String(a.tipoDocumental || '');
            const tipoB = String(b.tipoDocumental || '');
            return tipoA.localeCompare(tipoB);
        });

        // 2. Deduplicación física por hashFisico (SHA-256)
        const uniqueByHash = new Map();
        const duplicadosFisicos = [];
        const relaciones = [];

        for (const doc of canonicalSorted) {
            const hash = doc.hashFisico;
            if (hash && uniqueByHash.has(hash)) {
                duplicadosFisicos.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.DUPLICADO_FISICO,
                    hashFisico: hash,
                    tipoDocumental: doc.tipoDocumental
                }));
                relaciones.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.DUPLICADO_FISICO,
                    hashes: Object.freeze([hash]),
                    tipoDocumental: doc.tipoDocumental,
                    detalle: 'Duplicado físico idéntico (SHA-256) — NO-OP idempotente'
                }));
                continue;
            }
            if (hash) {
                uniqueByHash.set(hash, doc);
            } else {
                uniqueByHash.set(`__NO_HASH_${uniqueByHash.size}`, doc);
            }
        }

        const documentosUnicos = Array.from(uniqueByHash.values());

        // 3. Separar documentos fuera de contrato o con contradicciones
        const contratosDistintos = [];
        const contradiccionesColeccion = [];
        const gruposPorSlot = new Map(); // slotKey -> docs[]

        for (const doc of documentosUnicos) {
            const pert = doc.pertinencia || {};

            if (pert.relacionContrato === RELACION_DOCUMENTAL.CONTRATO_DISTINTO || pert.coincideContrato === false) {
                if (pert.relacionContrato === RELACION_DOCUMENTAL.CONTRADICCION) {
                    contradiccionesColeccion.push(Object.freeze({
                        relacion: RELACION_DOCUMENTAL.CONTRADICCION,
                        hashFisico: doc.hashFisico || null,
                        tipoDocumental: doc.tipoDocumental,
                        detalle: 'Múltiples contratos contradictorios dentro del documento'
                    }));
                    relaciones.push(Object.freeze({
                        relacion: RELACION_DOCUMENTAL.CONTRADICCION,
                        hashes: Object.freeze([doc.hashFisico || null]),
                        tipoDocumental: doc.tipoDocumental,
                        detalle: 'Contradicción contractual interna'
                    }));
                } else {
                    contratosDistintos.push(Object.freeze({
                        relacion: RELACION_DOCUMENTAL.CONTRATO_DISTINTO,
                        hashFisico: doc.hashFisico || null,
                        tipoDocumental: doc.tipoDocumental,
                        codigoContratoDetectado: pert.codigoContratoDetectado || null,
                        codigoContratoEsperado
                    }));
                    relaciones.push(Object.freeze({
                        relacion: RELACION_DOCUMENTAL.CONTRATO_DISTINTO,
                        hashes: Object.freeze([doc.hashFisico || null]),
                        tipoDocumental: doc.tipoDocumental,
                        detalle: `Documento pertenece a contrato ${pert.codigoContratoDetectado || 'DESCONOCIDO'}, distinto a ${codigoContratoEsperado || 'ESPERADO'}`
                    }));
                }
                continue;
            }

            if ((Array.isArray(doc.contradictions) && doc.contradictions.length > 0)
                || (Array.isArray(pert.contradictions) && pert.contradictions.length > 0)) {
                contradiccionesColeccion.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.CONTRADICCION,
                    hashFisico: doc.hashFisico || null,
                    tipoDocumental: doc.tipoDocumental,
                    detalle: 'Contradicciones documentales detectadas en el contenido'
                }));
                relaciones.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.CONTRADICCION,
                    hashes: Object.freeze([doc.hashFisico || null]),
                    tipoDocumental: doc.tipoDocumental,
                    detalle: 'Contradicción interna en metadatos o contenido'
                }));
            }

            if (!TipoDocumentalCatalog.puedeCompletarSlot(doc.tipoDocumental)) {
                continue;
            }

            const requiereCuenta = TipoDocumentalCatalog.requierePertinenciaCuenta(doc.tipoDocumental);
            const cuentaKey = requiereCuenta
                ? (pert.numeroCuentaDetectada !== null && pert.numeroCuentaDetectada !== undefined
                    ? `CUENTA_${pert.numeroCuentaDetectada}`
                    : 'CUENTA_INDETERMINATE')
                : 'GLOBAL';
            const slotKey = `${doc.tipoDocumental}::${cuentaKey}`;

            if (!gruposPorSlot.has(slotKey)) {
                gruposPorSlot.set(slotKey, []);
            }
            gruposPorSlot.get(slotKey).push(doc);
        }

        // 4. Detectar conflictos de versiones (distinto SHA-256 para mismo slot/cuenta)
        // Directiva obligatoria: JAMÁS seleccionar automáticamente la última versión como vigente.
        const conflictosVersion = [];
        const sortedSlotKeys = Array.from(gruposPorSlot.keys()).sort();

        for (const slotKey of sortedSlotKeys) {
            const docsEnSlot = gruposPorSlot.get(slotKey);
            if (docsEnSlot.length > 1) {
                const hashes = docsEnSlot.map(d => d.hashFisico || null).sort();
                const [tipoDocumental, cuentaSegment] = slotKey.split('::');
                conflictosVersion.push(Object.freeze({
                    slotKey,
                    tipoDocumental,
                    cuentaSegment,
                    relacion: RELACION_DOCUMENTAL.VERSION_VARIANTE,
                    politica: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
                    flag: 'VERSION_CONFLICT_REQUIRES_REVIEW',
                    cantidadVariantes: docsEnSlot.length,
                    hashes: Object.freeze(hashes),
                    seleccionAutomaticaPermitida: false
                }));
                relaciones.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.VERSION_VARIANTE,
                    hashes: Object.freeze(hashes),
                    tipoDocumental,
                    detalle: `${docsEnSlot.length} variantes físicas (distinto SHA-256) para ${slotKey} — requiere revisión humana`
                }));
            }
        }

        // 5. Evaluar pertinencia de cuenta solicitada (si fue suministrada)
        let evaluacionCuentaSolicitada = null;
        if (numeroCuentaSolicitada !== null) {
            const estadoPorObligatorio = {};
            const bloqueos = [];

            for (const tipo of OBLIGATORIOS_CUENTA_DEFAULT) {
                const requiereCuenta = TipoDocumentalCatalog.requierePertinenciaCuenta(tipo);
                const slotKey = requiereCuenta ? `${tipo}::CUENTA_${numeroCuentaSolicitada}` : `${tipo}::GLOBAL`;
                const docsPertinentes = gruposPorSlot.get(slotKey) || [];
                const docsIndeterminados = requiereCuenta ? (gruposPorSlot.get(`${tipo}::CUENTA_INDETERMINATE`) || []) : [];

                if (docsPertinentes.length === 1) {
                    const candidate = docsPertinentes[0];
                    const hasDocContradiction = (candidate.contradictions && candidate.contradictions.length > 0)
                        || (candidate.pertinencia && candidate.pertinencia.contradictions && candidate.pertinencia.contradictions.length > 0);
                    if (hasDocContradiction) {
                        estadoPorObligatorio[tipo] = 'CONTRADICTION_BLOCKED';
                        bloqueos.push(`CONTRADICTION_IN_MANDATORY_SLOT:${tipo}`);
                    } else {
                        estadoPorObligatorio[tipo] = 'PERTINENT_OK';
                    }
                } else if (docsPertinentes.length > 1) {
                    estadoPorObligatorio[tipo] = 'VERSION_CONFLICT_REQUIRES_REVIEW';
                    bloqueos.push(`VERSION_CONFLICT_REQUIRES_REVIEW:${slotKey}`);
                } else if (docsIndeterminados.length > 0) {
                    estadoPorObligatorio[tipo] = 'INDETERMINATE_PERTINENCE';
                    bloqueos.push(`INDETERMINATE_PERTINENCE:${tipo}`);
                } else {
                    estadoPorObligatorio[tipo] = 'MISSING';
                    bloqueos.push(`MISSING_MANDATORY_DOCUMENT:${tipo}`);
                }
            }

            const puedeDeclararseCompleto = bloqueos.length === 0 && contradiccionesColeccion.length === 0;
            evaluacionCuentaSolicitada = Object.freeze({
                numeroCuentaSolicitada,
                puedeDeclararseCompleto,
                estadoPorObligatorio: Object.freeze(estadoPorObligatorio),
                bloqueos: Object.freeze(bloqueos)
            });
        }

        return Object.freeze({
            totalDocumentosRecibidos: documentos.length,
            totalDocumentosUnicos: documentosUnicos.length,
            duplicadosFisicos: Object.freeze(duplicadosFisicos),
            conflictosVersion: Object.freeze(conflictosVersion),
            contratosDistintos: Object.freeze(contratosDistintos),
            contradicciones: Object.freeze(contradiccionesColeccion),
            relaciones: Object.freeze(relaciones),
            evaluacionCuentaSolicitada
        });
    }
}

module.exports = {
    CuentaPeriodoResolver,
    extractContractTimelineFromActaInicio,
    parseFlexibleDate,
    normalizeContractCode
};
