const ExpedienteSIA = require('../domain/ExpedienteSIA');
const OrigenDocumento = require('../domain/valueObjects/OrigenDocumento');
const TipoDocumentalCatalog = require('../domain/valueObjects/TipoDocumentalCatalog');
const CuentaCobroPolicy = require('../domain/valueObjects/CuentaCobroPolicy');

const {
    CODIGOS,
    IDENTIDAD_CONTRACTUAL,
    CARDINALIDAD_DOCUMENTAL,
    RELACION_DOCUMENTAL,
    RELACION_COMPLEMENTARIA,
    PERTINENCIA_CUENTA_ORIGEN,
    POLITICA_CONFLICTO_VERSION
} = TipoDocumentalCatalog;

const SECONDARY_SEGMENT_MIN_SCORE = 70;

/**
 * Jerarquía explícita de autoridad documental por campo contractual.
 * Jamás oculta contradicciones materiales: únicamente define la fuente primaria
 * cuando las demás fuentes son corroborantes o tienen diferencias de representación.
 */
const FIELD_AUTHORITY_ORDER = Object.freeze({
    codigoContrato: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO, CODIGOS.INFORME_CONTRATISTA, CODIGOS.INFORME_SUPERVISOR, CODIGOS.REGISTRO_PRESUPUESTAL, CODIGOS.CDP],
    codigoProceso: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO, CODIGOS.INFORME_CONTRATISTA, CODIGOS.INFORME_SUPERVISOR, CODIGOS.REGISTRO_PRESUPUESTAL],
    tipoPersona: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO],
    contratista: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO, CODIGOS.REGISTRO_PRESUPUESTAL, CODIGOS.INFORME_CONTRATISTA, CODIGOS.INFORME_SUPERVISOR],
    identificacion: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO, CODIGOS.REGISTRO_PRESUPUESTAL],
    lugarExpedicion: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO],
    representanteLegal: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO],
    objeto: [CODIGOS.CLAUSULADO_CONTRATO, CODIGOS.OTROSI_MODIFICACION, CODIGOS.ACTA_INICIO, CODIGOS.REGISTRO_PRESUPUESTAL, CODIGOS.CDP]
});

function normalizeContractCodeLocal(code) {
    if (typeof code !== 'string') return null;
    const cleaned = code.replace(/\s+/g, '').replace(/\./g, '').toUpperCase();
    const m = cleaned.match(/^(\d{2,6})-?(20\d{2})$/);
    if (m) return `${m[1]}-${m[2]}`;
    return cleaned || null;
}

function extractContractBaseNumber(code) {
    const norm = normalizeContractCodeLocal(code);
    if (!norm) return null;
    const m = norm.match(/^(\d{2,6})-20\d{2}$/);
    return m ? m[1] : null;
}

function extractContractYear(code) {
    const norm = normalizeContractCodeLocal(code);
    if (!norm) return null;
    const m = norm.match(/^\d{2,6}-(20\d{2})$/);
    return m ? m[1] : null;
}

function normalizeTokenMultiset(str) {
    return String(str || '')
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .sort()
        .join('|');
}

function normalizeProseComparable(str) {
    return String(str || '')
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripBudgetPrefixesFromObject(objText) {
    let cleaned = String(objText || '').trim();
    // Elimina prefijos presupuestales frecuentes en RP/CDP (en cualquier orden):
    // "<PROCESO> - ", "BPIN <NUM> - ", "ADICIÓN EN VALOR / PRÓRROGA AL CONTRATO No. ... - "
    for (let pass = 0; pass < 3; pass++) {
        const before = cleaned;
        cleaned = cleaned.replace(/^[A-Z]{2,6}(?:-[A-Z0-9]{1,8}){1,5}-\d{2,4}\s*[-–]\s*/i, '');
        cleaned = cleaned.replace(/^BPIN\s+\d{6,20}\s*[-–]\s*/i, '');
        cleaned = cleaned.replace(/^(?:ADICI[ÓO]N(?:\s+EN\s+VALOR)?(?:\s+Y\s+PR[ÓO]RROGA)?|PR[ÓO]RROGA|OTRO\s*S[ÍI]\s*(?:NO\.?\s*\d+)?)\s+(?:AL\s+)?(?:CONTRATO|CTO\.?)\s*(?:NO\.?\s*)?\d{2,6}\s*(?:-\s*20\d{2})?\s*[-–:]?\s*/i, '');
        cleaned = cleaned.trim();
        if (cleaned === before) break;
    }
    return cleaned;
}

function significantWordContainment(textA, textB) {
    const wordsA = Array.from(new Set(normalizeProseComparable(textA).split(' ').filter(w => w.length >= 4)));
    const wordsB = Array.from(new Set(normalizeProseComparable(textB).split(' ').filter(w => w.length >= 4)));
    if (wordsA.length === 0 || wordsB.length === 0) return 0;
    const setB = new Set(wordsB);
    const shared = wordsA.filter(w => setB.has(w)).length;
    return shared / Math.min(wordsA.length, wordsB.length);
}

/**
 * Extrae número lógico de soporte documental (RP, CDP, CE, Otrosí, ARL)
 * desde las páginas del segmento (jamás del nombre del archivo).
 */
function extractSupportNumberFromPages(tipoDocumental, segmentPages) {
    const text = segmentPages.map(p => p.text || '').join('\n');
    if (!text) return null;

    if (tipoDocumental === CODIGOS.REGISTRO_PRESUPUESTAL) {
        const m1 = text.match(/\bREGISTRO\s+NO\.?\s*:?\s*(\d{2,8})\b/i);
        if (m1) return `RP-${m1[1]}`;
        const m2 = text.match(/\b(\d{2,8})\s+REGISTRO\s+NO\.?/i);
        if (m2) return `RP-${m2[1]}`;
        return null;
    }

    if (tipoDocumental === CODIGOS.CDP) {
        const m1 = text.match(/\bCERTIFICADO\s+NO\.?\s*:?\s*(\d{2,8})\b/i);
        if (m1) return `CDP-${m1[1]}`;
        const m2 = text.match(/\b(\d{2,8})\s+CERTIFICADO\s+NO\.?/i);
        if (m2) return `CDP-${m2[1]}`;
        return null;
    }

    if (tipoDocumental === CODIGOS.COMPROBANTE_EGRESO) {
        const m = text.match(/\bCOMPROBANTE\s+DE\s+EGRESO\s*(?:NO\.?|N[°º]\.?|#)\s*(\d{2,10})\b/i);
        if (m) return `CE-${m[1]}`;
        const m2 = text.match(/\bEGRESO\s*(?:NO\.?|N[°º]\.?|#)\s*(\d{2,10})\b/i);
        if (m2) return `CE-${m2[1]}`;
        return null;
    }

    if (tipoDocumental === CODIGOS.OTROSI_MODIFICACION) {
        const m = text.match(/\bOTRO\s*S[ÍI]\s*(?:NO\.?|N[°º]\.?|#)\s*0*(\d{1,3})\b/i);
        if (m) return `OTROSI-${m[1]}`;
        return null;
    }

    if (tipoDocumental === CODIGOS.CERTIFICADO_ARL) {
        const m = text.match(/\b(CER_AFI_\d{6,20})\b/i);
        if (m) return `ARL-${m[1].toUpperCase()}`;
        return null;
    }

    return null;
}

/**
 * Detecta si un segmento de OTROSI_MODIFICACION modifica legítimamente el objeto contractual.
 */
function otrosiModifiesObject(segmentPages) {
    const text = segmentPages.map(p => p.text || '').join('\n');
    return /\b(?:MODIFICAR\s+(?:EL\s+OBJETO|LA\s+CL[ÁA]USULA\s+PRIMERA\s*[.:-]?\s*OBJETO)|CL[ÁA]USULA\s+PRIMERA\s*[.:-]?\s*OBJETO[\s\S]{0,120}QUEDAR[ÁA]\s+AS[ÍI])(?=\s|[:.,;]|$)/i.test(text);
}

/**
 * Verifica si un segmento UNVERIFIED posee corroboración cruzada independiente y reproducible:
 * - Debe citar explícitamente el número base del contrato (ej. "Contrato 4502")
 * - Y ADEMÁS citar al menos un identificador institucional independiente ya verificado en el contrato
 *   (codigoProceso exacto O número de RP/CDP junto con la vigencia fiscal correspondiente).
 *
 * La coincidencia aislada de nombre, cédula/NIT, número de cuenta, fecha de pago o carpeta
 * JAMÁS califica como corroboración.
 */
function evaluateExplicitCrossCorroboration(segmentPages, { expectedBaseNum, expectedYear, verifiedProcessCodes, verifiedBudgetRefs }) {
    if (!expectedBaseNum || !expectedYear) return { corroborated: false, reason: null };
    const text = segmentPages.map(p => p.text || '').join('\n');
    if (!text) return { corroborated: false, reason: null };

    const baseContractRe = new RegExp(`\\b(?:CONTRATO|CTO\\.?)\\s*(?:NO\\.?|N[°º]\\.?|#)?\\s*:?\\s*${expectedBaseNum}\\b`, 'i');
    if (!baseContractRe.test(text)) {
        return { corroborated: false, reason: null };
    }

    // Evidencia independiente #1: código de proceso contractual ya verificado
    for (const procCode of verifiedProcessCodes) {
        if (procCode && text.toUpperCase().includes(procCode.toUpperCase())) {
            return {
                corroborated: true,
                reason: `CROSS_CORROBORATED_BASE_CONTRACT_AND_PROCESS_CODE:${expectedBaseNum}+${procCode}`
            };
        }
    }

    // Evidencia independiente #2: número de RP o CDP verificado acompañado explícitamente de la vigencia fiscal
    const hasYearExplicitlyAsVigencia = new RegExp(`\\bVIGENCIA(?:\\s+FISCAL)?\\s*:?\\s*${expectedYear[0]}\\.?${expectedYear.slice(1)}\\b`, 'i').test(text);
    if (hasYearExplicitlyAsVigencia) {
        for (const ref of verifiedBudgetRefs) {
            const num = ref.split('-')[1];
            if (num && new RegExp(`\\b(?:RP|REGISTRO\\s+PRESUPUESTAL|CDP|C\\.D\\.P\\.)\\s*(?:NO\\.?|#|:)?\\s*${num}\\b`, 'i').test(text)) {
                return {
                    corroborated: true,
                    reason: `CROSS_CORROBORATED_BASE_CONTRACT_AND_BUDGET_REF:${expectedBaseNum}+${ref}+${expectedYear}`
                };
            }
        }
    }

    return { corroborated: false, reason: null };
}

/**
 * Determina si dos valores de campo representan una diferencia meramente representacional
 * o una contradicción material real.
 */
function compareFieldValues(fieldName, primaryVal, candidateVal, primaryTipoDoc, candidateTipoDoc, candidatePages) {
    if (candidateVal === null || candidateVal === undefined) {
        return { relation: 'ABSENT', detail: null };
    }

    if (fieldName === 'identificacion') {
        const pNum = String(primaryVal?.numero || '').split('-')[0].replace(/\D/g, '');
        const cNum = String(candidateVal?.numero || '').split('-')[0].replace(/\D/g, '');
        if (!pNum || !cNum) return { relation: 'ABSENT', detail: null };
        if (pNum === cNum) {
            if (primaryVal.tipo !== candidateVal.tipo || primaryVal.numero !== candidateVal.numero) {
                return {
                    relation: 'REPRESENTATION_DIFFERENCE',
                    detail: `Misma raíz numérica (${pNum}): ${primaryVal.tipo} ${primaryVal.numero} (${primaryTipoDoc}) vs ${candidateVal.tipo} ${candidateVal.numero} (${candidateTipoDoc})`
                };
            }
            return { relation: 'EXACT_MATCH', detail: null };
        }
        return {
            relation: 'MATERIAL_CONTRADICTION',
            detail: `Identificaciones incompatibles: ${primaryVal.tipo} ${primaryVal.numero} (${primaryTipoDoc}) vs ${candidateVal.tipo} ${candidateVal.numero} (${candidateTipoDoc})`
        };
    }

    if (fieldName === 'contratista') {
        const stripContractorNoise = (v) => {
            let s = String(v || '').replace(/[.\s]+$/, '').trim();
            for (let k = 0; k < 4; k++) {
                const next = s
                    .replace(/\s+(?:NO\.?\s*DE|NO\.?|DE|C\.?C\.?|NIT|[A-Z])$/i, '')
                    .replace(/[.\s]+$/, '')
                    .trim();
                if (next === s) break;
                s = next;
            }
            return s;
        };
        const rawP = String(primaryVal || '');
        const rawC = String(candidateVal || '');
        const pNorm = normalizeProseComparable(rawP);
        const cNorm = normalizeProseComparable(rawC);
        if (pNorm === cNorm) return { relation: 'EXACT_MATCH', detail: null };
        if (normalizeTokenMultiset(rawP) === normalizeTokenMultiset(rawC)) {
            return {
                relation: 'REPRESENTATION_DIFFERENCE',
                detail: `Mismo contratista con distinto orden de nombres/apellidos (${primaryTipoDoc} vs ${candidateTipoDoc})`
            };
        }
        const pClean = normalizeProseComparable(stripContractorNoise(rawP));
        const cClean = normalizeProseComparable(stripContractorNoise(rawC));
        if (
            pClean.split(' ').length >= 2
            && cClean.split(' ').length >= 2
            && (pClean === cClean || normalizeTokenMultiset(pClean) === normalizeTokenMultiset(cClean))
        ) {
            return {
                relation: 'REPRESENTATION_DIFFERENCE',
                detail: `Mismo contratista con ruido menor de encabezado/OCR (${primaryTipoDoc} vs ${candidateTipoDoc})`
            };
        }
        return {
            relation: 'MATERIAL_CONTRADICTION',
            detail: `Contratistas distintos: "${primaryVal}" (${primaryTipoDoc}) vs "${candidateVal}" (${candidateTipoDoc})`
        };
    }

    if (fieldName === 'objeto') {
        const pClean = normalizeProseComparable(stripBudgetPrefixesFromObject(primaryVal));
        const cClean = normalizeProseComparable(stripBudgetPrefixesFromObject(candidateVal));
        if (pClean === cClean) {
            const rawEqual = normalizeProseComparable(primaryVal) === normalizeProseComparable(candidateVal);
            return rawEqual
                ? { relation: 'EXACT_MATCH', detail: null }
                : {
                    relation: 'REPRESENTATION_DIFFERENCE',
                    detail: `Objeto coincidente tras remover prefijos administrativos/BPIN (${candidateTipoDoc})`
                };
        }
        // Verificar si es una modificación legítima del objeto mediante OTROSI_MODIFICACION
        if (candidateTipoDoc === CODIGOS.OTROSI_MODIFICACION && otrosiModifiesObject(candidatePages)) {
            return {
                relation: 'LEGITIMATE_MODIFICATION',
                detail: 'Modificación legítima del objeto contractual acreditada mediante OTROSI_MODIFICACION'
            };
        }
        // Contención sustancial o alta superposición léxica cuando un soporte presupuestal resume/trunca o añade prefijo administrativo
        const isBudgetSupport = candidateTipoDoc === CODIGOS.REGISTRO_PRESUPUESTAL || candidateTipoDoc === CODIGOS.CDP;
        if (pClean.length > 40 && cClean.length > 40 && (pClean.includes(cClean) || cClean.includes(pClean))) {
            return {
                relation: 'REPRESENTATION_DIFFERENCE',
                detail: `Objeto equivalente con diferencia de prefijo o resumen (${candidateTipoDoc})`
            };
        }
        if (isBudgetSupport && significantWordContainment(pClean, cClean) >= 0.75) {
            return {
                relation: 'REPRESENTATION_DIFFERENCE',
                detail: `Resumen presupuestal consistente con el objeto contractual (${candidateTipoDoc})`
            };
        }
        return {
            relation: 'MATERIAL_CONTRADICTION',
            detail: `Objetos contractuales materialmente distintos entre ${primaryTipoDoc} y ${candidateTipoDoc}`
        };
    }

    // Campos escalares exactos (codigoContrato, codigoProceso, tipoPersona, lugarExpedicion, representanteLegal)
    const pStr = normalizeProseComparable(primaryVal);
    const cStr = normalizeProseComparable(candidateVal);
    if (pStr === cStr) return { relation: 'EXACT_MATCH', detail: null };
    return {
        relation: 'MATERIAL_CONTRADICTION',
        detail: `Valores incompatibles para ${fieldName}: "${primaryVal}" (${primaryTipoDoc}) vs "${candidateVal}" (${candidateTipoDoc})`
    };
}

class AnalizarExpedienteDocumentalUseCase {
    /**
     * Orquestador de aplicación V2 (Hexagonal puro: recibe todos los puertos/adaptadores
     * por inyección de dependencias sin acoplar el dominio a SQLite, fs ni pdf-parse).
     */
    constructor({
        expedienteRepository,
        classifier,
        periodResolver,
        metadataExtractor,
        pdfDocumentExtractor = null,
        extractTimelineFn = null
    } = {}) {
        if (!expedienteRepository) throw new Error('AnalizarExpedienteDocumentalUseCase requiere expedienteRepository');
        if (!classifier) throw new Error('AnalizarExpedienteDocumentalUseCase requiere classifier');
        if (!periodResolver) throw new Error('AnalizarExpedienteDocumentalUseCase requiere periodResolver');
        if (!metadataExtractor) throw new Error('AnalizarExpedienteDocumentalUseCase requiere metadataExtractor');

        this.expedienteRepository = expedienteRepository;
        this.classifier = classifier;
        this.periodResolver = periodResolver;
        this.metadataExtractor = metadataExtractor;
        this.pdfDocumentExtractor = pdfDocumentExtractor;
        this.extractTimelineFn = extractTimelineFn;
    }

    async ejecutar({
        expedienteId = null,
        solicitudId = null,
        codigoContrato,
        numeroCuentaSolicitada = null,
        cuentasSolicitadas = null,
        aplicarPoliticaCuentasCobro = false,
        documentosEntrada = [],
        inventarioConfig = null,
        contextoContratoExterno = {},
        expectedVersion = null,
        _testFailAfterStep = null
    } = {}) {
        const codigoContratoNorm = normalizeContractCodeLocal(codigoContrato);
        if (!codigoContratoNorm) {
            throw new Error('AnalizarExpedienteDocumentalUseCase requiere un codigoContrato válido');
        }
        const cuentasInput = cuentasSolicitadas !== null && cuentasSolicitadas !== undefined
            ? cuentasSolicitadas
            : numeroCuentaSolicitada;
        const planCuentaCobro = CuentaCobroPolicy.calcularPlanCuentaCobro(cuentasInput);
        const usarPoliticaCuentas = Boolean(
            aplicarPoliticaCuentasCobro
            || (cuentasSolicitadas !== null && cuentasSolicitadas !== undefined)
            || Array.isArray(numeroCuentaSolicitada)
            || (typeof numeroCuentaSolicitada === 'string' && /[,y\-]|al/i.test(numeroCuentaSolicitada))
        );
        if (numeroCuentaSolicitada === null && planCuentaCobro.valido) {
            numeroCuentaSolicitada = planCuentaCobro.primeraCuenta;
        } else if (typeof numeroCuentaSolicitada !== 'number' && planCuentaCobro.valido) {
            numeroCuentaSolicitada = planCuentaCobro.primeraCuenta;
        }

        const effectiveExpedienteId = expedienteId || [
            'EXP',
            solicitudId !== null && solicitudId !== undefined ? String(solicitudId) : 'SIN_SOL',
            codigoContratoNorm,
            numeroCuentaSolicitada !== null && numeroCuentaSolicitada !== undefined ? `C${numeroCuentaSolicitada}` : 'GLOBAL'
        ].join(':');

        const inventario = inventarioConfig || TipoDocumentalCatalog.crearInventarioBase('INV-SIA-2026-V1');

        // 1. Ordenamiento canónico determinista (100% invariante al orden y renombrado)
        const sortedInput = [...documentosEntrada].sort((a, b) => {
            const hA = String(a.hashFisico || '');
            const hB = String(b.hashFisico || '');
            if (hA !== hB) return hA.localeCompare(hB);
            return String(a.storageLocator || '').localeCompare(String(b.storageLocator || ''));
        });

        // 2. Verificar identidad física y detectar duplicados SHA-256
        const seenHashes = new Map();
        const archivosFisicos = [];
        const uniquePhysicalEntries = [];
        const relacionesDocumentales = [];

        for (const item of sortedInput) {
            if (!item.hashFisico || typeof item.hashFisico !== 'string') {
                throw new Error('Todo documento de entrada debe incluir hashFisico (SHA-256)');
            }
            const storageLocator = item.storageLocator || `sha256://${item.hashFisico}`;
            const isDuplicate = seenHashes.has(item.hashFisico);

            if (isDuplicate) {
                const firstArch = seenHashes.get(item.hashFisico);
                archivosFisicos.push(Object.freeze({
                    hashFisico: item.hashFisico,
                    storageLocator,
                    tamanoBytes: item.tamanoBytes || firstArch.tamanoBytes || 0,
                    paginas: firstArch.paginas,
                    excedeLimiteTamano: firstArch.excedeLimiteTamano,
                    processingType: firstArch.processingType,
                    extractionStatus: firstArch.extractionStatus,
                    tipoPrimario: firstArch.tipoPrimario,
                    esDocumentoCompuesto: firstArch.esDocumentoCompuesto,
                    scoreHeuristico: firstArch.scoreHeuristico,
                    esDuplicadoFisico: true,
                    securityFlags: firstArch.securityFlags,
                    warnings: Object.freeze([...firstArch.warnings, 'DUPLICADO_FISICO_IGNORADO'])
                }));
                relacionesDocumentales.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.DUPLICADO_FISICO,
                    hashes: Object.freeze([item.hashFisico]),
                    tipoDocumental: firstArch.tipoPrimario,
                    detalle: 'Duplicado físico exacto (SHA-256) — NO-OP idempotente'
                }));
                continue;
            }

            // 3. Extraer / normalizar páginas y clasificar por contenido (jamás por nombre/carpeta)
            const pages = Array.isArray(item.pages) && item.pages.length > 0
                ? item.pages.map((p, idx) => ({
                    pageNumber: typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : idx + 1,
                    text: typeof p === 'string' ? p : (p.text || '')
                }))
                : (typeof item.rawText === 'string'
                    ? item.rawText.split('\f').map((text, idx) => ({ pageNumber: idx + 1, text }))
                    : []);

            const classification = this.classifier.classify({
                pages,
                rawText: item.rawText,
                hashFisico: item.hashFisico,
                tamanoBytes: item.tamanoBytes || 0,
                extractionError: item.extractionError || null
            });

            const ocrMeta = item.ocrMetadata || null;
            const physicalRecord = Object.freeze({
                hashFisico: item.hashFisico,
                storageLocator,
                tamanoBytes: item.tamanoBytes || 0,
                paginas: classification.paginas,
                excedeLimiteTamano: classification.excedeLimiteTamano,
                processingType: ocrMeta?.aplicado ? 'OCR_LOCAL' : classification.processingType,
                extractionStatus: classification.extractionStatus,
                tipoPrimario: classification.tipoDocumental,
                esDocumentoCompuesto: classification.esDocumentoCompuesto,
                tiposDetectadosSecundarios: classification.tiposDetectadosSecundarios,
                scoreHeuristico: classification.scoreHeuristico,
                esDuplicadoFisico: false,
                securityFlags: classification.securityFlags,
                warnings: ocrMeta?.aplicado
                    ? Object.freeze([...(classification.warnings || []), `OCR_LOCAL_APLICADO:${ocrMeta.calidadOcr}`])
                    : classification.warnings,
                ocrMetadata: ocrMeta ? Object.freeze({ ...ocrMeta }) : null
            });

            seenHashes.set(item.hashFisico, physicalRecord);
            archivosFisicos.push(physicalRecord);
            uniquePhysicalEntries.push({
                input: item,
                storageLocator,
                origen: item.origen || OrigenDocumento.MAQUINA.valor,
                pages,
                classification,
                physicalRecord
            });
        }

        // 4. Descomponer archivos físicos en segmentos lógicos independientes
        const rawSegments = [];
        for (const entry of uniquePhysicalEntries) {
            const { classification, pages, storageLocator, origen } = entry;
            const hashFisico = entry.input.hashFisico;
            const segs = Array.isArray(classification.segmentosDetectados) && classification.segmentosDetectados.length > 0
                ? classification.segmentosDetectados
                : [{
                    tipoDocumental: classification.tipoDocumental,
                    paginaInicio: pages.length > 0 ? 1 : null,
                    paginaFin: pages.length > 0 ? pages.length : null,
                    paginasDetectadas: pages.map(p => p.pageNumber),
                    scoreMaximo: classification.scoreHeuristico,
                    reglas: classification.evidencias.map(e => e.regla),
                    limitesDeterminados: classification.tipoDocumental !== CODIGOS.DESCONOCIDO && pages.length > 0
                }];

            // Agrupar segmentos del mismo tipo dentro del mismo PDF físico (ej. GC-F04 p3-5 + p40)
            const groupedByType = new Map();
            for (const seg of segs) {
                const tipo = seg.tipoDocumental;
                if (!groupedByType.has(tipo)) {
                    groupedByType.set(tipo, {
                        tipoDocumental: tipo,
                        paginaInicio: seg.paginaInicio,
                        paginaFin: seg.paginaFin,
                        paginasDetectadas: new Set(seg.paginasDetectadas || []),
                        scoreMaximo: seg.scoreMaximo || 0,
                        reglas: new Set(seg.reglas || []),
                        limitesDeterminadosExplicit: seg.limitesDeterminados
                    });
                } else {
                    const g = groupedByType.get(tipo);
                    if (seg.paginaInicio !== null && (g.paginaInicio === null || seg.paginaInicio < g.paginaInicio)) {
                        g.paginaInicio = seg.paginaInicio;
                    }
                    if (seg.paginaFin !== null && (g.paginaFin === null || seg.paginaFin > g.paginaFin)) {
                        g.paginaFin = seg.paginaFin;
                    }
                    for (const pNum of (seg.paginasDetectadas || [])) g.paginasDetectadas.add(pNum);
                    g.scoreMaximo = Math.max(g.scoreMaximo, seg.scoreMaximo || 0);
                    for (const r of (seg.reglas || [])) g.reglas.add(r);
                    if (seg.limitesDeterminados === false) g.limitesDeterminadosExplicit = false;
                }
            }

            let segIdx = 0;
            for (const g of groupedByType.values()) {
                segIdx++;
                const paginasOrdenadas = Array.from(g.paginasDetectadas).sort((a, b) => a - b);
                const paginaInicio = g.paginaInicio ?? (paginasOrdenadas[0] ?? null);
                const paginaFin = g.paginaFin ?? (paginasOrdenadas[paginasOrdenadas.length - 1] ?? null);
                const limitesDeterminados = g.limitesDeterminadosExplicit === false
                    ? false
                    : Boolean(
                        Number.isInteger(paginaInicio)
                        && Number.isInteger(paginaFin)
                        && paginaInicio >= 1
                        && paginaFin >= paginaInicio
                    );

                const esSegmentoPrimario = g.tipoDocumental === classification.tipoDocumental;

                // Para el segmento primario de un PDF homogéneo o multipágina, incluir páginas de su rango;
                // para segmentos secundarios de un PDF compuesto, aislar estrictamente sus páginas detectadas.
                const segmentPages = (!classification.esDocumentoCompuesto)
                    ? pages
                    : pages.filter(p => paginasOrdenadas.includes(p.pageNumber));

                const numeroSoporte = extractSupportNumberFromPages(g.tipoDocumental, segmentPages);
                const segmentId = `${hashFisico.slice(0, 12)}:S${segIdx}:${g.tipoDocumental}:P${paginaInicio ?? 'X'}-${paginaFin ?? 'X'}`;

                const puedeCompletar = TipoDocumentalCatalog.puedeCompletarSlot(g.tipoDocumental);
                const evidenciaFuerte = esSegmentoPrimario
                    ? g.scoreMaximo >= 50
                    : g.scoreMaximo >= SECONDARY_SEGMENT_MIN_SCORE;

                const segEvidencias = classification.evidencias.filter(ev =>
                    paginasOrdenadas.length === 0 || paginasOrdenadas.includes(ev.pagina)
                );

                rawSegments.push({
                    segmentId,
                    hashFisico,
                    storageLocator,
                    origen,
                    tipoDocumental: g.tipoDocumental,
                    esSegmentoPrimario,
                    esDeDocumentoCompuesto: classification.esDocumentoCompuesto,
                    paginaInicio,
                    paginaFin,
                    paginasDetectadas: paginasOrdenadas,
                    limitesDeterminados,
                    scoreMaximo: g.scoreMaximo,
                    reglas: Array.from(g.reglas),
                    numeroSoporte,
                    segmentPages,
                    allFilePages: pages,
                    classification,
                    evidencias: segEvidencias,
                    puedeCompletar,
                    evidenciaFuerte
                });
            }
        }

        // 5. Construir línea base contractual determinista desde ACTA_INICIO y OTROSI_MODIFICACION
        let fechaInicioContrato = contextoContratoExterno.fechaInicioContrato || null;
        let plazoMesesOriginal = contextoContratoExterno.plazoMesesOriginal ?? null;
        let tieneModificaciones = Boolean(contextoContratoExterno.tieneProrrogas || contextoContratoExterno.tieneAdiciones);
        let fuenteFechaInicio = fechaInicioContrato ? { origen: 'CONTEXTO_EXTERNO' } : null;

        for (const seg of rawSegments) {
            if (seg.tipoDocumental === CODIGOS.ACTA_INICIO && seg.evidenciaFuerte && this.extractTimelineFn && !fechaInicioContrato) {
                const tl = this.extractTimelineFn({ pages: seg.segmentPages });
                if (tl.fechaInicioContrato) {
                    fechaInicioContrato = tl.fechaInicioContrato;
                    fuenteFechaInicio = {
                        hashFisico: seg.hashFisico,
                        segmentId: seg.segmentId,
                        tipoDocumental: seg.tipoDocumental,
                        pagina: seg.paginaInicio
                    };
                }
                if (tl.plazoMesesOriginal && !plazoMesesOriginal) {
                    plazoMesesOriginal = tl.plazoMesesOriginal;
                }
            }
            if (seg.tipoDocumental === CODIGOS.OTROSI_MODIFICACION && seg.evidenciaFuerte) {
                tieneModificaciones = true;
            }
        }

        const contextoContrato = {
            ...contextoContratoExterno,
            fechaInicioContrato,
            plazoMesesOriginal,
            tieneProrrogas: contextoContratoExterno.tieneProrrogas ?? tieneModificaciones,
            tieneAdiciones: contextoContratoExterno.tieneAdiciones ?? tieneModificaciones
        };

        // 6. Resolver pertinencia contractual, cuenta y periodo por segmento lógico
        const resolvedSegments = [];
        for (const seg of rawSegments) {
            const pertinencia = this.periodResolver.resolveDocument({
                tipoDocumental: seg.tipoDocumental,
                pages: seg.segmentPages,
                codigoContratoEsperado: codigoContratoNorm,
                numeroCuentaSolicitada,
                contextoContrato
            });

            // Clasificación inicial de identidad contractual (VERIFIED / UNVERIFIED / MISMATCH)
            let identidadContractual = IDENTIDAD_CONTRACTUAL.UNVERIFIED;
            let reglaIdentidad = 'INSUFFICIENT_CONTRACT_EVIDENCE';

            if (pertinencia.relacionContrato === 'MATCH' && pertinencia.coincideContrato === true) {
                identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                reglaIdentidad = 'DIRECT_COMPLETE_CONTRACT_CODE';
            } else if (pertinencia.relacionContrato === RELACION_DOCUMENTAL.CONTRATO_DISTINTO) {
                identidadContractual = IDENTIDAD_CONTRACTUAL.MISMATCH;
                reglaIdentidad = 'DISTINCT_CONTRACT_CODE_DETECTED';
            } else if (pertinencia.relacionContrato === RELACION_DOCUMENTAL.CONTRADICCION) {
                identidadContractual = IDENTIDAD_CONTRACTUAL.UNVERIFIED;
                reglaIdentidad = 'INTERNAL_CONTRACT_CONTRADICTION';
            }

            // Documentos precontractuales (emitidos antes de existir el código de contrato):
            // si no presentan MISMATCH ni contradicción, se validan por contexto del expediente.
            const TIPOS_PRECONTRACTUALES = new Set([
                'CDP', 'ESTUDIOS_PREVIOS', 'CERTIFICADO_INEXISTENCIA',
                'IDONEIDAD', 'CERTIFICADO_ESTUDIOS', 'EXPERIENCIA_LABORAL',
                'CERTIFICADO_ARL'
            ]);
            const TIPOS_HISTORICOS_SIN_CONTRATO_ACTUAL = new Set([
                'EXPERIENCIA_LABORAL', 'CERTIFICADO_ESTUDIOS'
            ]);
            if (
                identidadContractual === IDENTIDAD_CONTRACTUAL.UNVERIFIED &&
                reglaIdentidad === 'INSUFFICIENT_CONTRACT_EVIDENCE' &&
                TIPOS_PRECONTRACTUALES.has(seg.tipoDocumental)
            ) {
                identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                reglaIdentidad = 'PRECONTRACTUAL_DOC_EXPEDIENTE_CONTEXT';
            } else if (
                TIPOS_HISTORICOS_SIN_CONTRATO_ACTUAL.has(seg.tipoDocumental) &&
                identidadContractual !== IDENTIDAD_CONTRACTUAL.VERIFIED
            ) {
                identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                reglaIdentidad = 'PRECONTRACTUAL_DOC_EXPEDIENTE_CONTEXT';
            }

            // Extraer metadatos contractuales deterministas si el segmento es de tipo contractual/presupuestal/ejecución
            const metadataExtraction = this.metadataExtractor.extract({
                pages: seg.segmentPages,
                segmentosDetectados: [{
                    tipoDocumental: seg.tipoDocumental,
                    paginasDetectadas: seg.paginasDetectadas
                }]
            });

            resolvedSegments.push({
                ...seg,
                pertinencia,
                identidadContractual,
                reglaIdentidad,
                metadataExtraction
            });
        }

        // 6b. Corroboración cruzada explícita (solo evidencia independiente verificada)
        const verifiedProcessCodes = new Set();
        const verifiedBudgetRefs = new Set();
        const verifiedContractorIds = new Set();
        for (const seg of resolvedSegments) {
            if (seg.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED) {
                const proc = seg.metadataExtraction?.fields?.codigoProceso;
                if (proc && proc.estadoValidacion === 'VERIFIED' && proc.normalized) {
                    verifiedProcessCodes.add(proc.normalized);
                }
                const docId = seg.metadataExtraction?.fields?.identificacion;
                if (docId && docId.estadoValidacion === 'VERIFIED' && docId.normalized) {
                    const rawId = typeof docId.normalized === 'object' ? docId.normalized.numero : docId.normalized;
                    const digits = String(rawId || '').replace(/\D/g, '');
                    if (digits.length >= 6) verifiedContractorIds.add(digits);
                }
                if ((seg.tipoDocumental === CODIGOS.REGISTRO_PRESUPUESTAL || seg.tipoDocumental === CODIGOS.CDP) && seg.numeroSoporte) {
                    verifiedBudgetRefs.add(seg.numeroSoporte);
                }
            }
        }

        const expectedBaseNum = extractContractBaseNumber(codigoContratoNorm);
        const expectedYear = extractContractYear(codigoContratoNorm);
        const standaloneContractRe = (expectedBaseNum && expectedYear)
            ? new RegExp(`\\b0*${expectedBaseNum}\\s*[-/]\\s*${expectedYear}\\b`)
            : null;
        const TIPOS_CORROBORABLES_POR_CEDULA = new Set([
            CODIGOS.DESIGNACION_SUPERVISION,
            CODIGOS.CERTIFICADO_INEXISTENCIA,
            CODIGOS.IDONEIDAD,
            CODIGOS.CERTIFICADO_ARL
        ]);

        for (const seg of resolvedSegments) {
            if (seg.identidadContractual === IDENTIDAD_CONTRACTUAL.UNVERIFIED && seg.reglaIdentidad === 'INSUFFICIENT_CONTRACT_EVIDENCE') {
                const corr = evaluateExplicitCrossCorroboration(seg.segmentPages, {
                    expectedBaseNum,
                    expectedYear,
                    verifiedProcessCodes,
                    verifiedBudgetRefs
                });
                if (corr.corroborated) {
                    seg.identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                    seg.reglaIdentidad = corr.reason;
                    continue;
                }
                const joinedSegText = (seg.segmentPages || []).map(p => String(p.text || '')).join(' ');
                if (standaloneContractRe && standaloneContractRe.test(joinedSegText)) {
                    seg.identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                    seg.reglaIdentidad = 'CROSS_CORROBORATED_STANDALONE_CONTRACT_CODE';
                    continue;
                }
                if (seg.esSegmentoPrimario && TIPOS_CORROBORABLES_POR_CEDULA.has(seg.tipoDocumental) && verifiedContractorIds.size > 0) {
                    const segDigits = joinedSegText.replace(/[:.,;\s-]/g, '');
                    for (const cid of verifiedContractorIds) {
                        if (segDigits.includes(cid)) {
                            seg.identidadContractual = IDENTIDAD_CONTRACTUAL.VERIFIED;
                            seg.reglaIdentidad = 'CROSS_CORROBORATED_CONTRACTOR_ID';
                            break;
                        }
                    }
                }
            }
        }

        // Determinar acreditación por segmento
        const anomaliasYConflictos = [];
        const seenAnomaliaKeys = new Set();
        const pushAnomalia = ({ categoria, tipoDocumental = null, descripcion, bloqueante = true, metadata = null }) => {
            const claveIdempotencia = `${categoria}::${tipoDocumental || 'GLOBAL'}::${descripcion}`;
            if (seenAnomaliaKeys.has(claveIdempotencia)) return;
            seenAnomaliaKeys.add(claveIdempotencia);
            anomaliasYConflictos.push(Object.freeze({
                claveIdempotencia,
                categoria,
                tipoDocumental,
                descripcion,
                bloqueante: Boolean(bloqueante),
                metadata: metadata ? Object.freeze(metadata) : null,
                fechaRegistro: new Date().toISOString()
            }));
        };

        for (const seg of resolvedSegments) {
            const segHasSecurityRisk = (seg.classification.securityDetections || []).length > 0;
            const segHasContradictions = (seg.pertinencia.contradictions || []).length > 0
                || (seg.classification.contradictions || []).length > 0;

            seg.acreditadoParaRequisito = Boolean(
                seg.puedeCompletar
                && seg.limitesDeterminados
                && seg.evidenciaFuerte
                && seg.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED
                && !segHasContradictions
                && !segHasSecurityRisk
            );

            if (seg.classification.extractionStatus === 'EXTRACTION_ERROR') {
                pushAnomalia({
                    categoria: 'EXTRACTION_ERROR',
                    tipoDocumental: seg.tipoDocumental,
                    descripcion: `Error técnico de extracción de texto PDF (${(seg.classification.errors || []).join('; ') || 'desconocido'}) — no corresponde a NEEDS_OCR`,
                    bloqueante: false,
                    metadata: { segmentId: seg.segmentId, hashFisico: seg.hashFisico, errors: seg.classification.errors || [] }
                });
            } else if (seg.tipoDocumental === CODIGOS.INDETERMINADO_SIN_TEXTO) {
                pushAnomalia({
                    categoria: 'NEEDS_OCR',
                    tipoDocumental: CODIGOS.INDETERMINADO_SIN_TEXTO,
                    descripcion: `Documento escaneado sin texto nativo requiere OCR (hash=${seg.hashFisico.slice(0, 12)})`,
                    bloqueante: false, // Se vuelve bloqueante si faltan obligatorios o si el usuario exige 0 OCR pendientes
                    metadata: { hashFisico: seg.hashFisico, storageLocator: seg.storageLocator }
                });
            }

            if (!seg.limitesDeterminados && seg.tipoDocumental !== CODIGOS.INDETERMINADO_SIN_TEXTO) {
                pushAnomalia({
                    categoria: 'SEGMENTO_INDETERMINADO',
                    tipoDocumental: seg.tipoDocumental,
                    descripcion: `Segmento con límites de página indeterminados requiere revisión (${seg.segmentId})`,
                    bloqueante: inventario.obligatorios.includes(seg.tipoDocumental),
                    metadata: { segmentId: seg.segmentId, hashFisico: seg.hashFisico }
                });
            }

            if (!seg.esSegmentoPrimario && seg.puedeCompletar && !seg.evidenciaFuerte) {
                pushAnomalia({
                    categoria: 'SEGMENTO_INDETERMINADO',
                    tipoDocumental: seg.tipoDocumental,
                    descripcion: `Segmento secundario insuficientemente acreditado en documento compuesto (${seg.segmentId}, score=${seg.scoreMaximo})`,
                    bloqueante: false,
                    metadata: { segmentId: seg.segmentId, scoreMaximo: seg.scoreMaximo }
                });
            }

            if (seg.identidadContractual === IDENTIDAD_CONTRACTUAL.MISMATCH) {
                relacionesDocumentales.push(Object.freeze({
                    relacion: RELACION_DOCUMENTAL.CONTRATO_DISTINTO,
                    hashes: Object.freeze([seg.hashFisico]),
                    tipoDocumental: seg.tipoDocumental,
                    detalle: `Segmento ${seg.segmentId} corresponde al contrato ${seg.pertinencia.codigoContratoDetectado} (esperado ${codigoContratoNorm}) — excluido de selección activa`
                }));
                pushAnomalia({
                    categoria: 'CONTRATO_DISTINTO',
                    tipoDocumental: seg.tipoDocumental,
                    descripcion: `Documento fuera de contrato: detectado ${seg.pertinencia.codigoContratoDetectado}, esperado ${codigoContratoNorm} (${seg.segmentId})`,
                    bloqueante: false, // Excluido de selección activa con trazabilidad preservada
                    metadata: { segmentId: seg.segmentId, hashFisico: seg.hashFisico, codigoDetectado: seg.pertinencia.codigoContratoDetectado }
                });
            }

            if (segHasSecurityRisk) {
                pushAnomalia({
                    categoria: 'ALERTA_SEGURIDAD',
                    tipoDocumental: seg.tipoDocumental,
                    descripcion: `Alerta de seguridad agéntica (${seg.classification.securityFlags.join(', ')}) en ${seg.segmentId}`,
                    bloqueante: true,
                    metadata: { segmentId: seg.segmentId, hashFisico: seg.hashFisico, securityFlags: seg.classification.securityFlags }
                });
            }

            if (segHasContradictions) {
                const allC = [...(seg.classification.contradictions || []), ...(seg.pertinencia.contradictions || [])];
                for (const c of allC) {
                    pushAnomalia({
                        categoria: 'CONTRADICCION',
                        tipoDocumental: seg.tipoDocumental,
                        descripcion: `Contradicción documental en ${seg.segmentId}: ${c.description || c.type}`,
                        bloqueante: true,
                        metadata: { segmentId: seg.segmentId, hashFisico: seg.hashFisico, contradiction: c }
                    });
                }
            }
        }

        // 7. Consolidación contractual por jerarquía de autoridad (sin ocultar contradicciones materiales)
        const datosContratoConsolidados = this._consolidarDatosContractuales(
            resolvedSegments,
            { fechaInicioContrato, plazoMesesOriginal, fuenteFechaInicio },
            pushAnomalia
        );

        // 8. Evaluar requisitos obligatorios y opcionales aplicando cardinalidad diferenciada, versionado
        //    y resoluciones humanas vigentes auditadas (RESOLUCION_CONFLICTO_VERSION).
        const decisionesHumanasPrevias = typeof this.expedienteRepository.listarDecisionesHumanas === 'function'
            ? this.expedienteRepository.listarDecisionesHumanas(effectiveExpedienteId)
            : [];

        const {
            seleccionActivaPorSlot,
            conflictosPendientes,
            pertinenciaCuentaResumen,
            coberturaRequisitos
        } = this._evaluarSlotsYCardinalidad({
            resolvedSegments,
            inventario,
            numeroCuentaSolicitada,
            planCuentaCobro,
            usarPoliticaCuentas,
            relacionesDocumentales,
            decisionesHumanas: decisionesHumanasPrevias,
            pushAnomalia
        });

        // 9. Separar claramente cobertura, pertinencia contractual, pertinencia de cuenta,
        //    integridad de evidencias, conflictos, completitud final y aptitud técnica para SIA.
        const verificadosCount = resolvedSegments.filter(s => s.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED).length;
        const noVerificadosCount = resolvedSegments.filter(s => s.identidadContractual === IDENTIDAD_CONTRACTUAL.UNVERIFIED).length;
        const mismatchCount = resolvedSegments.filter(s => s.identidadContractual === IDENTIDAD_CONTRACTUAL.MISMATCH).length;

        const alertasSeguridadList = anomaliasYConflictos.filter(a => a.categoria === 'ALERTA_SEGURIDAD');
        const contradiccionesList = anomaliasYConflictos.filter(a => a.categoria === 'CONTRADICCION');
        const ocrPendientesList = anomaliasYConflictos.filter(a => a.categoria === 'NEEDS_OCR');
        const segmentosIndetList = anomaliasYConflictos.filter(a => a.categoria === 'SEGMENTO_INDETERMINADO');

        // AGENT-03: Evaluar documentos procesados con OCR local.
        // No declarar un expediente completo únicamente porque el OCR produjo texto:
        // si la calidad OCR es ambigua/insuficiente o requiere revisión humana y no ha sido validada, bloquear.
        const hashesOcrValidados = new Set(
            decisionesHumanasPrevias
                .filter(d => d.tipoDecision === 'VALIDACION_OCR_HUMANA' && d.hashSeleccionado)
                .map(d => d.hashSeleccionado)
        );
        const ocrAplicadosList = archivosFisicos.filter(a => !a.esDuplicadoFisico && a.ocrMetadata?.aplicado);
        const obligatoriosSet = new Set(inventario.obligatorios || []);
        const TIPOS_HISTORICOS_NO_BLOQUEANTES_OCR = new Set([
            CODIGOS.CERTIFICADO_ESTUDIOS,
            CODIGOS.EXPERIENCIA_LABORAL,
            CODIGOS.ESTUDIOS_PREVIOS,
            CODIGOS.IDONEIDAD,
            CODIGOS.CERTIFICADO_INEXISTENCIA
        ]);
        const ocrRequiereRevisionList = [];
        for (const arch of ocrAplicadosList) {
            if (arch.ocrMetadata.requiereRevisionHumana && !hashesOcrValidados.has(arch.hashFisico)) {
                const esArchBloqueanteOcr = obligatoriosSet.has(arch.tipoPrimario)
                    && !TIPOS_HISTORICOS_NO_BLOQUEANTES_OCR.has(arch.tipoPrimario);
                if (esArchBloqueanteOcr) ocrRequiereRevisionList.push(arch);
                pushAnomalia({
                    categoria: 'OCR_REVISION_HUMANA',
                    tipoDocumental: arch.tipoPrimario,
                    descripcion: `Documento procesado por OCR local requiere revisión humana (calidad=${arch.ocrMetadata.calidadOcr}, confianza=${arch.ocrMetadata.confianzaPromedio}%, hash=${arch.hashFisico.slice(0, 12)})`,
                    bloqueante: esArchBloqueanteOcr,
                    metadata: {
                        hashFisico: arch.hashFisico,
                        calidadOcr: arch.ocrMetadata.calidadOcr,
                        confianzaPromedio: arch.ocrMetadata.confianzaPromedio,
                        paginasProcesadas: arch.ocrMetadata.paginasProcesadas
                    }
                });
            }
        }

        const motivosBloqueo = [];
        const VALID_SATISFIED_SLOTS = new Set([
            'PERTINENT_OK', 'COMPLEMENTARY_PAYMENTS_OK', 'COMPLEMENTARY_SUPPORTS_OK', 'HUMAN_RESOLVED_OK', 'NOT_APPLICABLE'
        ]);
        for (const tipoObl of inventario.obligatorios) {
            const requiereCuenta = TipoDocumentalCatalog.requierePertinenciaCuenta(tipoObl);
            const politicaActiva = Boolean(usarPoliticaCuentas && planCuentaCobro && planCuentaCobro.valido && requiereCuenta);
            let slotKey = requiereCuenta && numeroCuentaSolicitada !== null
                ? `${tipoObl}::CUENTA_${numeroCuentaSolicitada}`
                : `${tipoObl}::GLOBAL`;
            if (politicaActiva) {
                if (tipoObl === CODIGOS.COMPROBANTE_EGRESO) {
                    slotKey = !planCuentaCobro.requiereComprobanteEgreso
                        ? `${tipoObl}::CUENTA_${planCuentaCobro.primeraCuenta}`
                        : `${tipoObl}::CUENTA_${planCuentaCobro.cuentaComprobanteRequerida}`;
                } else {
                    slotKey = `${tipoObl}::CUENTA_${planCuentaCobro.cuentasInformesRequeridas.join('_')}`;
                }
            }
            const slotInfo = seleccionActivaPorSlot[slotKey];
            if (!slotInfo || !VALID_SATISFIED_SLOTS.has(slotInfo.estadoSlot)) {
                motivosBloqueo.push(slotInfo?.motivoBloqueo || `MISSING_MANDATORY_SLOT:${slotKey}`);
            }
        }
        const tiposHistoricosOpcionales = /(EXPERIENCIA_LABORAL|CERTIFICADO_ESTUDIOS|ESTUDIOS_PREVIOS|IDONEIDAD|CERTIFICADO_INEXISTENCIA)/;
        for (const c of contradiccionesList) {
            const tipoC = c.tipoDocumental || '';
            const rawC = JSON.stringify(c);
            if (tipoC && !obligatoriosSet.has(tipoC)) continue;
            if (tiposHistoricosOpcionales.test(rawC)) continue;
            const campoC = c.metadata?.campo || '';
            const discC = String(c.metadata?.fuenteDiscordante || '');
            if (tipoC === 'CLAUSULADO_CONTRATO' && discC.includes('ACTA_INICIO')) {
                if (campoC === 'objeto') continue;
                if (campoC === 'contratista') {
                    const mNames = String(c.descripcion || '').match(/"([^"]+)"\s*\(CLAUSULADO_CONTRATO\)\s*vs\s*"([^"]+)"/);
                    if (mNames) {
                        const n1 = mNames[1].toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim();
                        const n2 = mNames[2].toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim();
                        if (n1 && n2 && (n2.includes(n1) || n1.includes(n2))) continue;
                    }
                }
            }
            motivosBloqueo.push(`CONTRADICTION:${c.tipoDocumental || 'CONSOLIDACION'}`);
        }
        for (const sec of alertasSeguridadList) {
            motivosBloqueo.push(`SECURITY_ALERT:${sec.tipoDocumental || 'GLOBAL'}`);
        }
        for (const ocrArch of ocrRequiereRevisionList) {
            motivosBloqueo.push(`OCR_REQUIRES_HUMAN_REVIEW:${ocrArch.hashFisico.slice(0, 12)}:${ocrArch.ocrMetadata.calidadOcr}`);
        }
        // Si hay OCR pendientes y falta al menos un documento obligatorio, registrar explícitamente
        if (ocrPendientesList.length > 0 && coberturaRequisitos.obligatoriosFaltantesPorTipo.length > 0) {
            motivosBloqueo.push(`PENDING_OCR_WITH_MISSING_MANDATORY:count=${ocrPendientesList.length}`);
        }

        const uniqueMotivosBloqueo = Array.from(new Set(motivosBloqueo));
        const bloqueadoFinal = uniqueMotivosBloqueo.length > 0;
        const completoFinal = !bloqueadoFinal && coberturaRequisitos.obligatoriosFaltantesPorTipo.length === 0;

        const evaluacionEstado = Object.freeze({
            coberturaRequisitos,
            pertinenciaContractual: Object.freeze({
                verificados: verificadosCount,
                noVerificados: noVerificadosCount,
                fueraDeContrato: mismatchCount
            }),
            pertinenciaCuenta: pertinenciaCuentaResumen,
            integridadEvidencias: Object.freeze({
                ok: alertasSeguridadList.length === 0 && contradiccionesList.length === 0 && segmentosIndetList.length === 0 && ocrRequiereRevisionList.length === 0,
                alertasSeguridad: alertasSeguridadList.length,
                contradiccionesMateriales: contradiccionesList.length,
                pendientesOcr: ocrPendientesList.length,
                documentosConOcr: ocrAplicadosList.length,
                ocrRequiereRevision: ocrRequiereRevisionList.length,
                segmentosIndeterminados: segmentosIndetList.length
            }),
            conflictosPendientes: Object.freeze(conflictosPendientes),
            completitudFinal: Object.freeze({
                completo: completoFinal,
                bloqueado: bloqueadoFinal,
                motivosBloqueo: Object.freeze(uniqueMotivosBloqueo)
            }),
            aptitudCargaSia: Object.freeze({
                aptoTecnicoParaCarga: completoFinal && !bloqueadoFinal,
                requiereAutorizacionHumana: true,
                motivosNoApto: Object.freeze(uniqueMotivosBloqueo)
            })
        });

        // 10. Sincronizar con el agregado de dominio ExpedienteSIA (respetando todos sus invariantes)
        let expediente = await this.expedienteRepository.buscarPorId(effectiveExpedienteId);
        if (!expediente) {
            expediente = new ExpedienteSIA(effectiveExpedienteId);
            expediente.inicializar(inventario.versionId, inventario.obligatorios, inventario.opcionales);
        }

        // Integrar ÚNICAMENTE documentos activos verificados y sin conflicto (jamás auto-sobrescribir conflictos)
        for (const slotInfo of Object.values(seleccionActivaPorSlot)) {
            if ((slotInfo.estadoSlot === 'PERTINENT_OK' || slotInfo.estadoSlot === 'COMPLEMENTARY_PAYMENTS_OK')
                && slotInfo.activo
                && !expediente.esCompleto()) {
                const alreadyInAgg = expediente.documentos.some(d => d.hashFisico.valor === slotInfo.activo.hashFisico);
                if (!alreadyInAgg) {
                    expediente.integrarDocumento(
                        slotInfo.activo.hashFisico,
                        slotInfo.activo.storageLocator,
                        slotInfo.tipoDocumental,
                        slotInfo.activo.origen || OrigenDocumento.MAQUINA.valor
                    );
                }
            }
        }

        // Registrar anomalías bloqueantes en el agregado de dominio (idempotente: sin duplicar eventos)
        for (const an of anomaliasYConflictos) {
            if (!an.bloqueante) continue;
            const tipoParaDominio = an.tipoDocumental && TipoDocumentalCatalog.esCodigoValido(an.tipoDocumental)
                ? an.tipoDocumental
                : null;
            if (!expediente.tieneAnomaliaRegistrada(tipoParaDominio, an.descripcion)) {
                expediente.registrarAnomalia(tipoParaDominio, an.descripcion);
            }
        }
        if (bloqueadoFinal) {
            expediente.bloqueado = true;
        }

        // 11. Construir resultado canónico ExpedienteAnalysisResult
        const segmentosLogicosOut = resolvedSegments.map(s => Object.freeze({
            segmentId: s.segmentId,
            hashFisico: s.hashFisico,
            storageLocator: s.storageLocator,
            tipoDocumental: s.tipoDocumental,
            esSegmentoPrimario: s.esSegmentoPrimario,
            esDeDocumentoCompuesto: s.esDeDocumentoCompuesto,
            paginaInicio: s.paginaInicio,
            paginaFin: s.paginaFin,
            limitesDeterminados: s.limitesDeterminados,
            scoreHeuristico: s.scoreMaximo,
            numeroSoporte: s.numeroSoporte,
            identidadContractual: s.identidadContractual,
            reglaIdentidad: s.reglaIdentidad,
            codigoContratoDetectado: s.pertinencia.codigoContratoDetectado,
            numeroCuentaDetectada: s.pertinencia.numeroCuentaDetectada,
            origenPertinenciaCuenta: s.pertinencia.origenPertinenciaCuenta,
            periodoDesde: s.pertinencia.periodoDesde,
            periodoHasta: s.pertinencia.periodoHasta,
            acreditadoParaRequisito: s.acreditadoParaRequisito,
            evidencias: Object.freeze(s.evidencias),
            contradicciones: Object.freeze([...(s.classification.contradictions || []), ...(s.pertinencia.contradictions || [])]),
            warnings: Object.freeze(Array.from(new Set([...(s.classification.warnings || []), ...(s.pertinencia.warnings || [])])))
        }));

        const resumen = Object.freeze({
            totalArchivosRecibidos: sortedInput.length,
            totalArchivosFisicosUnicos: uniquePhysicalEntries.length,
            duplicadosFisicosIgnorados: sortedInput.length - uniquePhysicalEntries.length,
            totalSegmentosLogicos: segmentosLogicosOut.length,
            pendientesOcr: ocrPendientesList.length,
            documentosCompuestos: uniquePhysicalEntries.filter(e => e.classification.esDocumentoCompuesto).length,
            conflictosVersion: conflictosPendientes.length,
            contradiccionesMateriales: contradiccionesList.length,
            alertasSeguridad: alertasSeguridadList.length
        });

        const domainEventsSnapshot = expediente.domainEvents.map(ev => Object.freeze({
            eventName: ev.constructor.name,
            expedienteId: ev.expedienteId || effectiveExpedienteId
        }));

        const analysisResult = Object.freeze({
            expedienteId: effectiveExpedienteId,
            solicitudId,
            codigoContrato: codigoContratoNorm,
            numeroCuentaSolicitada,
            politicaCuentaCobro: planCuentaCobro,
            inventarioVersion: inventario.versionId,
            resumen,
            evaluacionEstado,
            archivosFisicos: Object.freeze(archivosFisicos),
            segmentosLogicos: Object.freeze(segmentosLogicosOut),
            relacionesDocumentales: Object.freeze(relacionesDocumentales),
            seleccionActivaPorSlot: Object.freeze(seleccionActivaPorSlot),
            datosContratoConsolidados,
            anomaliasYConflictos: Object.freeze(anomaliasYConflictos),
            domainEvents: Object.freeze(domainEventsSnapshot),
            contratoDecisionHumana: Object.freeze({
                camposObligatorios: Object.freeze([
                    'decisionId', 'expedienteId', 'tipoDecision', 'responsable',
                    'fechaDecision', 'motivo', 'evidencia', 'versionAfectada',
                    'objetivoSlotOConflicto', 'resolucion'
                ])
            })
        });

        // 12. Persistir atómicamente en SQLite (única fuente de verdad)
        const persistInfo = await this.expedienteRepository.guardarAnalisisAtomico({
            expediente,
            analysisResult,
            solicitudId,
            codigoContrato: codigoContratoNorm,
            numeroCuenta: numeroCuentaSolicitada,
            expectedVersion,
            _testFailAfterStep
        });

        expediente.clearDomainEvents();

        return Object.freeze({
            ...analysisResult,
            persistencia: Object.freeze(persistInfo)
        });
    }

    _consolidarDatosContractuales(resolvedSegments, timelineInfo, pushAnomalia) {
        // Excluir documentos MISMATCH o con alertas de seguridad graves de la consolidación contractual
        const eligibleSegments = resolvedSegments.filter(seg =>
            seg.identidadContractual !== IDENTIDAD_CONTRACTUAL.MISMATCH
            && (seg.classification.securityDetections || []).length === 0
            && seg.metadataExtraction
            && seg.metadataExtraction.status !== 'NEEDS_OCR'
        );

        const campos = {};
        const modificacionesObjeto = [];

        for (const [fieldName, authorityOrder] of Object.entries(FIELD_AUTHORITY_ORDER)) {
            // Recolectar candidatos verificados o con revisión ordenados por jerarquía de autoridad
            const TIPOS_HISTORICOS_NO_AUTORITATIVOS = new Set([CODIGOS.EXPERIENCIA_LABORAL, CODIGOS.CERTIFICADO_ESTUDIOS]);
            const candidates = [];
            for (const seg of eligibleSegments) {
                const f = seg.metadataExtraction.fields?.[fieldName];
                if (!f || f.estadoValidacion === 'MISSING') continue;

                const authRank = authorityOrder.indexOf(seg.tipoDocumental);
                if (authRank === -1 && (
                    TIPOS_HISTORICOS_NO_AUTORITATIVOS.has(seg.tipoDocumental)
                    || (fieldName === 'objeto' && seg.tipoDocumental === CODIGOS.ESTUDIOS_PREVIOS)
                )) {
                    continue;
                }
                candidates.push({
                    seg,
                    field: f,
                    authRank: authRank === -1 ? 999 : authRank,
                    isStandalonePrimary: seg.esSegmentoPrimario && !seg.esDeDocumentoCompuesto
                });
            }

            if (candidates.length === 0) {
                campos[fieldName] = Object.freeze({
                    valorOriginal: null,
                    valorNormalizado: null,
                    estadoValidacion: 'MISSING',
                    fuentePrimaria: null,
                    fuentesCorroborantes: Object.freeze([]),
                    evidencia: null,
                    reglaConsolidacion: 'NO_VERIFIED_SOURCE',
                    discrepancias: Object.freeze([])
                });
                continue;
            }

            // Orden determinista: jerarquía de autoridad -> standalone primario primero -> hashFisico
            candidates.sort((a, b) => {
                if (a.authRank !== b.authRank) return a.authRank - b.authRank;
                if (a.isStandalonePrimary !== b.isStandalonePrimary) return a.isStandalonePrimary ? -1 : 1;
                return a.seg.segmentId.localeCompare(b.seg.segmentId);
            });

            const primary = candidates[0];
            const fuentesCorroborantes = [];
            const discrepancias = [];
            let hasMaterialContradiction = primary.field.estadoValidacion === 'CONTRADICTION';

            if (hasMaterialContradiction) {
                discrepancias.push(Object.freeze({
                    tipo: 'INTERNAL_CONTRADICTION',
                    fuente: primary.seg.segmentId,
                    detalle: `Contradicción interna en fuente primaria (${primary.seg.tipoDocumental})`
                }));
            }

            for (let i = 1; i < candidates.length; i++) {
                const cand = candidates[i];
                const cmp = compareFieldValues(
                    fieldName,
                    primary.field.normalized,
                    cand.field.normalized,
                    primary.seg.tipoDocumental,
                    cand.seg.tipoDocumental,
                    cand.seg.segmentPages
                );

                if (cmp.relation === 'EXACT_MATCH') {
                    fuentesCorroborantes.push(Object.freeze({
                        hashFisico: cand.seg.hashFisico,
                        segmentId: cand.seg.segmentId,
                        tipoDocumental: cand.seg.tipoDocumental,
                        pagina: cand.field.pagina,
                        tipoRelacion: 'EXACT_MATCH'
                    }));
                } else if (cmp.relation === 'REPRESENTATION_DIFFERENCE') {
                    fuentesCorroborantes.push(Object.freeze({
                        hashFisico: cand.seg.hashFisico,
                        segmentId: cand.seg.segmentId,
                        tipoDocumental: cand.seg.tipoDocumental,
                        pagina: cand.field.pagina,
                        tipoRelacion: 'REPRESENTATION_DIFFERENCE',
                        nota: cmp.detail
                    }));
                } else if (cmp.relation === 'LEGITIMATE_MODIFICATION') {
                    modificacionesObjeto.push(Object.freeze({
                        segmentId: cand.seg.segmentId,
                        hashFisico: cand.seg.hashFisico,
                        valorModificado: cand.field.normalized,
                        evidencia: cand.field.evidencia
                    }));
                    fuentesCorroborantes.push(Object.freeze({
                        hashFisico: cand.seg.hashFisico,
                        segmentId: cand.seg.segmentId,
                        tipoDocumental: cand.seg.tipoDocumental,
                        pagina: cand.field.pagina,
                        tipoRelacion: 'LEGITIMATE_MODIFICATION',
                        nota: cmp.detail
                    }));
                } else if (cmp.relation === 'MATERIAL_CONTRADICTION') {
                    hasMaterialContradiction = true;
                    discrepancias.push(Object.freeze({
                        tipo: 'MATERIAL_CONTRADICTION',
                        fuentePrimaria: primary.seg.segmentId,
                        fuenteDiscordante: cand.seg.segmentId,
                        detalle: cmp.detail
                    }));
                    pushAnomalia({
                        categoria: 'CONTRADICCION',
                        tipoDocumental: primary.seg.tipoDocumental,
                        descripcion: `Contradicción material en campo '${fieldName}': ${cmp.detail}`,
                        bloqueante: true,
                        metadata: {
                            campo: fieldName,
                            fuentePrimaria: primary.seg.segmentId,
                            fuenteDiscordante: cand.seg.segmentId
                        }
                    });
                }
            }

            const finalState = hasMaterialContradiction
                ? 'CONTRADICTION'
                : (primary.field.estadoValidacion === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'VERIFIED');

            campos[fieldName] = Object.freeze({
                valorOriginal: primary.field.raw,
                valorNormalizado: hasMaterialContradiction ? null : primary.field.normalized,
                estadoValidacion: finalState,
                fuentePrimaria: Object.freeze({
                    hashFisico: primary.seg.hashFisico,
                    segmentId: primary.seg.segmentId,
                    tipoDocumental: primary.seg.tipoDocumental,
                    pagina: primary.field.pagina
                }),
                fuentesCorroborantes: Object.freeze(fuentesCorroborantes),
                evidencia: primary.field.evidencia,
                reglaConsolidacion: `AUTHORITY_HIERARCHY:${primary.seg.tipoDocumental}:${primary.field.regla}`,
                discrepancias: Object.freeze(discrepancias)
            });
        }

        // Soportes presupuestales, modificaciones y pagos consolidados por su fuente autorizada
        const soportesPresupuestales = resolvedSegments
            .filter(s => (s.tipoDocumental === CODIGOS.REGISTRO_PRESUPUESTAL || s.tipoDocumental === CODIGOS.CDP)
                && s.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED)
            .map(s => Object.freeze({
                tipoDocumental: s.tipoDocumental,
                numeroSoporte: s.numeroSoporte,
                hashFisico: s.hashFisico,
                segmentId: s.segmentId,
                esSegmentoPrimario: s.esSegmentoPrimario
            }));

        const modificacionesContractuales = resolvedSegments
            .filter(s => s.tipoDocumental === CODIGOS.OTROSI_MODIFICACION && s.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED)
            .map(s => Object.freeze({
                numeroSoporte: s.numeroSoporte,
                hashFisico: s.hashFisico,
                segmentId: s.segmentId,
                modificaObjeto: otrosiModifiesObject(s.segmentPages)
            }));

        const pagosDetectados = resolvedSegments
            .filter(s => s.tipoDocumental === CODIGOS.COMPROBANTE_EGRESO && s.identidadContractual !== IDENTIDAD_CONTRACTUAL.MISMATCH)
            .map(s => Object.freeze({
                numeroSoporte: s.numeroSoporte,
                hashFisico: s.hashFisico,
                segmentId: s.segmentId,
                identidadContractual: s.identidadContractual,
                numeroCuentaDetectada: s.pertinencia.numeroCuentaDetectada,
                origenPertinenciaCuenta: s.pertinencia.origenPertinenciaCuenta
            }));

        return Object.freeze({
            campos: Object.freeze(campos),
            fechaInicioContrato: timelineInfo.fechaInicioContrato,
            plazoMesesOriginal: timelineInfo.plazoMesesOriginal,
            fuenteFechaInicio: timelineInfo.fuenteFechaInicio ? Object.freeze(timelineInfo.fuenteFechaInicio) : null,
            modificacionesObjeto: Object.freeze(modificacionesObjeto),
            soportesPresupuestales: Object.freeze(soportesPresupuestales),
            modificacionesContractuales: Object.freeze(modificacionesContractuales),
            pagosDetectados: Object.freeze(pagosDetectados)
        });
    }

    _evaluarSlotsYCardinalidad({
        resolvedSegments,
        inventario,
        numeroCuentaSolicitada,
        planCuentaCobro = null,
        usarPoliticaCuentas = false,
        relacionesDocumentales,
        decisionesHumanas = [],
        pushAnomalia
    }) {
        const seleccionActivaPorSlot = {};
        const conflictosPendientes = [];
        const tiposPresentesEnInventario = new Set();

        // Índice de resoluciones humanas vigentes por slot (más reciente primero)
        const latestHumanResolutionBySlot = new Map();
        const orderedDecisions = [...(decisionesHumanas || [])]
            .filter(d => d && d.tipoDecision === 'RESOLUCION_CONFLICTO_VERSION' && d.objetivoSlotOConflicto && d.responsable && d.motivo)
            .sort((a, b) => String(b.fechaDecision || '').localeCompare(String(a.fechaDecision || '')));
        for (const d of orderedDecisions) {
            if (!latestHumanResolutionBySlot.has(d.objetivoSlotOConflicto)) {
                latestHumanResolutionBySlot.set(d.objetivoSlotOConflicto, d);
            }
        }

        const findValidHumanResolution = (slotKey, conflictingCandidates) => {
            const decision = latestHumanResolutionBySlot.get(slotKey);
            if (!decision || !decision.resolucion || !decision.resolucion.hashSeleccionado) return null;
            const hashSel = String(decision.resolucion.hashSeleccionado);
            const selectedCandidate = conflictingCandidates.find(c => c.hashFisico === hashSel);
            if (!selectedCandidate) return null;

            // Fail-closed: si llegó una variante nueva que no fue evaluada en la decisión humana, reabrir conflicto
            const hashesEvaluados = Array.isArray(decision.resolucion.hashesEvaluados)
                ? new Set(decision.resolucion.hashesEvaluados.map(String))
                : null;
            if (hashesEvaluados) {
                const allCurrentCovered = conflictingCandidates.every(c => hashesEvaluados.has(c.hashFisico));
                if (!allCurrentCovered) return null;
            }

            return { decision, selectedCandidate };
        };

        const pertinentesCuenta = [];
        const otrasCuentas = [];
        const indeterminadosCuenta = [];

        for (const seg of resolvedSegments) {
            if (seg.identidadContractual !== IDENTIDAD_CONTRACTUAL.MISMATCH && seg.puedeCompletar && seg.evidenciaFuerte && seg.limitesDeterminados) {
                tiposPresentesEnInventario.add(seg.tipoDocumental);
            }
            if (TipoDocumentalCatalog.requierePertinenciaCuenta(seg.tipoDocumental) && seg.identidadContractual !== IDENTIDAD_CONTRACTUAL.MISMATCH) {
                if (seg.pertinencia.numeroCuentaDetectada === null) {
                    indeterminadosCuenta.push(seg.segmentId);
                } else if (numeroCuentaSolicitada !== null && seg.pertinencia.numeroCuentaDetectada === numeroCuentaSolicitada) {
                    pertinentesCuenta.push(seg.segmentId);
                } else if (numeroCuentaSolicitada !== null) {
                    otrasCuentas.push(Object.freeze({
                        segmentId: seg.segmentId,
                        tipoDocumental: seg.tipoDocumental,
                        cuentaDetectada: seg.pertinencia.numeroCuentaDetectada
                    }));
                }
            }
        }

        const allSlotTypes = [...inventario.obligatorios, ...inventario.opcionales];

        for (const tipo of allSlotTypes) {
            let esObligatorio = inventario.obligatorios.includes(tipo);
            const cardinalidad = TipoDocumentalCatalog.obtenerCardinalidad(tipo);
            const requiereCuenta = TipoDocumentalCatalog.requierePertinenciaCuenta(tipo);
            const politicaActiva = Boolean(usarPoliticaCuentas && planCuentaCobro && planCuentaCobro.valido && requiereCuenta);

            let slotKey = requiereCuenta && numeroCuentaSolicitada !== null
                ? `${tipo}::CUENTA_${numeroCuentaSolicitada}`
                : `${tipo}::GLOBAL`;

            if (politicaActiva) {
                if (tipo === CODIGOS.COMPROBANTE_EGRESO) {
                    if (!planCuentaCobro.requiereComprobanteEgreso) {
                        seleccionActivaPorSlot[`${tipo}::CUENTA_${planCuentaCobro.primeraCuenta}`] = Object.freeze({
                            slotKey: `${tipo}::CUENTA_${planCuentaCobro.primeraCuenta}`,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio: false,
                            estadoSlot: 'NOT_APPLICABLE',
                            activo: null,
                            candidatos: Object.freeze([]),
                            motivoBloqueo: null
                        });
                        continue;
                    }
                    slotKey = `${tipo}::CUENTA_${planCuentaCobro.cuentaComprobanteRequerida}`;
                } else {
                    slotKey = `${tipo}::CUENTA_${planCuentaCobro.cuentasInformesRequeridas.join('_')}`;
                }
            }

            // Candidatos del tipo (excluyendo estrictamente MISMATCH)
            const candidatesOfType = resolvedSegments.filter(s =>
                s.tipoDocumental === tipo
                && s.identidadContractual !== IDENTIDAD_CONTRACTUAL.MISMATCH
                && s.limitesDeterminados
                && s.evidenciaFuerte
            );

            // Filtrado estricto por cuenta solicitada o política de cuentas de cobro
            let scopedCandidates = candidatesOfType;
            let unalignedIndeterminate = [];
            if (politicaActiva) {
                const conCuentas = candidatesOfType.map(s => {
                    const cuentasSeg = Array.isArray(s.pertinencia.cuentasDetectadas) && s.pertinencia.cuentasDetectadas.length > 0
                        ? s.pertinencia.cuentasDetectadas
                        : (s.pertinencia.numeroCuentaDetectada !== null ? [s.pertinencia.numeroCuentaDetectada] : []);
                    return { seg: s, cuentas: cuentasSeg };
                });
                const seleccionados = CuentaCobroPolicy.seleccionarDocumentosSegunPolitica(
                    conCuentas.map(item => ({ seg: item.seg, cuentas: item.cuentas })),
                    planCuentaCobro,
                    tipo
                );
                scopedCandidates = seleccionados.requeridos.map(item => item.seg);
                unalignedIndeterminate = conCuentas.filter(item => item.cuentas.length === 0).map(item => item.seg);
            } else if (requiereCuenta && numeroCuentaSolicitada !== null) {
                scopedCandidates = candidatesOfType.filter(s => {
                    if (Array.isArray(s.pertinencia.cuentasDetectadas) && s.pertinencia.cuentasDetectadas.length > 0) {
                        return s.pertinencia.cuentasDetectadas.includes(numeroCuentaSolicitada);
                    }
                    return s.pertinencia.numeroCuentaDetectada === numeroCuentaSolicitada;
                });
                unalignedIndeterminate = candidatesOfType.filter(s => s.pertinencia.numeroCuentaDetectada === null);
            }

            const verifiedCandidates = scopedCandidates.filter(s => s.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED);
            const unverifiedCandidates = scopedCandidates.filter(s => s.identidadContractual === IDENTIDAD_CONTRACTUAL.UNVERIFIED);

            const summarizeCandidate = (s) => Object.freeze({
                hashFisico: s.hashFisico,
                segmentId: s.segmentId,
                storageLocator: s.storageLocator,
                origen: s.origen,
                esSegmentoPrimario: s.esSegmentoPrimario,
                paginaInicio: s.paginaInicio,
                paginaFin: s.paginaFin,
                numeroSoporte: s.numeroSoporte,
                identidadContractual: s.identidadContractual,
                reglaIdentidad: s.reglaIdentidad,
                numeroCuentaDetectada: s.pertinencia.numeroCuentaDetectada,
                origenPertinenciaCuenta: s.pertinencia.origenPertinenciaCuenta
            });

            // Caso 0: Sin candidatos para este slot
            if (scopedCandidates.length === 0) {
                const verifiedIndet = unalignedIndeterminate.filter(cand => cand.identidadContractual === IDENTIDAD_CONTRACTUAL.VERIFIED);
                if (verifiedIndet.length > 0) {
                    const bestIndet = verifiedIndet[verifiedIndet.length - 1];
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey, tipoDocumental: tipo, cardinalidad, esObligatorio,
                        estadoSlot: 'PERTINENT_OK',
                        activo: summarizeCandidate(bestIndet),
                        candidatos: Object.freeze(verifiedIndet.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                } else if (unalignedIndeterminate.length > 0) {
                    const motivo = `INDETERMINATE_ACCOUNT_PERTINENCE:${slotKey}`;
                    if (esObligatorio) {
                        pushAnomalia({
                            categoria: 'IDENTIDAD_NO_VERIFICADA',
                            tipoDocumental: tipo,
                            descripcion: `Documentos de tipo ${tipo} sin cuenta determinable para ${slotKey}`,
                            bloqueante: true,
                            metadata: { slotKey, candidatos: unalignedIndeterminate.map(s => s.segmentId) }
                        });
                    }
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'INDETERMINATE_PERTINENCE',
                        activo: null,
                        candidatos: Object.freeze(unalignedIndeterminate.map(summarizeCandidate)),
                        motivoBloqueo: motivo
                    });
                } else {
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'MISSING',
                        activo: null,
                        candidatos: Object.freeze([]),
                        motivoBloqueo: esObligatorio ? `MISSING_MANDATORY_DOCUMENT:${slotKey}` : null
                    });
                }
                continue;
            }

            // Caso 1: Existen candidatos pero NINGUNO tiene identidad contractual VERIFIED
            if (verifiedCandidates.length === 0 && unverifiedCandidates.length > 0) {
                const motivo = `UNVERIFIED_CONTRACT_IDENTITY:${slotKey}`;
                pushAnomalia({
                    categoria: 'IDENTIDAD_NO_VERIFICADA',
                    tipoDocumental: tipo,
                    descripcion: `Identidad contractual no verificada (UNVERIFIED) para ${slotKey} (${unverifiedCandidates.map(s => s.segmentId).join(', ')})`,
                    bloqueante: esObligatorio,
                    metadata: { slotKey, candidatos: unverifiedCandidates.map(s => s.segmentId) }
                });
                seleccionActivaPorSlot[slotKey] = Object.freeze({
                    slotKey,
                    tipoDocumental: tipo,
                    cardinalidad,
                    esObligatorio,
                    estadoSlot: 'UNVERIFIED_CONTRACT_IDENTITY',
                    activo: null,
                    candidatos: Object.freeze(unverifiedCandidates.map(summarizeCandidate)),
                    motivoBloqueo: esObligatorio ? motivo : null
                });
                continue;
            }

            // Caso 2: Evaluación por CARDINALIDAD DIFERENCIADA sobre candidatos VERIFIED
            if (cardinalidad === CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO) {
                const standalonePrimaries = verifiedCandidates.filter(s => s.esSegmentoPrimario && !s.esDeDocumentoCompuesto);
                const embeddedCopies = verifiedCandidates.filter(s => !s.esSegmentoPrimario || s.esDeDocumentoCompuesto);

                if (standalonePrimaries.length === 1) {
                    for (const emb of embeddedCopies) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: RELACION_COMPLEMENTARIA.COPIA_CORROBORANTE_COMPUESTO,
                            hashes: Object.freeze([standalonePrimaries[0].hashFisico, emb.hashFisico]),
                            tipoDocumental: tipo,
                            detalle: `Segmento embebido ${emb.segmentId} respalda al documento único ${standalonePrimaries[0].segmentId}`
                        }));
                    }
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'PERTINENT_OK',
                        activo: summarizeCandidate(standalonePrimaries[0]),
                        candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                } else if (standalonePrimaries.length === 0 && embeddedCopies.length === 1) {
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'PERTINENT_OK',
                        activo: summarizeCandidate(embeddedCopies[0]),
                        candidatos: Object.freeze(embeddedCopies.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                } else {
                    const conflicting = standalonePrimaries.length > 1 ? standalonePrimaries : verifiedCandidates;
                    const humanRes = findValidHumanResolution(slotKey, conflicting);
                    if (humanRes) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: 'HUMAN_VERSION_SELECTED',
                            hashes: Object.freeze(conflicting.map(s => s.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `Conflicto ${slotKey} resuelto por decisión humana ${humanRes.decision.decisionId} (${humanRes.decision.responsable})`
                        }));
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: 'HUMAN_RESOLVED_OK',
                            activo: summarizeCandidate(humanRes.selectedCandidate),
                            candidatos: Object.freeze(conflicting.map(summarizeCandidate)),
                            resolucionHumana: Object.freeze({
                                decisionId: humanRes.decision.decisionId,
                                responsable: humanRes.decision.responsable,
                                fechaDecision: humanRes.decision.fechaDecision,
                                motivo: humanRes.decision.motivo,
                                hashSeleccionado: humanRes.selectedCandidate.hashFisico
                            }),
                            motivoBloqueo: null
                        });
                    } else {
                        const bestAuto = conflicting[conflicting.length - 1];
                        relacionesDocumentales.push(Object.freeze({
                            relacion: RELACION_DOCUMENTAL.VERSION_VARIANTE,
                            hashes: Object.freeze(conflicting.map(x => x.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `${conflicting.length} copias equivalentes en ${slotKey} — seleccionada automáticamente la versión más reciente`
                        }));
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey, tipoDocumental: tipo, cardinalidad, esObligatorio,
                            estadoSlot: 'PERTINENT_OK',
                            activo: summarizeCandidate(bestAuto),
                            candidatos: Object.freeze(conflicting.map(summarizeCandidate)),
                            motivoBloqueo: null
                        });
                    }
                }
            } else if (cardinalidad === CARDINALIDAD_DOCUMENTAL.RECURRENTE_POR_CUENTA) {
                if (verifiedCandidates.length === 1) {
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'PERTINENT_OK',
                        activo: summarizeCandidate(verifiedCandidates[0]),
                        candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                } else {
                    const humanRes = findValidHumanResolution(slotKey, verifiedCandidates);
                    if (humanRes) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: 'HUMAN_VERSION_SELECTED',
                            hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `Conflicto ${slotKey} resuelto por decisión humana ${humanRes.decision.decisionId} (${humanRes.decision.responsable})`
                        }));
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: 'HUMAN_RESOLVED_OK',
                            activo: summarizeCandidate(humanRes.selectedCandidate),
                            candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                            resolucionHumana: Object.freeze({
                                decisionId: humanRes.decision.decisionId,
                                responsable: humanRes.decision.responsable,
                                fechaDecision: humanRes.decision.fechaDecision,
                                motivo: humanRes.decision.motivo,
                                hashSeleccionado: humanRes.selectedCandidate.hashFisico
                            }),
                            motivoBloqueo: null
                        });
                    } else {
                        const conflictObj = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            politica: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
                            flag: "VERSION_CONFLICT_REQUIRES_REVIEW",
                            seleccionAutomaticaPermitida: false,
                            hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                            segmentIds: Object.freeze(verifiedCandidates.map(s => s.segmentId).sort())
                        });

                        conflictosPendientes.push(conflictObj);

                        relacionesDocumentales.push(Object.freeze({
                            relacion: RELACION_DOCUMENTAL.VERSION_VARIANTE,
                            hashes: conflictObj.hashes,
                            tipoDocumental: tipo,
                            detalle: `Versiones alternativas pendientes de revision humana en ${slotKey}`
                        }));

                        pushAnomalia({
                            categoria: "VERSION_CONFLICT",
                            tipoDocumental: tipo,
                            descripcion: `VERSION_CONFLICT_REQUIRES_REVIEW en ${slotKey}`,
                            bloqueante: esObligatorio,
                            metadata: conflictObj
                        });

                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: "VERSION_CONFLICT_REQUIRES_REVIEW",
                            activo: null,
                            candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                            motivoBloqueo: `VERSION_CONFLICT_REQUIRES_REVIEW:${slotKey}`
                        });
                    }
                }
            } else if (cardinalidad === CARDINALIDAD_DOCUMENTAL.MULTIPLE_POR_CUENTA) {
                // COMPROBANTE_EGRESO: distinguir pagos complementarios (distinto CE-XXXX) de versiones alternativas (mismo CE-XXXX o sin número)
                if (verifiedCandidates.length === 1) {
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: 'PERTINENT_OK',
                        activo: summarizeCandidate(verifiedCandidates[0]),
                        candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                } else {
                    const bySupportNum = new Map();
                    let hasMissingSupportNum = false;
                    for (const s of verifiedCandidates) {
                        if (!s.numeroSoporte) {
                            hasMissingSupportNum = true;
                        } else {
                            if (!bySupportNum.has(s.numeroSoporte)) bySupportNum.set(s.numeroSoporte, []);
                            bySupportNum.get(s.numeroSoporte).push(s);
                        }
                    }
                    const hasDuplicateSupportNum = Array.from(bySupportNum.values()).some(arr => arr.length > 1);

                    if (!hasMissingSupportNum && !hasDuplicateSupportNum) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: RELACION_COMPLEMENTARIA.PAGO_COMPLEMENTARIO,
                            hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `${verifiedCandidates.length} comprobantes de egreso complementarios distintos (${Array.from(bySupportNum.keys()).sort().join(', ')}) para ${slotKey}`
                        }));
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: 'COMPLEMENTARY_PAYMENTS_OK',
                            activo: summarizeCandidate(verifiedCandidates[0]),
                            candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                            motivoBloqueo: null
                        });
                    } else {
                        const humanRes = findValidHumanResolution(slotKey, verifiedCandidates);
                        if (humanRes) {
                            relacionesDocumentales.push(Object.freeze({
                                relacion: 'HUMAN_VERSION_SELECTED',
                                hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                                tipoDocumental: tipo,
                                detalle: `Conflicto ${slotKey} resuelto por decisión humana ${humanRes.decision.decisionId} (${humanRes.decision.responsable})`
                            }));
                            seleccionActivaPorSlot[slotKey] = Object.freeze({
                                slotKey,
                                tipoDocumental: tipo,
                                cardinalidad,
                                esObligatorio,
                                estadoSlot: 'HUMAN_RESOLVED_OK',
                                activo: summarizeCandidate(humanRes.selectedCandidate),
                                candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                                resolucionHumana: Object.freeze({
                                    decisionId: humanRes.decision.decisionId,
                                    responsable: humanRes.decision.responsable,
                                    fechaDecision: humanRes.decision.fechaDecision,
                                    motivo: humanRes.decision.motivo,
                                    hashSeleccionado: humanRes.selectedCandidate.hashFisico
                                }),
                                motivoBloqueo: null
                            });
                        } else {
                            const conflictObj = Object.freeze({
                                slotKey,
                                tipoDocumental: tipo,
                                cardinalidad,
                                politica: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
                                flag: 'VERSION_CONFLICT_REQUIRES_REVIEW',
                                seleccionAutomaticaPermitida: false,
                                hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                                segmentIds: Object.freeze(verifiedCandidates.map(s => s.segmentId).sort())
                            });
                            conflictosPendientes.push(conflictObj);
                            relacionesDocumentales.push(Object.freeze({
                                relacion: RELACION_DOCUMENTAL.VERSION_VARIANTE,
                                hashes: conflictObj.hashes,
                                tipoDocumental: tipo,
                                detalle: `Versiones alternativas incompatibles de comprobante de egreso en ${slotKey}`
                            }));
                            pushAnomalia({
                                categoria: 'VERSION_CONFLICT',
                                tipoDocumental: tipo,
                                descripcion: `VERSION_CONFLICT_REQUIRES_REVIEW en ${slotKey}: comprobantes alternativos incompatibles`,
                                bloqueante: esObligatorio,
                                metadata: conflictObj
                            });
                            seleccionActivaPorSlot[slotKey] = Object.freeze({
                                slotKey,
                                tipoDocumental: tipo,
                                cardinalidad,
                                esObligatorio,
                                estadoSlot: 'VERSION_CONFLICT_REQUIRES_REVIEW',
                                activo: null,
                                candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                                motivoBloqueo: `VERSION_CONFLICT_REQUIRES_REVIEW:${slotKey}`
                            });
                        }
                    }
                }
            } else {
                // SOPORTE_COMPLEMENTARIO_MULTIPLE (RP, CDP, OTROSI, ARL, DESIGNACION)
                // Jamás tratar automáticamente dos RP/CDP/Otrosíes con distinto número de soporte como versiones en conflicto.
                const standaloneBySupport = new Map();
                const embeddedOnly = [];
                const unnumberedStandalones = [];

                for (const s of verifiedCandidates) {
                    const isStandalone = s.esSegmentoPrimario && !s.esDeDocumentoCompuesto;
                    if (!isStandalone) {
                        embeddedOnly.push(s);
                        continue;
                    }
                    if (!s.numeroSoporte) {
                        unnumberedStandalones.push(s);
                    } else {
                        if (!standaloneBySupport.has(s.numeroSoporte)) standaloneBySupport.set(s.numeroSoporte, []);
                        standaloneBySupport.get(s.numeroSoporte).push(s);
                    }
                }

                // Detectar conflicto ÚNICAMENTE si dos archivos standalone distintos afirman ser el MISMO número de soporte
                const conflictingGroups = Array.from(standaloneBySupport.entries()).filter(([, arr]) => arr.length > 1);
                if (conflictingGroups.length > 0) {
                    const flatConflicting = conflictingGroups.flatMap(([, arr]) => arr);
                    const humanRes = findValidHumanResolution(slotKey, flatConflicting)
                        || findValidHumanResolution(slotKey, verifiedCandidates);
                    if (humanRes) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: 'HUMAN_VERSION_SELECTED',
                            hashes: Object.freeze(verifiedCandidates.map(s => s.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `Conflicto ${slotKey} resuelto por decisión humana ${humanRes.decision.decisionId} (${humanRes.decision.responsable})`
                        }));
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: 'HUMAN_RESOLVED_OK',
                            activo: summarizeCandidate(humanRes.selectedCandidate),
                            candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                            resolucionHumana: Object.freeze({
                                decisionId: humanRes.decision.decisionId,
                                responsable: humanRes.decision.responsable,
                                fechaDecision: humanRes.decision.fechaDecision,
                                motivo: humanRes.decision.motivo,
                                hashSeleccionado: humanRes.selectedCandidate.hashFisico
                            }),
                            motivoBloqueo: null
                        });
                    } else {
                        const conflictObj = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            politica: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
                            flag: 'VERSION_CONFLICT_REQUIRES_REVIEW',
                            seleccionAutomaticaPermitida: false,
                            hashes: Object.freeze(flatConflicting.map(s => s.hashFisico).sort()),
                            segmentIds: Object.freeze(flatConflicting.map(s => s.segmentId).sort()),
                            soportesEnConflicto: Object.freeze(conflictingGroups.map(([k]) => k).sort())
                        });
                        conflictosPendientes.push(conflictObj);
                        pushAnomalia({
                            categoria: 'VERSION_CONFLICT',
                            tipoDocumental: tipo,
                            descripcion: `VERSION_CONFLICT_REQUIRES_REVIEW en ${slotKey}: múltiples versiones para el mismo soporte (${conflictObj.soportesEnConflicto.join(', ')})`,
                            bloqueante: esObligatorio,
                            metadata: conflictObj
                        });
                        seleccionActivaPorSlot[slotKey] = Object.freeze({
                            slotKey,
                            tipoDocumental: tipo,
                            cardinalidad,
                            esObligatorio,
                            estadoSlot: 'VERSION_CONFLICT_REQUIRES_REVIEW',
                            activo: null,
                            candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                            motivoBloqueo: `VERSION_CONFLICT_REQUIRES_REVIEW:${slotKey}`
                        });
                    }
                } else {
                    const distinctSupports = Array.from(standaloneBySupport.keys()).sort();
                    const allUniqueSupports = [
                        ...Array.from(standaloneBySupport.values()).map(arr => arr[0]),
                        ...unnumberedStandalones
                    ];
                    const effectiveSupports = allUniqueSupports.length > 0 ? allUniqueSupports : embeddedOnly;

                    if (effectiveSupports.length > 1) {
                        relacionesDocumentales.push(Object.freeze({
                            relacion: RELACION_COMPLEMENTARIA.SOPORTE_COMPLEMENTARIO,
                            hashes: Object.freeze(effectiveSupports.map(s => s.hashFisico).sort()),
                            tipoDocumental: tipo,
                            detalle: `${effectiveSupports.length} soportes complementarios legítimos (${distinctSupports.join(', ') || tipo}) — sin conflicto de versión`
                        }));
                    }
                    seleccionActivaPorSlot[slotKey] = Object.freeze({
                        slotKey,
                        tipoDocumental: tipo,
                        cardinalidad,
                        esObligatorio,
                        estadoSlot: effectiveSupports.length > 1 ? 'COMPLEMENTARY_SUPPORTS_OK' : 'PERTINENT_OK',
                        activo: summarizeCandidate(effectiveSupports[0]),
                        candidatos: Object.freeze(verifiedCandidates.map(summarizeCandidate)),
                        motivoBloqueo: null
                    });
                }
            }
        }

        const obligatoriosCubiertosPorTipo = inventario.obligatorios.filter(t => tiposPresentesEnInventario.has(t));
        const obligatoriosFaltantesPorTipo = inventario.obligatorios.filter(t => !tiposPresentesEnInventario.has(t));

        return {
            seleccionActivaPorSlot,
            conflictosPendientes,
            pertinenciaCuentaResumen: Object.freeze({
                numeroCuentaSolicitada,
                pertinentes: Object.freeze(pertinentesCuenta),
                otrasCuentas: Object.freeze(otrasCuentas),
                indeterminados: Object.freeze(indeterminadosCuenta)
            }),
            coberturaRequisitos: Object.freeze({
                obligatoriosCubiertosPorTipo: Object.freeze(obligatoriosCubiertosPorTipo),
                obligatoriosFaltantesPorTipo: Object.freeze(obligatoriosFaltantesPorTipo),
                porcentajeCoberturaPorTipo: inventario.obligatorios.length > 0
                    ? Math.round((obligatoriosCubiertosPorTipo.length / inventario.obligatorios.length) * 100)
                    : 100
            })
        };
    }
}

module.exports = {
    AnalizarExpedienteDocumentalUseCase,
    FIELD_AUTHORITY_ORDER,
    extractSupportNumberFromPages,
    stripBudgetPrefixesFromObject
};
