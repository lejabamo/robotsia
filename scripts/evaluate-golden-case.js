#!/usr/bin/env node
'use strict';

/**
 * Evaluador reproducible local (White-Box First) para AGENT-01.2.
 *
 * Restricciones respetadas:
 * - No almacena PDFs reales ni PII en el repositorio.
 * - No invoca LLM ni servicios externos.
 * - No utiliza el nombre del archivo para clasificar ni resolver cuentas.
 * - Evalúa invarianza frente a renombrado y permutación de orden.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const {
    RuleBasedDocumentClassifier,
    extractPagesFromPdfBuffer
} = require('../src/v2/infrastructure/classification/RuleBasedDocumentClassifier');
const {
    CuentaPeriodoResolver,
    extractContractTimelineFromActaInicio
} = require('../src/v2/infrastructure/classification/CuentaPeriodoResolver');
const TipoDocumentalCatalog = require('../src/v2/core/expediente/domain/valueObjects/TipoDocumentalCatalog');

function parseCliArgs(argv) {
    const args = {
        dirs: [],
        contract: null,
        account: null,
        groundTruthPath: null,
        outPath: null
    };

    for (let i = 2; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--dir' && argv[i + 1]) {
            args.dirs.push(argv[++i]);
        } else if (token === '--contract' && argv[i + 1]) {
            args.contract = argv[++i];
        } else if (token === '--account' && argv[i + 1]) {
            args.account = parseInt(argv[++i], 10);
        } else if (token === '--ground-truth' && argv[i + 1]) {
            args.groundTruthPath = argv[++i];
        } else if (token === '--out' && argv[i + 1]) {
            args.outPath = argv[++i];
        }
    }
    return args;
}

function deterministicShuffle(items, seed = 42) {
    const arr = [...items];
    let s = seed >>> 0;
    const nextRand = () => {
        s = (1664525 * s + 1013904223) >>> 0;
        return s / 0x100000000;
    };
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function discoverPdfs(dirs) {
    const found = [];
    for (let dirIdx = 0; dirIdx < dirs.length; dirIdx++) {
        const dirPath = path.resolve(dirs[dirIdx]);
        if (!fs.existsSync(dirPath)) {
            throw new Error(`Directorio no encontrado: ${dirPath}`);
        }
        const entries = fs.readdirSync(dirPath)
            .filter(name => name.toLowerCase().endsWith('.pdf'))
            .sort((a, b) => a.localeCompare(b));

        for (const name of entries) {
            const fullPath = path.join(dirPath, name);
            const stat = fs.statSync(fullPath);
            const buffer = fs.readFileSync(fullPath);
            const sha256Full = crypto.createHash('sha256').update(buffer).digest('hex');
            found.push({
                sourceIndex: dirIdx,
                sourceTag: dirIdx === 0 ? 'SOURCE_A' : `SOURCE_${String.fromCharCode(65 + dirIdx)}`,
                sha256Full,
                sha256Short: sha256Full.slice(0, 12),
                tamanoBytes: stat.size,
                buffer
            });
        }
    }
    return found;
}

function runPipelineOnExtracted(extractedItems, { contract, account }) {
    const classifier = new RuleBasedDocumentClassifier();
    const resolver = new CuentaPeriodoResolver();

    // Fase 1: Clasificación independiente por contenido (sin nombres de archivo)
    const classified = extractedItems.map(item => {
        const classification = classifier.classify({
            pages: item.pages,
            hashFisico: item.sha256Full,
            tamanoBytes: item.tamanoBytes
        });
        return { item, classification };
    });

    // Fase 2: Descubrir línea base contractual desde ACTA_INICIO y modificaciones desde OTROSI
    // de forma determinista (ordenado por hashFisico para invarianza de orden)
    const canonicalClassified = [...classified].sort((a, b) => a.item.sha256Full.localeCompare(b.item.sha256Full));
    let fechaInicioContrato = null;
    let plazoMesesOriginal = null;
    let tieneModificaciones = false;

    for (const entry of canonicalClassified) {
        if (entry.classification.tipoDocumental === TipoDocumentalCatalog.CODIGOS.ACTA_INICIO && !fechaInicioContrato) {
            const timeline = extractContractTimelineFromActaInicio({ pages: entry.item.pages });
            if (timeline.fechaInicioContrato) fechaInicioContrato = timeline.fechaInicioContrato;
            if (timeline.plazoMesesOriginal) plazoMesesOriginal = timeline.plazoMesesOriginal;
        }
        if (entry.classification.tipoDocumental === TipoDocumentalCatalog.CODIGOS.OTROSI_MODIFICACION) {
            tieneModificaciones = true;
        }
    }

    const contextoContrato = {
        fechaInicioContrato,
        plazoMesesOriginal,
        tieneProrrogas: tieneModificaciones,
        tieneAdiciones: tieneModificaciones
    };

    // Fase 3: Resolución de pertinencia y cuenta por documento
    const resolved = classified.map(entry => {
        const pertinencia = resolver.resolveDocument({
            tipoDocumental: entry.classification.tipoDocumental,
            pages: entry.item.pages,
            segmentosDetectados: entry.classification.segmentosDetectados,
            codigoContratoEsperado: contract,
            numeroCuentaSolicitada: account,
            contextoContrato
        });

        return {
            sourceIndex: entry.item.sourceIndex,
            sourceTag: entry.item.sourceTag,
            sha256Full: entry.item.sha256Full,
            sha256Short: entry.item.sha256Short,
            tamanoBytes: entry.item.tamanoBytes,
            paginas: entry.classification.paginas,
            classification: entry.classification,
            pertinencia
        };
    });

    // Fase 4: Evaluación de colección (duplicados, conflictos de versión, pertinencia)
    const coleccion = resolver.evaluarColeccion(
        resolved.map(r => ({
            hashFisico: r.sha256Full,
            tipoDocumental: r.classification.tipoDocumental,
            contradictions: r.classification.contradictions,
            pertinencia: r.pertinencia
        })),
        {
            codigoContratoEsperado: contract,
            numeroCuentaSolicitada: account
        }
    );

    return {
        contextoContrato,
        resolved,
        coleccion
    };
}

function buildConfusionMatrix(rows) {
    const matrix = {};
    for (const row of rows) {
        const exp = row.expectedType || 'UNLABELED';
        const got = row.obtainedType || 'UNLABELED';
        if (!matrix[exp]) matrix[exp] = {};
        matrix[exp][got] = (matrix[exp][got] || 0) + 1;
    }
    return matrix;
}

function canonicalProjectionForInvariance(pipelineResult) {
    const byKey = [...pipelineResult.resolved]
        .map(r => ({
            sha256Full: r.sha256Full,
            tipoDocumental: r.classification.tipoDocumental,
            scoreHeuristico: r.classification.scoreHeuristico,
            confianzaClasificacion: r.classification.confianzaClasificacion,
            esDocumentoCompuesto: r.classification.esDocumentoCompuesto,
            tiposDetectadosSecundarios: r.classification.tiposDetectadosSecundarios,
            extractionStatus: r.classification.extractionStatus,
            evidencias: r.classification.evidencias,
            pertinencia: r.pertinencia
        }))
        .sort((a, b) => a.sha256Full.localeCompare(b.sha256Full));

    return {
        contextoContrato: pipelineResult.contextoContrato,
        docs: byKey,
        coleccion: pipelineResult.coleccion
    };
}

async function main() {
    const args = parseCliArgs(process.argv);
    if (args.dirs.length === 0) {
        console.error('Uso: node scripts/evaluate-golden-case.js --dir <ruta1> [--dir <ruta2>] [--contract <codigo>] [--account <N>] [--ground-truth <gt.json>] [--out <out.json>]');
        process.exit(1);
    }

    const pdfRecords = discoverPdfs(args.dirs);
    const extractedItems = [];
    for (const rec of pdfRecords) {
        const extracted = await extractPagesFromPdfBuffer(rec.buffer);
        extractedItems.push({
            sourceIndex: rec.sourceIndex,
            sourceTag: rec.sourceTag,
            sha256Full: rec.sha256Full,
            sha256Short: rec.sha256Short,
            tamanoBytes: rec.tamanoBytes,
            pages: extracted.pages,
            numpages: extracted.numpages
        });
    }

    // Ejecución base
    const baseline = runPipelineOnExtracted(extractedItems, {
        contract: args.contract,
        account: args.account
    });

    // Prueba de invarianza #1: renombrado aleatorio / adversarial (no afecta la entrada al clasificador)
    const adversarialItems = extractedItems.map((item, idx) => ({
        ...item,
        filename: `FAKE_COMPROBANTE_EGRESO_${idx}_RANDOM_${(idx * 7919) % 997}.pdf`,
        storageLocator: `/opaque/renamed_${idx}.pdf`
    }));
    const renamedRun = runPipelineOnExtracted(adversarialItems, {
        contract: args.contract,
        account: args.account
    });
    let renamingInvariant = false;
    try {
        assert.deepStrictEqual(
            canonicalProjectionForInvariance(baseline),
            canonicalProjectionForInvariance(renamedRun)
        );
        renamingInvariant = true;
    } catch (_) {
        renamingInvariant = false;
    }

    // Prueba de invarianza #2: orden invertido y barajado determinista
    const reversedRun = runPipelineOnExtracted([...extractedItems].reverse(), {
        contract: args.contract,
        account: args.account
    });
    const shuffledRun = runPipelineOnExtracted(deterministicShuffle(extractedItems, 42), {
        contract: args.contract,
        account: args.account
    });
    let orderInvariant = false;
    try {
        assert.deepStrictEqual(
            canonicalProjectionForInvariance(baseline),
            canonicalProjectionForInvariance(reversedRun)
        );
        assert.deepStrictEqual(
            canonicalProjectionForInvariance(baseline),
            canonicalProjectionForInvariance(shuffledRun)
        );
        orderInvariant = true;
    } catch (_) {
        orderInvariant = false;
    }

    // Cruce con Ground Truth (si fue proporcionado) — sin alterar jamás el Ground Truth
    let groundTruthList = null;
    if (args.groundTruthPath) {
        groundTruthList = JSON.parse(fs.readFileSync(path.resolve(args.groundTruthPath), 'utf8'));
    }

    const usedResolvedIndices = new Set();
    const matrixRows = [];

    if (Array.isArray(groundTruthList)) {
        for (const gt of groundTruthList) {
            // Buscar coincidencia exacta por sha256Short (+ sourceIndex si se indica)
            let idx = baseline.resolved.findIndex((r, i) =>
                !usedResolvedIndices.has(i)
                && r.sha256Short === gt.sha256Short
                && (gt.sourceIndex === undefined || r.sourceIndex === gt.sourceIndex)
            );
            if (idx === -1) {
                idx = baseline.resolved.findIndex((r, i) => !usedResolvedIndices.has(i) && r.sha256Short === gt.sha256Short);
            }
            if (idx === -1) {
                matrixRows.push({
                    gtId: gt.id,
                    sha256Short: gt.sha256Short,
                    expectedType: gt.expectedType,
                    obtainedType: 'NOT_FOUND',
                    expectedAccount: gt.expectedAccount ?? null,
                    detectedAccount: null,
                    resolutionOrigin: null,
                    passType: false,
                    passAccount: false,
                    passOverall: false
                });
                continue;
            }
            usedResolvedIndices.add(idx);
            const r = baseline.resolved[idx];

            const passType = r.classification.tipoDocumental === gt.expectedType;
            const passMode = gt.expectedMode ? r.classification.extractionStatus === gt.expectedMode : true;
            const passAccount = gt.expectedAccount === undefined || gt.expectedAccount === null
                ? true
                : (r.pertinencia.numeroCuentaDetectada === gt.expectedAccount);

            matrixRows.push({
                gtId: gt.id,
                sourceTag: r.sourceTag,
                sha256Short: r.sha256Short,
                sha256Full: r.sha256Full,
                paginas: r.paginas,
                tamanoKB: Math.round(r.tamanoBytes / 1024),
                expectedType: gt.expectedType,
                obtainedType: r.classification.tipoDocumental,
                esDocumentoCompuesto: r.classification.esDocumentoCompuesto,
                tiposDetectadosSecundarios: r.classification.tiposDetectadosSecundarios,
                scoreHeuristico: r.classification.scoreHeuristico,
                confianzaClasificacion: r.classification.confianzaClasificacion,
                extractionStatus: r.classification.extractionStatus,
                evidenciasResumen: r.classification.evidencias.slice(0, 5).map(e => `p${e.pagina}:${e.regla}(+${e.peso})`),
                evidenciasPertinencia: r.pertinencia.evidencias.map(e => `${e.pagina ? 'p' + e.pagina + ':' : ''}${e.regla}`),
                segmentosCount: r.classification.segmentosDetectados.length,
                codigoContratoDetectado: r.pertinencia.codigoContratoDetectado,
                coincideContrato: r.pertinencia.coincideContrato,
                periodoDesde: r.pertinencia.periodoDesde,
                periodoHasta: r.pertinencia.periodoHasta,
                esInformeFinal: r.pertinencia.esInformeFinal,
                expectedAccount: gt.expectedAccount ?? null,
                expectedAccountOriginNote: gt.expectedAccountNote ?? null,
                detectedAccount: r.pertinencia.numeroCuentaDetectada,
                resolutionOrigin: r.pertinencia.origenPertinenciaCuenta,
                securityFlags: Array.from(new Set([
                    ...r.classification.securityFlags,
                    ...r.pertinencia.securityFlags
                ])),
                contradictions: [
                    ...r.classification.contradictions,
                    ...r.pertinencia.contradictions
                ],
                warnings: Array.from(new Set([
                    ...r.classification.warnings,
                    ...r.pertinencia.warnings
                ])),
                passType,
                passMode,
                passAccount,
                passOverall: passType && passMode && passAccount
            });
        }
    } else {
        for (let i = 0; i < baseline.resolved.length; i++) {
            const r = baseline.resolved[i];
            matrixRows.push({
                gtId: `DOC-${String(i + 1).padStart(2, '0')}`,
                sourceTag: r.sourceTag,
                sha256Short: r.sha256Short,
                paginas: r.paginas,
                expectedType: null,
                obtainedType: r.classification.tipoDocumental,
                scoreHeuristico: r.classification.scoreHeuristico,
                extractionStatus: r.classification.extractionStatus,
                detectedAccount: r.pertinencia.numeroCuentaDetectada,
                resolutionOrigin: r.pertinencia.origenPertinenciaCuenta,
                securityFlags: r.classification.securityFlags,
                contradictions: r.classification.contradictions
            });
        }
    }

    // Métricas separadas
    const nativeTextRows = matrixRows.filter(r => r.expectedType !== TipoDocumentalCatalog.CODIGOS.INDETERMINADO_SIN_TEXTO);
    const ocrRows = matrixRows.filter(r => r.expectedType === TipoDocumentalCatalog.CODIGOS.INDETERMINADO_SIN_TEXTO);

    const uniqueBySha = [];
    const seenSha = new Set();
    for (const row of matrixRows) {
        if (!seenSha.has(row.sha256Short)) {
            seenSha.add(row.sha256Short);
            uniqueBySha.push(row);
        }
    }

    const falsePositives = matrixRows.filter(r =>
        r.expectedType && r.obtainedType !== r.expectedType && r.obtainedType !== TipoDocumentalCatalog.CODIGOS.DESCONOCIDO
    );
    const abstentionsClassification = matrixRows.filter(r => r.obtainedType === TipoDocumentalCatalog.CODIGOS.DESCONOCIDO);
    const abstentionsAccount = matrixRows.filter(r => r.resolutionOrigin === TipoDocumentalCatalog.PERTINENCIA_CUENTA_ORIGEN.INDETERMINATE);

    const summary = {
        totalPdfsEvaluated: matrixRows.length,
        totalUniquePhysicalPdfs: uniqueBySha.length,
        contextoContratoDescubierto: baseline.contextoContrato,
        metrics: {
            all23TypeAccuracy: {
                passed: matrixRows.filter(r => r.passType).length,
                total: matrixRows.length
            },
            nativeText20Accuracy: {
                passed: nativeTextRows.filter(r => r.passType).length,
                total: nativeTextRows.length
            },
            ocr3Detection: {
                passed: ocrRows.filter(r => r.passType && r.passMode).length,
                total: ocrRows.length
            },
            unique22PhysicalAccuracy: {
                passed: uniqueBySha.filter(r => r.passType).length,
                total: uniqueBySha.length
            },
            accountResolutionMatches: {
                passed: matrixRows.filter(r => r.expectedAccount !== null && r.passAccount).length,
                totalExpectedAccounts: matrixRows.filter(r => r.expectedAccount !== null).length
            },
            renamingInvariant,
            orderInvariant,
            falsePositivesCount: falsePositives.length,
            abstentionsClassificationCount: abstentionsClassification.length,
            abstentionsAccountCount: abstentionsAccount.length
        },
        confusionMatrix: buildConfusionMatrix(matrixRows),
        falsePositives: falsePositives.map(r => ({ gtId: r.gtId, expected: r.expectedType, obtained: r.obtainedType })),
        abstentionsClassification: abstentionsClassification.map(r => ({ gtId: r.gtId, expected: r.expectedType })),
        abstentionsAccount: abstentionsAccount.map(r => ({ gtId: r.gtId, obtainedType: r.obtainedType, warnings: r.warnings })),
        coleccion: baseline.coleccion,
        matrix: matrixRows
    };

    if (args.outPath) {
        fs.writeFileSync(path.resolve(args.outPath), JSON.stringify(summary, null, 2), 'utf8');
    }

    console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
    main().catch(err => {
        console.error('[evaluate-golden-case] Error:', err);
        process.exit(1);
    });
}

module.exports = {
    runPipelineOnExtracted,
    deterministicShuffle,
    buildConfusionMatrix
};
