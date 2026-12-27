const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { extractPagesFromPdfBuffer } = require('../classification/RuleBasedDocumentClassifier');
const { createAnalizarExpedienteUseCase } = require('../factories/createAnalizarExpedienteUseCase');
const { SqliteExpedienteRepository } = require('../persistence/SqliteExpedienteRepository');
const { normalizeContractCode } = require('../classification/CuentaPeriodoResolver');
const { LocalPdfOcrAdapter } = require('../ocr/LocalPdfOcrAdapter');
const TipoDocumentalCatalog = require('../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const CuentaCobroPolicy = require('../../core/expediente/domain/valueObjects/CuentaCobroPolicy');

const { CODIGOS } = TipoDocumentalCatalog;

const DEFAULT_MAX_SIZE_BYTES = parseFloat(process.env.PDF_MAX_SIZE_MB || '4') * 1024 * 1024;

const SIA_REQUIRED_UPLOAD_SLOTS = Object.freeze([
    { key: 'informe_supervisor', tipo: CODIGOS.INFORME_SUPERVISOR },
    { key: 'informe_contratista', tipo: CODIGOS.INFORME_CONTRATISTA },
    { key: 'comprobante_egreso', tipo: CODIGOS.COMPROBANTE_EGRESO }
]);

const OPERATIONAL_STATUS = Object.freeze({
    BLOQUEO_DOCUMENTAL: 'BLOQUEO_DOCUMENTAL',
    ESPERA_REVISION_HUMANA: 'ESPERA_REVISION_HUMANA',
    ERROR_TECNICO_PERMANENTE: 'ERROR_TECNICO_PERMANENTE',
    ERROR_TECNICO_RECUPERABLE: 'ERROR_TECNICO_RECUPERABLE',
    APTO_TECNICO_SIN_AUTORIZACION: 'APTO_TECNICO_SIN_AUTORIZACION',
    AUTORIZADO_PARA_CARGA: 'AUTORIZADO_PARA_CARGA',
    CARGA_YA_COMPLETADA_IDEMPOTENTE: 'CARGA_YA_COMPLETADA_IDEMPOTENTE'
});

function computeFileSha256(filePath) {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function validatePathWithinRoot(targetPath, allowedRootDir) {
    if (!targetPath || typeof targetPath !== 'string') {
        throw new Error('PATH_TRAVERSAL_OR_INVALID_PATH: ruta vacía o inválida');
    }
    if (targetPath.includes('\0')) {
        throw new Error('PATH_TRAVERSAL_OR_INVALID_PATH: byte nulo prohibido');
    }
    const resolvedTarget = path.resolve(targetPath);
    if (allowedRootDir) {
        const resolvedRoot = path.resolve(allowedRootDir);
        const rel = path.relative(resolvedRoot, resolvedTarget);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
            throw new Error(`PATH_TRAVERSAL_REJECTED: ruta fuera del directorio permitido`);
        }
    }
    return resolvedTarget;
}

function sanitizePathSegment(raw) {
    return String(raw || '')
        .trim()
        .replace(/[^A-Za-z0-9._-]/g, '_')
        .replace(/\.{2,}/g, '_')
        .slice(0, 80);
}

/**
 * Resuelve la carpeta física aislada por solicitud, contrato y cuenta:
 * `<downloadsRoot>/sol_<solicitudId>_<safeContrato>_c<cuenta>`.
 * Si `fallbackLegacy` es true y la carpeta aislada no tiene PDFs pero existe
 * `<downloadsRoot>/<safeContrato>`, permite lectura retrocompatible.
 */
function resolveSolicitudDownloadDir({
    downloadsRoot,
    solicitudId,
    contrato,
    numeroCuentaSolicitada = null,
    createIfMissing = false,
    fallbackLegacy = true
}) {
    if (!downloadsRoot) {
        throw new Error('INVALID_DOWNLOADS_ROOT');
    }
    const safeContrato = sanitizePathSegment(contrato);
    if (!safeContrato) {
        throw new Error('INVALID_CONTRACT_CODE_FOR_STORAGE');
    }
    const cuentaNum = parseCuentaSolicitada(numeroCuentaSolicitada);
    const cuentasLista = parseCuentasSolicitadas(numeroCuentaSolicitada);
    const cuentaTag = cuentaNum !== null ? `c${cuentaNum}` : 'cglobal';
    const isolatedFolderName = `sol_${sanitizePathSegment(String(solicitudId))}_${safeContrato}_${cuentaTag}`;
    const isolatedDir = validatePathWithinRoot(path.join(downloadsRoot, isolatedFolderName), downloadsRoot);

    if (createIfMissing) {
        fs.mkdirSync(isolatedDir, { recursive: true });
        return isolatedDir;
    }

    const hasPdfs = (dir) => {
        if (!fs.existsSync(dir)) return false;
        return fs.readdirSync(dir, { withFileTypes: true })
            .some(e => e.isFile() && e.name.toLowerCase().endsWith('.pdf'));
    };

    if (hasPdfs(isolatedDir)) {
        return isolatedDir;
    }

    if (fallbackLegacy) {
        const legacyDir = validatePathWithinRoot(path.join(downloadsRoot, safeContrato), downloadsRoot);
        if (fs.existsSync(legacyDir)) {
            return legacyDir;
        }
    }

    return isolatedDir;
}

function listSolicitudLocalPdfs(downloadDir) {
    if (!downloadDir || !fs.existsSync(downloadDir)) return [];
    return fs.readdirSync(downloadDir, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
        .map(e => {
            const fullPath = path.join(downloadDir, e.name);
            const st = fs.statSync(fullPath);
            return {
                nombreArchivo: e.name,
                ruta: fullPath,
                tamanoBytes: st.size,
                hashFisico: computeFileSha256(fullPath),
                modificadoEn: st.mtime.toISOString()
            };
        })
        .sort((a, b) => a.nombreArchivo.localeCompare(b.nombreArchivo));
}

function parseCuentasSolicitadas(rawCuenta) {
    return CuentaCobroPolicy.parsearCuentasSolicitadas(rawCuenta);
}

function parseCuentaSolicitada(rawCuenta) {
    if (typeof rawCuenta === 'number' && Number.isInteger(rawCuenta) && rawCuenta >= 1) {
        return rawCuenta;
    }
    const lista = parseCuentasSolicitadas(rawCuenta);
    if (lista.length > 0) return lista[0];
    return null;
}

/**
 * Guarda verificable que impide conexiones reales a sistemas externos en modo aislado/pruebas
 * (no depende exclusivamente de SIMULATION_MODE).
 */
function assertExternalAccessPolicy(serviceName, { injectedAdapter = null } = {}) {
    if (injectedAdapter) return;
    if (process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true' || process.env.NODE_ENV === 'test') {
        throw new Error(`EXTERNAL_ACCESS_BLOCKED:${serviceName}: bloqueado por política de aislamiento`);
    }
}

/**
 * Punto único de invocación del Cerebro Documental V2 desde el pipeline V1.
 * Lee exclusivamente PDFs originales inmutables del directorio (nunca _derived/),
 * analiza mediante AnalizarExpedienteDocumentalUseCase, persiste atómicamente en SQLite
 * y registra la trazabilidad original -> derivado.
 */
async function analizarExpedienteDesdeDirectorio({
    solicitudId,
    codigoContrato,
    numeroCuentaSolicitada,
    cuentasSolicitadas = null,
    downloadDir,
    allowedRootDir = null,
    derivados = [],
    db = null,
    dbPath = null,
    expedienteRepository = null,
    pdfParseFn = null,
    ocrAdapter = null,
    enableOcr = undefined,
    expectedVersion = null,
    onProgress = null
}) {
    const safeDir = validatePathWithinRoot(downloadDir, allowedRootDir);
    if (!fs.existsSync(safeDir)) {
        throw new Error(`INVENTORY_DIRECTORY_NOT_FOUND:${solicitudId}`);
    }

    const rawCuentaInput = cuentasSolicitadas ?? numeroCuentaSolicitada;
    const cuentaNum = parseCuentaSolicitada(rawCuentaInput);
    const cuentasLista = parseCuentasSolicitadas(rawCuentaInput);
    const entries = fs.readdirSync(safeDir, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
        .map(e => e.name)
        .sort((a, b) => a.localeCompare(b));

    const shouldRunOcr = enableOcr !== undefined
        ? Boolean(enableOcr)
        : (ocrAdapter !== null || (process.env.DISABLE_LOCAL_OCR !== 'true' && process.env.NODE_ENV !== 'test'));

    const effectiveOcrAdapter = shouldRunOcr
        ? (ocrAdapter || new LocalPdfOcrAdapter({
            db: db || expedienteRepository?.db || null,
            enabled: true
        }))
        : null;

    const documentosEntrada = [];
    const ocrResumen = [];
    const totalFiles = entries.length || 1;
    let processedFiles = 0;
    for (const fileName of entries) {
        processedFiles++;
        if (typeof onProgress === 'function') {
            const pct = Math.min(85, 15 + Math.round((processedFiles / totalFiles) * 70));
            try { await onProgress(pct, `PDF ${processedFiles}/${totalFiles}`); } catch (_e) {}
        }
        const fullPath = validatePathWithinRoot(path.join(safeDir, fileName), safeDir);
        const buf = fs.readFileSync(fullPath);
        const hashFisico = crypto.createHash('sha256').update(buf).digest('hex');

        let pages = [];
        let extractionError = null;
        let ocrMetadata = null;
        try {
            const extracted = await extractPagesFromPdfBuffer(buf, pdfParseFn);
            pages = extracted.pages;
        } catch (err) {
            extractionError = err?.message || 'PDF_TEXT_EXTRACTION_FAILED';
            pages = [];
        }

        // AGENT-03: OCR local selectivo en páginas sin texto suficiente (sin tocar el PDF original)
        if (effectiveOcrAdapter && !extractionError) {
            const ocrRes = await effectiveOcrAdapter.procesarPdf({
                pdfPath: fullPath,
                hashFisico,
                nativePages: pages,
                tamanoBytes: buf.length,
                outputDir: path.join(safeDir, '_ocr'),
                solicitudId
            });
            if (ocrRes.aplicado) {
                pages = ocrRes.pages;
                ocrMetadata = {
                    aplicado: true,
                    fromCache: Boolean(ocrRes.fromCache),
                    motor: ocrRes.motor,
                    idioma: ocrRes.idioma,
                    calidadOcr: ocrRes.calidadOcr,
                    confianzaPromedio: ocrRes.confianzaPromedio,
                    paginasProcesadas: ocrRes.paginasProcesadas,
                    paginasTruncadas: Boolean(ocrRes.paginasTruncadas),
                    requiereRevisionHumana: Boolean(ocrRes.requiereRevisionHumana),
                    rutaDerivado: ocrRes.rutaDerivado,
                    hashDerivado: ocrRes.hashDerivado,
                    duracionMs: ocrRes.duracionMs || 0
                };
                ocrResumen.push({
                    archivo: fileName,
                    hashFisico,
                    ...ocrMetadata
                });
            }
        }

        documentosEntrada.push({
            hashFisico,
            storageLocator: fullPath,
            tamanoBytes: buf.length,
            pages,
            extractionError,
            ocrMetadata
        });
    }

    const llmBaseUrl = String(process.env.OPENAI_BASE_URL || '').trim().replace(/\/+$/, '');
    const llmModel = String(process.env.OPENAI_MODEL || 'qwen2.5:3b').trim();
    const llmProvider = llmBaseUrl ? async ({ systemPrompt, userPayload, timeoutMs }) => {
        const resp = await fetch(`${llmBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${process.env.OPENAI_API_KEY || 'ollama'}`
            },
            body: JSON.stringify({
                model: llmModel,
                temperature: 0,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPayload }
                ]
            }),
            signal: AbortSignal.timeout(Math.min(Math.max(timeoutMs || 25000, 8000), 28000))
        });
        if (!resp.ok) throw new Error(`OLLAMA_HTTP_${resp.status}`);
        const data = await resp.json();
        return data?.choices?.[0]?.message?.content || '';
    } : null;

    const { useCase, repository } = createAnalizarExpedienteUseCase({
        db,
        dbPath,
        expedienteRepository,
        llmEnabled: Boolean(llmProvider),
        llmProvider
    });

    if (typeof onProgress === 'function') {
        try { await onProgress(92, 'Motor V2'); } catch (_e) {}
    }

    const analysisResult = await useCase.ejecutar({
        solicitudId,
        codigoContrato,
        numeroCuentaSolicitada: cuentaNum,
        cuentasSolicitadas: cuentasLista.length > 0 ? cuentasLista : cuentaNum,
        aplicarPoliticaCuentasCobro: cuentasLista.length > 0,
        documentosEntrada,
        expectedVersion
    });

    // Registrar relación original -> derivado verificable (sin provocar falsos conflictos)
    if (Array.isArray(derivados) && derivados.length > 0) {
        repository.registrarArchivosDerivados(analysisResult.expedienteId, derivados);
    }

    return Object.freeze({
        expedienteId: analysisResult.expedienteId,
        solicitudId,
        codigoContrato: analysisResult.codigoContrato,
        numeroCuentaSolicitada: cuentaNum,
        inventarioVersion: analysisResult.inventarioVersion,
        versionConcurrencia: analysisResult.persistencia.versionConcurrencia,
        snapshotHash: analysisResult.persistencia.snapshotHash,
        idempotentNoOp: analysisResult.persistencia.idempotentNoOp,
        ocrResumen,
        analysisResult,
        repository
    });
}

/**
 * Gate Fail-Closed obligatorio para sia-worker.js antes de invocar cualquier adaptador SIA.
 * Verifica los 10 controles de integridad, contrato, cuenta, versión de snapshot,
 * completitud, conflictos, seguridad, autorización humana, existencia/hash en disco y tamaño.
 */
async function evaluarGateCargaSia({
    solicitudId,
    codigoContrato,
    numeroCuentaSolicitada,
    expedienteId = null,
    expectedVersion = null,
    expectedSnapshotHash = null,
    allowedRootDir = null,
    maxSizeBytes = DEFAULT_MAX_SIZE_BYTES,
    repository,
    autorizacionPrueba = null
}) {
    if (!repository) {
        throw new Error('evaluarGateCargaSia requiere repository');
    }

    const cuentaEsperada = parseCuentaSolicitada(numeroCuentaSolicitada);
    const contratoEsperado = normalizeContractCode(codigoContrato);

    // 1. Cargar expediente persistido (única fuente de verdad)
    const persisted = expedienteId
        ? await repository.obtenerAnalisisPorExpedienteId(expedienteId)
        : await repository.obtenerAnalisisPorSolicitud(solicitudId, cuentaEsperada);

    if (!persisted || !persisted.analysisSnapshot) {
        return Object.freeze({
            permitido: false,
            yaCargado: false,
            estadoOperacional: OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL,
            motivosBloqueo: Object.freeze(['EXPEDIENTE_NOT_FOUND']),
            archivosAutorizados: null
        });
    }

    const motivos = [];
    let estadoOperacional = OPERATIONAL_STATUS.BLOQUEO_DOCUMENTAL;
    const snap = persisted.analysisSnapshot;

    // 2. Identidad contractual y cuenta coinciden exactamente con la solicitud
    if (contratoEsperado && normalizeContractCode(persisted.codigoContrato) !== contratoEsperado) {
        motivos.push(`CONTRACT_MISMATCH_EXPEDIENTE:expected=${contratoEsperado}:persisted=${persisted.codigoContrato}`);
    }
    if (cuentaEsperada !== null && persisted.numeroCuenta !== cuentaEsperada) {
        motivos.push(`ACCOUNT_MISMATCH_EXPEDIENTE:expected=${cuentaEsperada}:persisted=${persisted.numeroCuenta}`);
    }

    // 3. Rechazo estricto de snapshots obsoletos
    if (expectedVersion !== null && expectedVersion !== undefined && persisted.versionConcurrencia !== expectedVersion) {
        motivos.push(`STALE_SNAPSHOT_VERSION:expected=${expectedVersion}:actual=${persisted.versionConcurrencia}`);
        estadoOperacional = OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE;
    }
    if (expectedSnapshotHash && persisted.snapshotHash && persisted.snapshotHash !== expectedSnapshotHash) {
        motivos.push('STALE_SNAPSHOT_HASH_MISMATCH');
        estadoOperacional = OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE;
    }

    // 4. Completitud, bloqueos, conflictos, contradicciones, seguridad y aptitud técnica
    const evalEst = snap.evaluacionEstado || {};
    if (!persisted.completo || persisted.bloqueado || !evalEst.completitudFinal?.completo) {
        for (const m of (evalEst.completitudFinal?.motivosBloqueo || ['EXPEDIENTE_INCOMPLETE_OR_BLOCKED'])) {
            motivos.push(m);
        }
    }
    if (!evalEst.aptitudCargaSia?.aptoTecnicoParaCarga) {
        motivos.push('NOT_TECHNICALLY_READY_FOR_SIA');
    }
    if ((evalEst.conflictosPendientes || []).length > 0) {
        motivos.push('OPEN_VERSION_CONFLICTS');
    }
    if ((evalEst.integridadEvidencias?.alertasSeguridad || 0) > 0) {
        motivos.push('UNRESOLVED_SECURITY_ALERTS');
    }
    if ((evalEst.integridadEvidencias?.contradiccionesMateriales || 0) > 0) {
        motivos.push('UNRESOLVED_MATERIAL_CONTRADICTIONS');
    }

    // 5. Verificar autorización humana exigible (nunca simulada automáticamente en producción)
    const decisiones = persisted.decisionesHumanas || [];
    const autorizacionPersistida = decisiones.find(d =>
        d.tipoDecision === 'AUTORIZACION_CARGA_SIA'
        && d.versionAfectada === persisted.versionConcurrencia
        && d.responsable
        && d.motivo
    );
    const autorizacionEfectiva = autorizacionPersistida
        || (autorizacionPrueba && autorizacionPrueba.tipoDecision === 'AUTORIZACION_CARGA_SIA'
            && autorizacionPrueba.versionAfectada === persisted.versionConcurrencia
            && autorizacionPrueba.responsable
            && autorizacionPrueba.motivo
            ? autorizacionPrueba
            : null);

    if (motivos.length === 0 && !autorizacionEfectiva) {
        motivos.push('MISSING_EXPLICIT_HUMAN_AUTHORIZATION_FOR_SIA_UPLOAD');
        estadoOperacional = OPERATIONAL_STATUS.APTO_TECNICO_SIN_AUTORIZACION;
    }

    // 6. Verificar selección activa, trazabilidad original -> derivado, path safety, SHA-256 en disco y tamaño
    const derivadosByOriginalHash = new Map(
        (persisted.archivosDerivados || []).map(d => [d.hashOriginal, d])
    );
    const archivosAutorizados = {};

    if (motivos.length === 0) {
        const cuentaKey = persisted.numeroCuenta !== null ? `CUENTA_${persisted.numeroCuenta}` : 'GLOBAL';
        for (const reqSlot of SIA_REQUIRED_UPLOAD_SLOTS) {
            const slotKey = `${reqSlot.tipo}::${cuentaKey}`;
            const slotInfo = snap.seleccionActivaPorSlot?.[slotKey];
            if (!slotInfo || (slotInfo.estadoSlot !== 'PERTINENT_OK' && slotInfo.estadoSlot !== 'COMPLEMENTARY_PAYMENTS_OK' && slotInfo.estadoSlot !== 'HUMAN_RESOLVED_OK') || !slotInfo.activo) {
                motivos.push(`MISSING_OR_BLOCKED_SIA_SLOT:${slotKey}`);
                continue;
            }

            const hashOriginal = slotInfo.activo.hashFisico;
            const derivado = derivadosByOriginalHash.get(hashOriginal);
            let targetPath = slotInfo.activo.storageLocator;
            let expectedHashOnDisk = hashOriginal;

            if (derivado) {
                if (!derivado.integridadDerivadoOk || !derivado.cumpleLimiteTamano || !derivado.rutaDerivado) {
                    motivos.push(`INVALID_DERIVED_FILE:${reqSlot.tipo}`);
                    continue;
                }
                targetPath = derivado.rutaDerivado;
                expectedHashOnDisk = derivado.hashDerivado;
            }

            try {
                const safePath = validatePathWithinRoot(targetPath, allowedRootDir);
                if (!fs.existsSync(safePath)) {
                    motivos.push(`SELECTED_FILE_MISSING_ON_DISK:${reqSlot.tipo}`);
                    estadoOperacional = OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE;
                    continue;
                }
                const stat = fs.statSync(safePath);
                if (stat.size > maxSizeBytes) {
                    motivos.push(`SELECTED_FILE_EXCEEDS_MAX_SIZE:${reqSlot.tipo}`);
                    continue;
                }
                const actualHash = computeFileSha256(safePath);
                if (actualHash !== expectedHashOnDisk) {
                    motivos.push(`SELECTED_FILE_HASH_TAMPERED_OR_MODIFIED:${reqSlot.tipo}`);
                    estadoOperacional = OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE;
                    continue;
                }

                archivosAutorizados[reqSlot.key] = {
                    ruta: safePath,
                    hashOriginal,
                    hashEnDisco: actualHash,
                    segmentId: slotInfo.activo.segmentId,
                    metodoTransformacion: derivado ? derivado.metodoTransformacion : 'NONE'
                };
            } catch (err) {
                motivos.push(`FILE_SECURITY_CHECK_FAILED:${reqSlot.tipo}:${err.message}`);
                estadoOperacional = OPERATIONAL_STATUS.ERROR_TECNICO_PERMANENTE;
            }
        }
    }

    const uniqueMotivos = Array.from(new Set(motivos));
    if (uniqueMotivos.length > 0) {
        return Object.freeze({
            permitido: false,
            yaCargado: false,
            estadoOperacional,
            expedienteId: persisted.expediente.id,
            versionConcurrencia: persisted.versionConcurrencia,
            snapshotHash: persisted.snapshotHash,
            motivosBloqueo: Object.freeze(uniqueMotivos),
            archivosAutorizados: null
        });
    }

    // 7. Verificar idempotencia de operación de carga (evita cargas duplicadas y reintentos ciegos tras resultado ambiguo)
    const uploadIdempKey = `SIA_UPLOAD::${persisted.expediente.id}::V${persisted.versionConcurrencia}`;
    const prevOp = repository.obtenerOperacionCarga(persisted.expediente.id, persisted.versionConcurrencia, uploadIdempKey);
    if (prevOp && prevOp.estadoOperacion === 'COMPLETADA') {
        return Object.freeze({
            permitido: false,
            yaCargado: true,
            estadoOperacional: OPERATIONAL_STATUS.CARGA_YA_COMPLETADA_IDEMPOTENTE,
            expedienteId: persisted.expediente.id,
            versionConcurrencia: persisted.versionConcurrencia,
            snapshotHash: persisted.snapshotHash,
            motivosBloqueo: Object.freeze([]),
            archivosAutorizados: Object.freeze(archivosAutorizados),
            resultadoPrevio: prevOp.resultado
        });
    }
    if (prevOp && (prevOp.estadoOperacion === 'AMBIGUA_REQUIERE_VERIFICACION' || prevOp.estadoOperacion === 'EN_CURSO')) {
        return Object.freeze({
            permitido: false,
            yaCargado: false,
            resultadoAmbiguoPrevio: true,
            estadoOperacional: 'UPLOAD_OUTCOME_AMBIGUOUS_VERIFY_BEFORE_RETRY',
            expedienteId: persisted.expediente.id,
            versionConcurrencia: persisted.versionConcurrencia,
            snapshotHash: persisted.snapshotHash,
            motivosBloqueo: Object.freeze([`SIA_PREVIOUS_UPLOAD_AMBIGUOUS_VERIFY_BEFORE_RETRY:${prevOp.estadoOperacion}`]),
            archivosAutorizados: null,
            resultadoPrevio: prevOp.resultado
        });
    }

    return Object.freeze({
        permitido: true,
        yaCargado: false,
        estadoOperacional: OPERATIONAL_STATUS.AUTORIZADO_PARA_CARGA,
        expedienteId: persisted.expediente.id,
        versionConcurrencia: persisted.versionConcurrencia,
        snapshotHash: persisted.snapshotHash,
        uploadIdempKey,
        autorizacion: Object.freeze(autorizacionEfectiva),
        motivosBloqueo: Object.freeze([]),
        archivosAutorizados: Object.freeze(archivosAutorizados)
    });
}

/**
 * Adaptador explícito V2 (datosContratoConsolidados) -> V1 (solicitudes.actualizarDatos).
 * Nunca inserta hardcodes ni sobrescribe campos verificados con nulos o datos contradictorios.
 */
function mapConsolidatedV2ToLegacyV1({
    analysisSnapshot,
    versionConcurrencia,
    snapshotHash,
    solicitud = {},
    existingDatos = null
}) {
    const campos = analysisSnapshot?.datosContratoConsolidados?.campos || {};
    const errores = [];

    const requireVerified = (name) => {
        const f = campos[name];
        if (!f || f.estadoValidacion !== 'VERIFIED' || f.valorNormalizado === null || f.valorNormalizado === undefined) {
            errores.push(`FIELD_NOT_VERIFIED:${name}:${f?.estadoValidacion || 'MISSING'}`);
            return null;
        }
        return f;
    };

    const codigoContratoF = requireVerified('codigoContrato');
    const tipoPersonaF = requireVerified('tipoPersona');
    const contratistaF = requireVerified('contratista');
    const identificacionF = requireVerified('identificacion');
    const objetoF = requireVerified('objeto');

    const codigoProcesoF = campos.codigoProceso?.estadoValidacion === 'VERIFIED' ? campos.codigoProceso : null;
    const lugarExpedicionF = campos.lugarExpedicion?.estadoValidacion === 'VERIFIED' ? campos.lugarExpedicion : null;
    const representanteLegalF = campos.representanteLegal?.estadoValidacion === 'VERIFIED' ? campos.representanteLegal : null;

    // Rechazar contradicciones en cualquier campo (incluso opcionales)
    for (const [k, f] of Object.entries(campos)) {
        if (f && f.estadoValidacion === 'CONTRADICTION') {
            errores.push(`FIELD_CONTRADICTION:${k}`);
        }
    }

    if (errores.length > 0) {
        return Object.freeze({
            valido: false,
            errores: Object.freeze(errores),
            datosV1: null
        });
    }

    const tipoPersona = tipoPersonaF.valorNormalizado; // 'natural' | 'juridica'
    const idObj = identificacionF.valorNormalizado; // { tipo, numero }
    const contratistaNombre = contratistaF.valorNormalizado;

    const basePrev = existingDatos && typeof existingDatos === 'object' ? existingDatos : {};
    const preserveIfAbsent = (newVal, prevVal) => (newVal !== null && newVal !== undefined ? newVal : (prevVal ?? null));

    const datosV1 = {
        ...basePrev,
        tipo: tipoPersona,
        codigoContrato: codigoContratoF.valorNormalizado,
        codigoProceso: preserveIfAbsent(codigoProcesoF?.valorNormalizado || null, basePrev.codigoProceso),
        contratista: contratistaNombre,
        nombre: contratistaNombre,
        empresa: tipoPersona === 'juridica' ? contratistaNombre : contratistaNombre,
        nit: idObj.tipo === 'NIT' ? idObj.numero : preserveIfAbsent(null, basePrev.nit),
        cedula: idObj.tipo !== 'NIT' ? idObj.numero : preserveIfAbsent(null, basePrev.cedula),
        tipoIdentificacion: idObj.tipo,
        identificacion: idObj.numero,
        expedicion: preserveIfAbsent(lugarExpedicionF?.valorNormalizado || null, basePrev.expedicion),
        representante: tipoPersona === 'juridica'
            ? preserveIfAbsent(representanteLegalF?.valorNormalizado || null, basePrev.representante)
            : contratistaNombre,
        objeto: objetoF.valorNormalizado,
        fechaInicioContrato: analysisSnapshot.datosContratoConsolidados?.fechaInicioContrato || null,
        numeroPago: solicitud.numero_pago ?? analysisSnapshot.numeroCuentaSolicitada ?? basePrev.numeroPago ?? null,
        numeroActa: solicitud.numero_acta ?? basePrev.numeroActa ?? null,
        _trazabilidadV2: {
            expedienteId: analysisSnapshot.expedienteId,
            inventarioVersion: analysisSnapshot.inventarioVersion,
            versionConcurrencia,
            snapshotHash,
            fuentesPorCampo: Object.fromEntries(
                Object.entries(campos)
                    .filter(([, f]) => f && f.fuentePrimaria)
                    .map(([k, f]) => [k, {
                        tipoDocumental: f.fuentePrimaria.tipoDocumental,
                        hashFisico: f.fuentePrimaria.hashFisico,
                        pagina: f.fuentePrimaria.pagina,
                        regla: f.reglaConsolidacion,
                        estadoValidacion: f.estadoValidacion
                    }])
            )
        }
    };

    return Object.freeze({
        valido: true,
        errores: Object.freeze([]),
        datosV1: Object.freeze(datosV1)
    });
}

function createSharedRepositoryFromDatabaseModule(databaseModule) {
    const dbInstance = databaseModule.getDb();
    return new SqliteExpedienteRepository({ db: dbInstance });
}

module.exports = {
    analizarExpedienteDesdeDirectorio,
    evaluarGateCargaSia,
    mapConsolidatedV2ToLegacyV1,
    createSharedRepositoryFromDatabaseModule,
    validatePathWithinRoot,
    sanitizePathSegment,
    resolveSolicitudDownloadDir,
    listSolicitudLocalPdfs,
    computeFileSha256,
    parseCuentaSolicitada,
    parseCuentasSolicitadas,
    assertExternalAccessPolicy,
    OPERATIONAL_STATUS,
    SIA_REQUIRED_UPLOAD_SLOTS
};
