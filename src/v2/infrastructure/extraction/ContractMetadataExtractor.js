const { DocumentTextSanitizer, SECURITY_FLAGS } = require('../security/DocumentTextSanitizer');
const TipoDocumentalCatalog = require('../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');

const { CODIGOS } = TipoDocumentalCatalog;

const EXTRACTION_METHOD = Object.freeze({
    WHITEBOX_DETERMINISTIC: 'WHITEBOX_DETERMINISTIC',
    LLM_FALLBACK: 'LLM_FALLBACK',
    NONE: 'NONE'
});

const FIELD_VALIDATION_STATUS = Object.freeze({
    VERIFIED: 'VERIFIED',
    NEEDS_REVIEW: 'NEEDS_REVIEW',
    CONTRADICTION: 'CONTRADICTION',
    MISSING: 'MISSING'
});

const CONTRACT_METADATA_FIELDS = Object.freeze([
    'codigoContrato',
    'codigoProceso',
    'tipoPersona',
    'contratista',
    'identificacion',
    'lugarExpedicion',
    'representanteLegal',
    'objeto'
]);

const DEFAULT_MIN_ALPHANUMERIC_CHARS = 15;

// Etiquetas estructurales frecuentes que delimitan el fin de un campo en tablas contractuales
const NEXT_LABEL_STOP_RE = /\b(?:N[°º]\.?\s*DE\s+PROCESO|NO\.?\s*PROCESO|CONTRATANTE|CONTRATISTA|DOCUMENTO\s+DE\s+IDENTIDAD|IDENTIFICACI[ÓO]N|REPRESENTANTE\s+LEGAL|OBJETO|C\.?D\.?P\.?|CDP|VALOR(?:\s+TOTAL)?|PLAZO|FECHA\s+DE\s+INICIO|REGISTRO\s+PRESUPUESTAL|SUPERVISOR|INTERVENTOR|CL[ÁA]USULA\s+SEGUNDA|PAR[ÁA]GRAFO|ENTRE\s+LOS\s+SUSCRITOS)\b/i;

// Indicadores estructurales genéricos de persona jurídica (Colombia)
const LEGAL_ENTITY_SUFFIX_RE = /\b(?:S\.?\s*A\.?\s*S\.?|S\.?\s*A\.?|LTDA\.?|LIMITADA|E\.?\s*S\.?\s*P\.?|E\.?\s*S\.?\s*E\.?|E\.?\s*U\.?|S\.?\s*C\.?\s*A\.?|S\.?\s*EN\s+C\.?|CONSORCIO|UNI[ÓO]N\s+TEMPORAL|FUNDACI[ÓO]N|CORPORACI[ÓO]N|ASOCIACI[ÓO]N|COOPERATIVA|COMPA[ÑN][ÍI]A|EMPRESA|SOCIEDAD|INGENIER[ÍI]A\s+Y|CONSTRUCTORA|INVERSIONES|SOLUCIONES|SERVICIOS\s+INTEGRALES)\b/i;

// Patrones de roles distintos al contratista (para no confundir identificaciones)
const NON_CONTRACTOR_ROLE_RE = /\b(?:CONTRATANTE|SECRETARI[OA]\s+DE|GOBERNADOR|ALCALDE|ORDENADOR\s+DEL\s+GASTO|SUPERVISOR[A]?|INTERVENTOR[A]?|REPRESENTANTE\s+LEGAL|REPRESENTAD[OA]\s+LEGALMENTE|ENTIDAD\s+ESTATAL|DEPARTAMENTO\s+DEL)\b/i;

// Encabezados/pies repetidos en páginas institucionales al unir objetos multipágina
const PAGE_CHROME_LINE_RE = /^(?:P[áa]gina\s+\d+\s+de\s+\d+|Calle\s+\d+.*|Carrera\s+\d+.*|Tel(?:[ée]fonos?)?\s*:.*|Fax\s*:.*|Despacho\s+.*|www\..*|[\w.-]+@[\w.-]+\.\w+)$/i;

/**
 * Normaliza ÚNICAMENTE etiquetas conocidas con ruido OCR para facilitar el anclaje
 * estructural sin tocar JAMÁS valores numéricos, fechas, códigos ni montos.
 */
function normalizeLabelOnlyForMatching(text) {
    return text
        .replace(/€0NTRATANTE/g, 'CONTRATANTE')
        .replace(/CONTRAT0/g, 'CONTRATO')
        .replace(/\bD~L\b/g, 'DEL');
}

/**
 * Construye páginas seguras conservando el texto original intacto por línea
 * (excluyendo únicamente líneas con riesgo de prompt injection) para que
 * los valores extraídos conserven su texto verbatim sin mutaciones OCR silenciosas.
 */
function buildVerbatimSafePages(input = {}) {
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
    const securityDetections = [];
    const warnings = [];
    let totalAlphanumericChars = 0;

    for (const p of rawPages) {
        const sanitized = DocumentTextSanitizer.sanitize(p.text);
        for (const f of sanitized.securityFlags) securityFlags.add(f);
        for (const d of sanitized.detections) {
            securityDetections.push(Object.freeze({ ...d, pagina: p.pageNumber }));
        }

        const rawLines = sanitized.originalText.split(/\r?\n/);
        const keptOriginalLines = [];
        let excludedCount = 0;

        for (const line of rawLines) {
            if (!line.trim()) {
                keptOriginalLines.push('');
                continue;
            }
            if (sanitized.hasSecurityRisk) {
                const lineCheck = DocumentTextSanitizer.sanitize(line);
                if (lineCheck.hasSecurityRisk) {
                    excludedCount++;
                    continue;
                }
            }
            // Limpiar solo caracteres invisibles/control sin alterar dígitos, fechas ni códigos
            const cleanLine = line
                .replace(/[\u200B-\u200F\u2060-\u206F\uFEFF\u00AD\u202A-\u202E\u2066-\u2069]/g, '')
                .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');
            keptOriginalLines.push(cleanLine);
        }

        if (excludedCount > 0) {
            warnings.push(`EXTRACTOR_EXCLUDED_MALICIOUS_LINES:page=${p.pageNumber}:count=${excludedCount}`);
        }

        const verbatimSafeText = keptOriginalLines.join('\n').trim();
        const labelSafeText = normalizeLabelOnlyForMatching(verbatimSafeText);
        totalAlphanumericChars += verbatimSafeText.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ]/g, '').length;

        safePages.push({
            pageNumber: p.pageNumber,
            verbatimText: verbatimSafeText,
            labelSafeText
        });
    }

    return {
        safePages,
        totalAlphanumericChars,
        securityFlags: Array.from(securityFlags),
        securityDetections,
        warnings
    };
}

function createFieldResult({
    raw = null,
    normalized = null,
    pagina = null,
    evidencia = null,
    regla = null,
    metodo = EXTRACTION_METHOD.NONE,
    estadoValidacion = FIELD_VALIDATION_STATUS.MISSING,
    advertencias = [],
    contradicciones = []
} = {}) {
    return Object.freeze({
        raw,
        normalized,
        pagina,
        evidencia: evidencia ? String(evidencia).replace(/\s+/g, ' ').trim().slice(0, 240) : null,
        regla,
        metodo,
        estadoValidacion,
        advertencias: Object.freeze([...advertencias]),
        contradicciones: Object.freeze(contradicciones.map(c => Object.freeze(c)))
    });
}

function createMissingField(advertencias = []) {
    return createFieldResult({
        raw: null,
        normalized: null,
        pagina: null,
        evidencia: null,
        regla: null,
        metodo: EXTRACTION_METHOD.NONE,
        estadoValidacion: FIELD_VALIDATION_STATUS.MISSING,
        advertencias,
        contradicciones: []
    });
}

function collapseSpaces(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
}

function hasSuspiciousOcrInNumericToken(token) {
    // Detecta letras o símbolos OCR incrustados dentro de secuencias numéricas críticas
    // (ej. "1.O45.882.310", "45O2-2026", "]5", "900.123.45B-1") sin mutarlos silenciosamente.
    const compact = String(token || '').replace(/[\s.,-]/g, '');
    return /[A-Za-z\]\[\|\$€~]/.test(compact);
}

/**
 * Ordena páginas priorizando los segmentos contractuales más autoritativos en documentos compuestos
 * (CLAUSULADO_CONTRATO > OTROSI_MODIFICACION > ACTA_INICIO > INFORME_* > RP > CDP > resto).
 */
function selectOrderedPagesForExtraction(safePages, segmentosDetectados = []) {
    if (!Array.isArray(segmentosDetectados) || segmentosDetectados.length === 0) {
        return safePages;
    }

    const PRIORITY = {
        [CODIGOS.CLAUSULADO_CONTRATO]: 1,
        [CODIGOS.OTROSI_MODIFICACION]: 2,
        [CODIGOS.ACTA_INICIO]: 3,
        [CODIGOS.INFORME_CONTRATISTA]: 4,
        [CODIGOS.INFORME_SUPERVISOR]: 5,
        [CODIGOS.REGISTRO_PRESUPUESTAL]: 6,
        [CODIGOS.CDP]: 7
    };

    const pagePriority = new Map();
    for (const seg of segmentosDetectados) {
        const prio = PRIORITY[seg.tipoDocumental] || 99;
        const pNums = Array.isArray(seg.paginasDetectadas)
            ? seg.paginasDetectadas
            : [];
        for (const pNum of pNums) {
            const current = pagePriority.get(pNum);
            if (current === undefined || prio < current) {
                pagePriority.set(pNum, prio);
            }
        }
    }

    return [...safePages].sort((a, b) => {
        const pa = pagePriority.get(a.pageNumber) ?? 50;
        const pb = pagePriority.get(b.pageNumber) ?? 50;
        if (pa !== pb) return pa - pb;
        return a.pageNumber - b.pageNumber;
    });
}

function extractCodigoContrato(orderedPages) {
    const candidates = new Map(); // normalized -> candidate

    const addCandidate = (rawVal, normalizedVal, pagina, evidencia, regla, ocrSuspect = false) => {
        if (!normalizedVal) return;
        const key = normalizedVal.toUpperCase();
        if (!candidates.has(key)) {
            candidates.set(key, {
                raw: rawVal,
                normalized: normalizedVal,
                pagina,
                evidencia,
                regla,
                ocrSuspect
            });
        }
    };

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Declaración directa con código completo (NNNN-YYYY o formato alfanumérico SECOP)
        const directRe = /\b(?:NO\.?\s*DE\s+CONTRATO|CONTRATO(?:\s+ELECTR[ÓO]NICO)?(?:\s+DE\s+PRESTACI[ÓO]N\s+DE\s+SERVICIOS(?:\s+PROFESIONALES)?(?:\s+ELECTR[ÓO]NICO)?)?(?:\s+(?:NO\.?|N[°º]\.?|#))?|CTO\.?\s*(?:NO\.?|N[°º]\.?|#)?)\s*:?\s*([0-9A-Za-z\]]{2,8}\s*-\s*20[0-9A-Za-z]{2})\b/gi;
        let m;
        while ((m = directRe.exec(text)) !== null) {
            const rawVal = m[1].trim();
            const compact = rawVal.replace(/\s+/g, '');
            const ocrSuspect = hasSuspiciousOcrInNumericToken(compact);
            addCandidate(rawVal, ocrSuspect ? rawVal : compact, page.pageNumber, m[0], 'CONTRACT_CODE_DIRECT', ocrSuspect);
        }

        // 2. Cabecera de tabla (GC-F05 / GC-F04)
        const tableRe = /\bNO\.?\s*DE\s+CONTRATO\b[\s\S]{0,120}?\b(\d{2,6}\s*-\s*20\d{2})\b/gi;
        while ((m = tableRe.exec(text)) !== null) {
            const rawVal = m[1].trim();
            addCandidate(rawVal, rawVal.replace(/\s+/g, ''), page.pageNumber, m[0], 'CONTRACT_CODE_TABLE_HEADER', false);
        }

        // 3. Formato presupuestal RP: Contrato + Vigencia en campos separados
        const vigMatch = text.match(/\bVIGENCIA(?:\s+FISCAL)?\s*:?\s*(2\.?0\d{2})\b/i);
        if (vigMatch) {
            const year = vigMatch[1].replace(/\./g, '');
            const rpRe = /\b(?:CONTRATO\s*:|AL\s+CTO\.?)\s*(\d{2,6})\b/gi;
            while ((m = rpRe.exec(text)) !== null) {
                const rawCombined = `${m[1]} (Vigencia ${vigMatch[1]})`;
                addCandidate(rawCombined, `${m[1]}-${year}`, page.pageNumber, `${m[0]} | Vigencia: ${vigMatch[1]}`, 'CONTRACT_CODE_BUDGET_VIGENCIA', false);
            }
        }
    }

    const list = Array.from(candidates.values());
    if (list.length === 0) {
        return createMissingField(['CONTRACT_CODE_NOT_FOUND']);
    }
    if (list.length > 1) {
        return createFieldResult({
            raw: list[0].raw,
            normalized: null,
            pagina: list[0].pagina,
            evidencia: list[0].evidencia,
            regla: list[0].regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['MULTIPLE_CONTRACT_CODES_DETECTED'],
            contradicciones: [{
                type: 'MULTIPLE_CONTRACT_CODES',
                values: list.map(c => c.normalized),
                description: `Múltiples códigos de contrato detectados: ${list.map(c => c.normalized).join(', ')}`
            }]
        });
    }

    const winner = list[0];
    if (winner.ocrSuspect) {
        return createFieldResult({
            raw: winner.raw,
            normalized: winner.raw, // Jamás mutar dígitos OCR silenciosamente
            pagina: winner.pagina,
            evidencia: winner.evidencia,
            regla: winner.regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.NEEDS_REVIEW,
            advertencias: ['OCR_ARTIFACT_IN_CRITICAL_VALUE_REQUIRES_VERIFICATION']
        });
    }

    return createFieldResult({
        raw: winner.raw,
        normalized: winner.normalized,
        pagina: winner.pagina,
        evidencia: winner.evidencia,
        regla: winner.regla,
        metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
        estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
    });
}

function extractCodigoProceso(orderedPages) {
    const candidates = new Map();

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Etiqueta directa: "N°. DE PROCESO", "No. PROCESO", "PROCESO DE CONTRATACIÓN"
        const directRe = /\b(?:N[°º]\.?\s*DE\s+PROCESO|NO\.?\s*(?:DE\s+)?PROCESO(?:\s+DE\s+CONTRATACI[ÓO]N)?|PROCESO\s+(?:CONTRACTUAL|DE\s+SELECCI[ÓO]N)\s*(?:NO\.?|N[°º]\.?)?)\s*:?\s*([A-Z]{2,6}(?:-[A-Z0-9]{1,8}){1,5}-\d{2,4})\b/gi;
        let m;
        while ((m = directRe.exec(text)) !== null) {
            const rawVal = m[1].trim();
            const norm = rawVal.toUpperCase().replace(/\s+/g, '');
            if (!candidates.has(norm)) {
                candidates.set(norm, { raw: rawVal, normalized: norm, pagina: page.pageNumber, evidencia: m[0], regla: 'PROCESS_CODE_DIRECT' });
            }
        }

        // 2. Formato tabla GC-F05 / GC-F04 donde el código del proceso aparece tras "N° PROCESO CONTRATACION SECOP"
        const tableRe = /\bN[°º]\.?\s*PROCESO(?:\s+CONTRATACI[ÓO]N)?(?:\s+SECOP)?\b[\s\S]{0,120}?\b([A-Z]{2,6}-[A-Z0-9]{2,8}-[A-Z0-9]{1,8}-\d{1,5}-20\d{2})\b/gi;
        while ((m = tableRe.exec(text)) !== null) {
            const rawVal = m[1].trim();
            const norm = rawVal.toUpperCase().replace(/\s+/g, '');
            if (!candidates.has(norm)) {
                candidates.set(norm, { raw: rawVal, normalized: norm, pagina: page.pageNumber, evidencia: m[0], regla: 'PROCESS_CODE_TABLE' });
            }
        }
    }

    const list = Array.from(candidates.values());
    if (list.length === 0) return createMissingField(['PROCESS_CODE_NOT_FOUND']);
    if (list.length > 1) {
        return createFieldResult({
            raw: list[0].raw,
            normalized: null,
            pagina: list[0].pagina,
            evidencia: list[0].evidencia,
            regla: list[0].regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['MULTIPLE_PROCESS_CODES_DETECTED'],
            contradicciones: [{
                type: 'MULTIPLE_PROCESS_CODES',
                values: list.map(c => c.normalized),
                description: `Múltiples códigos de proceso detectados: ${list.map(c => c.normalized).join(', ')}`
            }]
        });
    }

    const w = list[0];
    return createFieldResult({
        raw: w.raw,
        normalized: w.normalized,
        pagina: w.pagina,
        evidencia: w.evidencia,
        regla: w.regla,
        metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
        estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
    });
}

/**
 * Extrae el bloque estructural de la tabla de partes (CONTRATISTA / DOCUMENTO DE IDENTIDAD / REPRESENTANTE LEGAL)
 * antes del cuerpo narrativo ("Entre los suscritos" / "CLÁUSULA PRIMERA").
 */
function cleanCapturedName(rawName) {
    let cleaned = collapseSpaces(rawName)
        .replace(/^[:\-–—.,;\s]+/, '')
        .replace(/[,;:\s]+$/, '');

    // Cortar si accidentalmente arrastró la siguiente etiqueta de tabla
    const stopIdx = cleaned.search(NEXT_LABEL_STOP_RE);
    if (stopIdx > 0) {
        cleaned = cleaned.slice(0, stopIdx).trim();
    }
    // Cortar etiquetas truncadas de columna adyacente (ej. "No.DE", "No. DE", "C.C.")
    cleaned = cleaned.replace(/\s+No\.?\s*DE(?:\s+(?:IDENTIFICACI[ÓO]N|DOCUMENTO|CONTRATO|PROCESO))?\s*$/i, '').trim();
    // Cortar si arrastró "identificado(a) con..." o "mayor de edad"
    const proseStop = cleaned.search(/\b(?:identificad[oa]|mayor\s+de\s+edad|vecin[oa]|con\s+nit|nit\.?\s*\d|c\.?c\.?\s*(?:no\.?)?\s*\d|representad[oa]\s+legalmente)\b/i);
    if (proseStop > 0) {
        cleaned = cleaned.slice(0, proseStop).trim();
    }
    return cleaned.replace(/[,;:\-\s]+$/, '').trim();
}

function extractContratista(orderedPages) {
    const candidates = new Map();

    const addCandidate = (rawVal, pagina, evidencia, regla) => {
        const cleaned = cleanCapturedName(rawVal);
        if (!cleaned || cleaned.length < 3) return;
        // Evitar capturar encabezados vacíos, cabeceras de cesión o nombres de la entidad contratante
        if (/^(?:DEPARTAMENTO\s+DEL|GOBERNACI[ÓO]N\s+DEL|MUNICIPIO\s+DE|ALCALD[ÍI]A\s+DE|SECRETAR[ÍI]A\s+DE|CEDENTE|CESIONARIO|FIRMA\b|Y\/O\b|NO\s+SE\s+ENCONTRARON)\b/i.test(cleaned)) {
            return;
        }
        const key = cleaned.toUpperCase();
        if (!candidates.has(key)) {
            candidates.set(key, { raw: cleaned, normalized: cleaned, pagina, evidencia, regla });
        }
    };

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Fila de tabla "CONTRATISTA <NOMBRE>"
        // Exige que el valor comience con letra MAYÚSCULA para evitar cláusulas jurídicas envueltas
        // (ej. "EL\nCONTRATISTA renuncia...", "CONTRATISTA afirma...", "CONTRATISTA se compromete...")
        const tableRe = /(?:^|\n)\s*CONTRATISTA\s*:?(?:[ \t]+|\n[ \t]*)([A-ZÁÉÍÓÚÜÑ][^\n]+(?:\n(?!(?:DOCUMENTO\s+DE\s+IDENTIDAD|IDENTIFICACI[ÓO]N|REPRESENTANTE\s+LEGAL|OBJETO|CONTRATANTE|NIT\b|C\.?C\.?\b|VALOR\b|PLAZO\b|CDP\b|SUPERVISOR\b))[^\n]{2,80})?)/g;
        let m;
        while ((m = tableRe.exec(text)) !== null) {
            const candidateRaw = m[1].trim();
            // Evitar falsos positivos de títulos, encabezados de cesión concatenados o verbos en mayúsculas
            if (/^(?:PARA\s+PAGO\s+DE\s+HONORARIOS|CEDENTE|CESIONARIO|DEBER[ÁA]|SE\s+OBLIGA|PRESENTAR[ÁA]|EJECUTAR[ÁA]|CUMPLIR[ÁA]|NO\s+PODR[ÁA])/i.test(candidateRaw)) continue;
            if (/\b(?:CESIONARIO|NOVEDADES\s+DE\s+CESI[ÓO]N|DOCUMENTO\s+DE\s+IDENTIDAD)\b/i.test(candidateRaw)) continue;
            // Evitar oraciones largas de prosa jurídica (nombres/razones sociales rara vez superan 12 palabras)
            if (candidateRaw.split(/\s+/).length > 14) continue;
            addCandidate(candidateRaw, page.pageNumber, m[0], 'CONTRACTOR_TABLE_ROW');
        }

        // 1b. Prosa estándar de Acta de Inicio: "se reunieron: <NOMBRE>, identificado con ... como contratista"
        const actaNameRe = /\bse\s+reunieron\s*:?\s*([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ\s.&-]{3,80}?)\s*,\s*identificad[oa]\b/gi;
        while ((m = actaNameRe.exec(text)) !== null) {
            addCandidate(m[1], page.pageNumber, m[0], 'CONTRACTOR_ACTA_PROSE');
        }

        // 2. Prosa jurídica: "y por la otra [parte], <NOMBRE>, ... quien en adelante se denominará EL CONTRATISTA"
        const proseRe = /\b(?:y\s+por\s+la\s+otra(?:\s+parte)?|y\s+de\s+otra\s+parte)\s*[,:]?\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑa-záéíóúüñ0-9.&'()\-\s]{2,110}?)\s*(?:,\s*(?:mayor\s+de\s+edad|sociedad|persona|entidad|identificad[oa]|con\s+NIT|NIT\b|domiciliad[oa]|representad[oa]))/gi;
        while ((m = proseRe.exec(text)) !== null) {
            addCandidate(m[1], page.pageNumber, m[0], 'CONTRACTOR_PROSE_SECOND_PARTY');
        }

        // 3. Formato presupuestal RP: "Nit: <ID> <NOMBRE> Beneficiario"
        const rpBenRe = /\bNit\s*:\s*[\d.\-\s]{6,20}\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ\s.&-]{3,90}?)\s+Beneficiario\b/g;
        while ((m = rpBenRe.exec(text)) !== null) {
            addCandidate(m[1], page.pageNumber, m[0], 'CONTRACTOR_RP_BENEFICIARIO');
        }
    }

    const list = Array.from(candidates.values());
    if (list.length === 0) return createMissingField(['CONTRACTOR_NAME_NOT_FOUND']);
    if (list.length > 1) {
        // Si las variantes son el mismo nombre en orden distinto (ej. APELLIDOS NOMBRES en RP vs NOMBRES APELLIDOS en Clausulado), preferir el de mayor prioridad (Clausulado) con advertencia
        const tokenSet = (s) => s.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean).sort().join('|');
        const firstTokens = tokenSet(list[0].normalized);
        const allSamePersonReordered = list.every(c => tokenSet(c.normalized) === firstTokens);
        if (allSamePersonReordered) {
            return createFieldResult({
                raw: list[0].raw,
                normalized: list[0].normalized,
                pagina: list[0].pagina,
                evidencia: list[0].evidencia,
                regla: list[0].regla,
                metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
                estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED,
                advertencias: ['CONTRACTOR_NAME_REORDERED_VARIANT_CONSISTENT']
            });
        }
        return createFieldResult({
            raw: list[0].raw,
            normalized: null,
            pagina: list[0].pagina,
            evidencia: list[0].evidencia,
            regla: list[0].regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['MULTIPLE_CONTRACTOR_NAMES_DETECTED'],
            contradicciones: [{
                type: 'MULTIPLE_CONTRACTOR_NAMES',
                values: list.map(c => c.normalized),
                description: `Múltiples nombres de contratista detectados: ${list.map(c => c.normalized).join(' vs ')}`
            }]
        });
    }

    const w = list[0];
    return createFieldResult({
        raw: w.raw,
        normalized: w.normalized,
        pagina: w.pagina,
        evidencia: w.evidencia,
        regla: w.regla,
        metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
        estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
    });
}

function normalizeIdType(rawType) {
    const t = String(rawType || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z]/g, '');
    if (t === 'CC' || t.includes('CEDULADECIUDADANIA')) return 'CC';
    if (t === 'CE' || t.includes('EXTRANJERIA')) return 'CE';
    if (t === 'NIT') return 'NIT';
    if (t === 'PPT') return 'PPT';
    if (t.includes('PASAPORTE')) return 'PASAPORTE';
    return t || 'UNKNOWN';
}

function normalizeIdNumber(rawNum, idType) {
    const trimmed = String(rawNum || '').trim();
    if (hasSuspiciousOcrInNumericToken(trimmed)) {
        return { value: trimmed, ocrSuspect: true };
    }
    if (idType === 'NIT') {
        // Preservar dígito de verificación si existe (ej. 900.123.456 - 7 -> 900123456-7)
        const cleaned = trimmed.replace(/\./g, '').replace(/\s*-\s*/g, '-').replace(/\s+/g, '');
        return { value: cleaned, ocrSuspect: false };
    }
    // CC / CE / PPT: eliminar solo puntos y espacios de separación de miles
    const digitsOnly = trimmed.replace(/[.\s]/g, '');
    return { value: digitsOnly, ocrSuspect: false };
}

function extractIdentificacionYLugarExpedicion(orderedPages) {
    const idCandidates = new Map(); // "TYPE:NUM" -> candidate
    const expCandidates = new Map(); // upper -> candidate

    const registerId = (rawFull, rawType, rawNum, pagina, evidencia, regla, rawExpedicion = null) => {
        const tipo = normalizeIdType(rawType);
        const { value: numero, ocrSuspect } = normalizeIdNumber(rawNum, tipo);
        if (!numero || numero.replace(/\D/g, '').length < 5) return;

        const key = `${tipo}:${numero}`;
        if (!idCandidates.has(key)) {
            idCandidates.set(key, {
                raw: collapseSpaces(rawFull),
                normalized: Object.freeze({ tipo, numero }),
                pagina,
                evidencia,
                regla,
                ocrSuspect
            });
        }

        if (rawExpedicion && tipo !== 'NIT') {
            const expClean = collapseSpaces(rawExpedicion)
                .replace(/^de\s+/i, '')
                .replace(/[,;.\s]+$/, '');
            if (expClean.length >= 3 && !NEXT_LABEL_STOP_RE.test(expClean)) {
                const expKey = expClean.toUpperCase();
                if (!expCandidates.has(expKey)) {
                    expCandidates.set(expKey, {
                        raw: collapseSpaces(rawExpedicion),
                        normalized: expClean,
                        pagina,
                        evidencia,
                        regla: `${regla}_EXPEDICION`
                    });
                }
            }
        }
    };

    const idPatternInline = /\b(C\.?\s*C\.?|C[ée]dula\s+de\s+ciudadan[íi]a|C\.?\s*E\.?|C[ée]dula\s+de\s+extranjer[íi]a|N\.?\s*I\.?\s*T\.?|PPT)\s*(?:No\.?|N[°º]\.?|N[úu]mero|#|:)?\s*([0-9OolI\]](?:[0-9OolI.]|\.\s+|\s*-\s*){4,18}[0-9OolI])(?:\s*(?:expedid[oa]\s+en|de)\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑa-záéíóúüñ\s()-]{2,45}?)(?=\s*(?:\n|,|;|OBJETO\b|REPRESENTANTE\b|VALOR\b|PLAZO\b|CDP\b|quien\b|como\b|actuando\b|$)))?/i;

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Fila de tabla "DOCUMENTO DE IDENTIDAD" / "IDENTIFICACIÓN" / "NIT DEL CONTRATISTA"
        // Anclada al bloque de tabla del contratista (sin capturar la del representante legal ni contratante)
        const tableIdRe = /(?:^|\n)\s*(?:DOCUMENTO\s+DE\s+IDENTIDAD|IDENTIFICACI[ÓO]N(?:\s+DEL\s+CONTRATISTA)?|NIT\s+(?:DEL\s+CONTRATISTA)?)\s*:?\s*([^\n]+(?:\n(?!\s*(?:OBJETO|REPRESENTANTE\s+LEGAL|VALOR|PLAZO|CDP|CONTRATANTE|SUPERVISOR)\b)[^\n]{1,70})?)/gi;
        let m;
        while ((m = tableIdRe.exec(text)) !== null) {
            const beforeWindow = text.slice(Math.max(0, m.index - 120), m.index);
            if (/\b(?:REPRESENTANTE\s+LEGAL|SUPERVISOR|INTERVENTOR|CONTRATANTE)\s*:?\s*[^\n]*$/i.test(beforeWindow)) {
                continue;
            }
            const block = m[1];
            const idMatch = block.match(idPatternInline);
            if (idMatch) {
                registerId(idMatch[0], idMatch[1], idMatch[2], page.pageNumber, m[0], 'CONTRACTOR_ID_TABLE_ROW', idMatch[3] || null);
            } else if (/^\s*NIT\b/i.test(m[0])) {
                const numOnly = block.match(/([0-9OolI][0-9OolI.\-\s]{5,18}[0-9OolI])/);
                if (numOnly) {
                    registerId(`NIT ${numOnly[1]}`, 'NIT', numOnly[1], page.pageNumber, m[0], 'CONTRACTOR_NIT_TABLE_ROW', null);
                }
            }
        }

        // 2. Prosa de segunda parte ("y por la otra ... quien en adelante se denominará EL CONTRATISTA")
        // Se aísla estrictamente la cláusula del contratista (excluyendo la cláusula del contratante y del representante legal)
        const secondPartyRe = /\b(?:y\s+por\s+la\s+otra(?:\s+parte)?|y\s+de\s+otra\s+parte)\b([\s\S]{0,600}?)\b(?:se\s+denominar[áa]\s+(?:EL\s+|LA\s+)?CONTRATISTA|en\s+calidad\s+de\s+CONTRATISTA)\b/gi;
        while ((m = secondPartyRe.exec(text)) !== null) {
            let clause = m[1];
            // Recortar cualquier mención de "representada legalmente por ..." para NO tomar la C.C. del representante legal como ID del contratista
            const repIdx = clause.search(/\brepresentad[oa]\s+legalmente\s+por\b|\bactuando\s+a\s+trav[ée]s\s+de\s+su\s+representante\s+legal\b/i);
            if (repIdx > 0) {
                clause = clause.slice(0, repIdx);
            }
            const idMatch = clause.match(idPatternInline);
            if (idMatch) {
                registerId(idMatch[0], idMatch[1], idMatch[2], page.pageNumber, m[0].slice(0, 220), 'CONTRACTOR_ID_PROSE_CLAUSE', idMatch[3] || null);
            }
        }

        // 2b. Prosa estándar de Acta de Inicio: "se reunieron: <NOMBRE>, identificado con <ID>..., como contratista"
        const actaPartyRe = /\bse\s+reunieron\s*:?([\s\S]{0,300}?)\bcomo\s+contratista\b/gi;
        while ((m = actaPartyRe.exec(text)) !== null) {
            const idMatch = m[1].match(idPatternInline);
            if (idMatch) {
                registerId(idMatch[0], idMatch[1], idMatch[2], page.pageNumber, m[0].slice(0, 220), 'CONTRACTOR_ID_ACTA_PROSE', idMatch[3] || null);
            }
        }

        // 3. Formato presupuestal RP: "Nit: <ID> <NOMBRE> Beneficiario"
        const rpIdRe = /\bNit\s*:\s*([0-9OolI][0-9OolI.\-\s]{5,18}[0-9OolI])\s+[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ\s.&-]{3,90}?\s+Beneficiario\b/g;
        while ((m = rpIdRe.exec(text)) !== null) {
            // En RP el campo se llama "Nit:" incluso para personas naturales; solo usarlo si no hay un ID más específico de tabla/clausulado
            if (idCandidates.size === 0) {
                registerId(`Nit: ${m[1]}`, 'NIT', m[1], page.pageNumber, m[0], 'CONTRACTOR_ID_RP_BENEFICIARIO', null);
            }
        }
    }

    // Construir resultado de identificacion
    const idList = Array.from(idCandidates.values());
    let identificacionField;
    if (idList.length === 0) {
        identificacionField = createMissingField(['CONTRACTOR_ID_NOT_FOUND']);
    } else if (idList.length > 1) {
        // Verificar si es la misma raíz numérica (ej. CC 1045882310 en Clausulado vs Nit: 1045882310-4 en RP)
        const baseDigits = (num) => String(num).split('-')[0].replace(/\D/g, '');
        const firstBase = baseDigits(idList[0].normalized.numero);
        const allSameBase = idList.every(c => baseDigits(c.normalized.numero) === firstBase);

        if (allSameBase) {
            const preferred = idList[0];
            identificacionField = createFieldResult({
                raw: preferred.raw,
                normalized: preferred.normalized,
                pagina: preferred.pagina,
                evidencia: preferred.evidencia,
                regla: preferred.regla,
                metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
                estadoValidacion: preferred.ocrSuspect ? FIELD_VALIDATION_STATUS.NEEDS_REVIEW : FIELD_VALIDATION_STATUS.VERIFIED,
                advertencias: preferred.ocrSuspect
                    ? ['OCR_ARTIFACT_IN_CRITICAL_VALUE_REQUIRES_VERIFICATION']
                    : ['CONTRACTOR_ID_CONSISTENT_ACROSS_FORMATS']
            });
        } else {
            identificacionField = createFieldResult({
                raw: idList[0].raw,
                normalized: null,
                pagina: idList[0].pagina,
                evidencia: idList[0].evidencia,
                regla: idList[0].regla,
                metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
                estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
                advertencias: ['MULTIPLE_CONTRACTOR_IDS_DETECTED'],
                contradicciones: [{
                    type: 'MULTIPLE_CONTRACTOR_IDS',
                    values: idList.map(c => `${c.normalized.tipo}:${c.normalized.numero}`),
                    description: `Múltiples identificaciones de contratista detectadas: ${idList.map(c => `${c.normalized.tipo} ${c.normalized.numero}`).join(' vs ')}`
                }]
            });
        }
    } else {
        const w = idList[0];
        identificacionField = createFieldResult({
            raw: w.raw,
            normalized: w.normalized,
            pagina: w.pagina,
            evidencia: w.evidencia,
            regla: w.regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: w.ocrSuspect ? FIELD_VALIDATION_STATUS.NEEDS_REVIEW : FIELD_VALIDATION_STATUS.VERIFIED,
            advertencias: w.ocrSuspect ? ['OCR_ARTIFACT_IN_CRITICAL_VALUE_REQUIRES_VERIFICATION'] : []
        });
    }

    // Construir resultado de lugarExpedicion
    const expList = Array.from(expCandidates.values());
    let lugarExpedicionField;
    if (expList.length === 0) {
        lugarExpedicionField = createMissingField();
    } else if (expList.length > 1) {
        lugarExpedicionField = createFieldResult({
            raw: expList[0].raw,
            normalized: null,
            pagina: expList[0].pagina,
            evidencia: expList[0].evidencia,
            regla: expList[0].regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['MULTIPLE_EXPEDITION_PLACES_DETECTED'],
            contradicciones: [{
                type: 'MULTIPLE_EXPEDITION_PLACES',
                values: expList.map(c => c.normalized),
                description: `Múltiples lugares de expedición detectados: ${expList.map(c => c.normalized).join(' vs ')}`
            }]
        });
    } else {
        const w = expList[0];
        lugarExpedicionField = createFieldResult({
            raw: w.raw,
            normalized: w.normalized,
            pagina: w.pagina,
            evidencia: w.evidencia,
            regla: w.regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
        });
    }

    return { identificacionField, lugarExpedicionField };
}

function extractRepresentanteLegal(orderedPages) {
    const candidates = new Map();

    const registerRep = (rawName, pagina, evidencia, regla) => {
        const cleaned = cleanCapturedName(rawName);
        if (!cleaned || cleaned.length < 3) return;
        if (/^(?:N\/A|NO\s+APLICA|NINGUNO)$/i.test(cleaned)) return;
        const key = cleaned.toUpperCase();
        if (!candidates.has(key)) {
            candidates.set(key, { raw: cleaned, normalized: cleaned, pagina, evidencia, regla });
        }
    };

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Fila de tabla "REPRESENTANTE LEGAL: <NOMBRE>"
        const tableRe = /(?:^|\n)\s*REPRESENTANTE\s+LEGAL(?:\s+DEL\s+CONTRATISTA)?\s*:?\s+([^\n]+)/gi;
        let m;
        while ((m = tableRe.exec(text)) !== null) {
            const beforeCtx = text.slice(Math.max(0, m.index - 80), m.index);
            if (/\bCONTRATANTE\b/i.test(beforeCtx) && !/\bCONTRATISTA\b/i.test(beforeCtx)) continue;
            registerRep(m[1], page.pageNumber, m[0], 'LEGAL_REP_TABLE_ROW');
        }

        // 2. Prosa: "representada legalmente por <NOMBRE>, identificado(a) con..."
        const proseRe = /\brepresentad[oa]\s+legalmente\s+por\s+([A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑa-záéíóúüñ\s]{3,80}?)(?=\s*(?:,|identificad[oa]\b|mayor\s+de\s+edad\b|con\s+C\.?C\.?|quien\b|$))/gi;
        while ((m = proseRe.exec(text)) !== null) {
            registerRep(m[1], page.pageNumber, m[0], 'LEGAL_REP_PROSE');
        }
    }

    const list = Array.from(candidates.values());
    if (list.length === 0) return createMissingField();
    if (list.length > 1) {
        return createFieldResult({
            raw: list[0].raw,
            normalized: null,
            pagina: list[0].pagina,
            evidencia: list[0].evidencia,
            regla: list[0].regla,
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['MULTIPLE_LEGAL_REPRESENTATIVES_DETECTED'],
            contradicciones: [{
                type: 'MULTIPLE_LEGAL_REPRESENTATIVES',
                values: list.map(c => c.normalized),
                description: `Múltiples representantes legales detectados: ${list.map(c => c.normalized).join(' vs ')}`
            }]
        });
    }

    const w = list[0];
    return createFieldResult({
        raw: w.raw,
        normalized: w.normalized,
        pagina: w.pagina,
        evidencia: w.evidencia,
        regla: w.regla,
        metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
        estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
    });
}

function resolveTipoPersona({ contratistaField, identificacionField, representanteLegalField }) {
    const signals = [];

    const idTipo = identificacionField.normalized && identificacionField.normalized.tipo
        ? identificacionField.normalized.tipo
        : null;
    const contractorName = contratistaField.normalized || '';
    const hasRepLegal = representanteLegalField.estadoValidacion === FIELD_VALIDATION_STATUS.VERIFIED;
    const hasCorpSuffix = LEGAL_ENTITY_SUFFIX_RE.test(contractorName);

    if (idTipo === 'NIT' && identificacionField.regla !== 'CONTRACTOR_ID_RP_BENEFICIARIO') {
        signals.push({ tipo: 'juridica', regla: 'PERSON_TYPE_FROM_NIT', pagina: identificacionField.pagina, evidencia: identificacionField.evidencia });
    } else if (idTipo === 'CC' || idTipo === 'CE' || idTipo === 'PPT' || idTipo === 'PASAPORTE') {
        signals.push({ tipo: 'natural', regla: 'PERSON_TYPE_FROM_PERSONAL_ID', pagina: identificacionField.pagina, evidencia: identificacionField.evidencia });
    }

    if (hasCorpSuffix) {
        signals.push({ tipo: 'juridica', regla: 'PERSON_TYPE_FROM_CORPORATE_SUFFIX', pagina: contratistaField.pagina, evidencia: contratistaField.evidencia });
    }

    if (hasRepLegal) {
        signals.push({ tipo: 'juridica', regla: 'PERSON_TYPE_FROM_LEGAL_REPRESENTATIVE', pagina: representanteLegalField.pagina, evidencia: representanteLegalField.evidencia });
    }

    if (signals.length === 0) {
        return createMissingField(['PERSON_TYPE_INDETERMINATE']);
    }

    const distinctTypes = Array.from(new Set(signals.map(s => s.tipo)));
    if (distinctTypes.length > 1) {
        return createFieldResult({
            raw: signals.map(s => `${s.tipo}(${s.regla})`).join(' vs '),
            normalized: null,
            pagina: signals[0].pagina,
            evidencia: signals[0].evidencia,
            regla: 'PERSON_TYPE_CONFLICT',
            metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
            estadoValidacion: FIELD_VALIDATION_STATUS.CONTRADICTION,
            advertencias: ['CONFLICTING_PERSON_TYPE_SIGNALS'],
            contradicciones: [{
                type: 'CONFLICTING_PERSON_TYPE',
                values: distinctTypes,
                description: `Señales contradictorias de tipo de persona: ${signals.map(s => `${s.tipo}:${s.regla}`).join(', ')}`
            }]
        });
    }

    const chosen = signals[0];
    return createFieldResult({
        raw: chosen.tipo,
        normalized: chosen.tipo,
        pagina: chosen.pagina,
        evidencia: chosen.evidencia,
        regla: chosen.regla,
        metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
        estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED
    });
}

function stripPageChromeLines(text) {
    return text
        .split(/\r?\n/)
        .filter(line => !PAGE_CHROME_LINE_RE.test(line.trim()))
        .join('\n');
}

function extractObjetoContractual(orderedPages, allSafePages) {
    // Construir secuencia contigua por página para poder continuar objetos multipágina
    const pagesByNumber = new Map(allSafePages.map(p => [p.pageNumber, p]));
    const stopAfterObjectRe = /\n\s*(?:C\.?D\.?P\.?\b|CDP\b|VALOR(?:\s+TOTAL)?\b|PLAZO\b|DURACI[ÓO]N\b|CL[ÁA]USULA\s+SEGUNDA\b|SEGUNDA\s*[.:\-]|PAR[ÁA]GRAFO\b|OBLIGACIONES\b|FORMA\s+DE\s+PAGO\b|FECHA\s+DE\s+INICIO\b|SUPERVISOR\b|REGISTRO\s+PRESUPUESTAL\b|ENTRE\s+LOS\s+SUSCRITOS\b|En\s+[A-ZÁÉÍÓÚÜÑ][a-záéíóúüñ]+,\s+a\s+los\b|Cto\.?\s*Utilidad\b|Identificaci[óo]n\s+Presupuestal\b|Total\s+Compromisos\b|Programaci[óo]n\s+de\s+Pagos\b)/i;

    for (const page of orderedPages) {
        const text = page.labelSafeText;
        if (!text) continue;

        // 1. Etiqueta de tabla "OBJETO <texto>" o "OBJETO DEL CONTRATO: <texto>"
        const tableObjRe = /(?:^|\n)\s*OBJETO(?:\s+DEL\s+CONTRATO|\s+CONTRACTUAL)?\s*:?\s+([\s\S]+)/i;
        // 2. Cláusula Primera: "CLÁUSULA PRIMERA[.:\s-]*OBJETO[:.\s-]*"
        const clauseObjRe = /\bCL[ÁA]USULA\s+PRIMERA\s*[.:\-–—]?\s*OBJETO\s*[.:\-–—]*\s*([\s\S]+)/i;

        for (const [regla, re] of [
            ['OBJECT_TABLE_BLOCK', tableObjRe],
            ['OBJECT_FIRST_CLAUSE', clauseObjRe]
        ]) {
            const match = text.match(re);
            if (!match) continue;

            // Verificar si hay cierre en la misma página; si no, continuar a la página siguiente (soporte multipágina)
            let combined = stripPageChromeLines(match[1]);
            let stopMatch = combined.match(stopAfterObjectRe);
            let spansMultiplePages = false;

            if (!stopMatch) {
                let nextNum = page.pageNumber + 1;
                let hops = 0;
                while (pagesByNumber.has(nextNum) && hops < 2) {
                    const nextPage = pagesByNumber.get(nextNum);
                    const nextClean = stripPageChromeLines(nextPage.labelSafeText);
                    combined = `${combined}\n${nextClean}`;
                    spansMultiplePages = true;
                    stopMatch = combined.match(stopAfterObjectRe);
                    if (stopMatch) break;
                    nextNum++;
                    hops++;
                }
            }

            const rawSlice = stopMatch ? combined.slice(0, stopMatch.index) : combined.slice(0, 2500);
            const rawTextTrimmed = rawSlice.trim();
            const normalizedObj = collapseSpaces(rawTextTrimmed);

            if (normalizedObj.length >= 20) {
                return createFieldResult({
                    raw: rawTextTrimmed,
                    normalized: normalizedObj,
                    pagina: page.pageNumber,
                    evidencia: normalizedObj.slice(0, 220),
                    regla: spansMultiplePages ? `${regla}_MULTIPAGE` : regla,
                    metodo: EXTRACTION_METHOD.WHITEBOX_DETERMINISTIC,
                    estadoValidacion: FIELD_VALIDATION_STATUS.VERIFIED,
                    advertencias: spansMultiplePages ? ['OBJECT_EXTRACTED_ACROSS_MULTIPLE_PAGES'] : []
                });
            }
        }
    }

    return createMissingField(['CONTRACT_OBJECT_NOT_FOUND']);
}

class ContractMetadataExtractor {
    constructor(options = {}) {
        this.minAlphanumericChars = options.minAlphanumericChars ?? DEFAULT_MIN_ALPHANUMERIC_CHARS;
    }

    /**
     * Extrae determinísticamente los 8 campos contractuales canónicos con trazabilidad
     * completa por campo (valor original, normalizado, página, evidencia, regla, método,
     * estado de validación y advertencias/contradicciones).
     *
     * Nunca inventa campos ausentes ni modifica silenciosamente dígitos, fechas, códigos o montos.
     */
    extract({ pages, rawText, segmentosDetectados = [], requestedFields = null } = {}) {
        const {
            safePages,
            totalAlphanumericChars,
            securityFlags,
            securityDetections,
            warnings
        } = buildVerbatimSafePages({ pages, rawText });

        const targetFields = Array.isArray(requestedFields) && requestedFields.length > 0
            ? requestedFields.filter(f => CONTRACT_METADATA_FIELDS.includes(f))
            : [...CONTRACT_METADATA_FIELDS];

        // 1. PDF sin capa de texto -> NEEDS_OCR (jamás inventar campos)
        if (totalAlphanumericChars < this.minAlphanumericChars) {
            const emptyFields = {};
            for (const f of targetFields) {
                emptyFields[f] = createMissingField(['NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR']);
            }
            return Object.freeze({
                processingType: 'NONE',
                status: 'NEEDS_OCR',
                fields: Object.freeze(emptyFields),
                warnings: Object.freeze([...warnings, 'NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR']),
                errors: Object.freeze([]),
                securityFlags: Object.freeze(securityFlags),
                securityDetections: Object.freeze(securityDetections),
                contradictions: Object.freeze([])
            });
        }

        // 2. Priorizar páginas contractuales en documentos compuestos
        const orderedPages = selectOrderedPagesForExtraction(safePages, segmentosDetectados);

        // 3. Extracción determinista campo por campo
        const codigoContrato = extractCodigoContrato(orderedPages);
        const codigoProceso = extractCodigoProceso(orderedPages);
        const contratista = extractContratista(orderedPages);
        const { identificacionField: identificacion, lugarExpedicionField: lugarExpedicion } = extractIdentificacionYLugarExpedicion(orderedPages);
        const representanteLegal = extractRepresentanteLegal(orderedPages);
        const tipoPersona = resolveTipoPersona({
            contratistaField: contratista,
            identificacionField: identificacion,
            representanteLegalField: representanteLegal
        });
        const objeto = extractObjetoContractual(orderedPages, safePages);

        const allExtracted = {
            codigoContrato,
            codigoProceso,
            tipoPersona,
            contratista,
            identificacion,
            lugarExpedicion,
            representanteLegal,
            objeto
        };

        const fields = {};
        const allContradictions = [];
        const allWarnings = [...warnings];
        const securityFlagsSet = new Set(securityFlags);

        for (const f of targetFields) {
            const fieldObj = allExtracted[f] || createMissingField();
            fields[f] = fieldObj;
            if (fieldObj.contradicciones.length > 0) {
                allContradictions.push(...fieldObj.contradicciones);
                securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
            }
        }

        // 4. Determinar estado global (SUCCESS vs PARTIAL)
        // Campos condicionales según tipo de persona:
        // - lugarExpedicion solo aplica cuando corresponde (Persona Natural con C.C./C.E.)
        // - representanteLegal solo aplica cuando corresponde (Persona Jurídica)
        const personaNorm = tipoPersona.normalized;
        let hasMissingRequired = false;
        let hasNeedsReview = false;

        for (const f of targetFields) {
            const st = fields[f].estadoValidacion;
            if (st === FIELD_VALIDATION_STATUS.NEEDS_REVIEW || st === FIELD_VALIDATION_STATUS.CONTRADICTION) {
                hasNeedsReview = true;
            }
            if (st === FIELD_VALIDATION_STATUS.MISSING) {
                const isConditionalNotApplicable =
                    (f === 'representanteLegal' && personaNorm === 'natural')
                    || (f === 'lugarExpedicion' && personaNorm === 'juridica');
                if (!isConditionalNotApplicable) {
                    hasMissingRequired = true;
                    allWarnings.push(`MISSING_FIELD:${f}`);
                }
            }
        }

        const status = (allContradictions.length > 0 || hasNeedsReview || hasMissingRequired)
            ? 'PARTIAL'
            : 'SUCCESS';

        return Object.freeze({
            processingType: 'NATIVE_TEXT',
            status,
            fields: Object.freeze(fields),
            warnings: Object.freeze(Array.from(new Set(allWarnings))),
            errors: Object.freeze([]),
            securityFlags: Object.freeze(Array.from(securityFlagsSet)),
            securityDetections: Object.freeze(securityDetections),
            contradictions: Object.freeze(allContradictions)
        });
    }
}

module.exports = {
    ContractMetadataExtractor,
    CONTRACT_METADATA_FIELDS,
    EXTRACTION_METHOD,
    FIELD_VALIDATION_STATUS,
    createFieldResult,
    createMissingField
};
