const { AnalizarExpedienteDocumentalUseCase } = require('../../core/expediente/application/AnalizarExpedienteDocumentalUseCase');
const { RuleBasedDocumentClassifier } = require('../classification/RuleBasedDocumentClassifier');
const {
    CuentaPeriodoResolver,
    extractContractTimelineFromActaInicio
} = require('../classification/CuentaPeriodoResolver');
const { ContractMetadataExtractor } = require('../extraction/ContractMetadataExtractor');
const { SafeLlmDocumentAdapter } = require('../extraction/SafeLlmDocumentAdapter');
const { PdfDocumentExtractor } = require('../extraction/PdfDocumentExtractor');
const { SqliteExpedienteRepository } = require('../persistence/SqliteExpedienteRepository');

/**
 * Factory de infraestructura que ensambla AnalizarExpedienteDocumentalUseCase
 * manteniendo el núcleo de aplicación 100% libre de dependencias de infraestructura.
 * SafeLlmDocumentAdapter permanece deshabilitado por defecto (White-Box First).
 */
function createAnalizarExpedienteUseCase({
    db = null,
    dbPath = null,
    expedienteRepository = null,
    llmEnabled = false,
    llmProvider = null
} = {}) {
    const repo = expedienteRepository || new SqliteExpedienteRepository({ db, dbPath });
    const classifier = new RuleBasedDocumentClassifier();
    const periodResolver = new CuentaPeriodoResolver();
    const metadataExtractor = new ContractMetadataExtractor();
    const safeLlmAdapter = new SafeLlmDocumentAdapter({
        enabled: Boolean(llmEnabled),
        provider: llmProvider
    });
    const pdfDocumentExtractor = new PdfDocumentExtractor({
        nativeParser: async (ref) => ref,
        deterministicExtractor: metadataExtractor,
        safeLlmAdapter
    });

    const useCase = new AnalizarExpedienteDocumentalUseCase({
        expedienteRepository: repo,
        classifier,
        periodResolver,
        metadataExtractor,
        pdfDocumentExtractor,
        extractTimelineFn: extractContractTimelineFromActaInicio
    });

    return { useCase, repository: repo };
}

module.exports = { createAnalizarExpedienteUseCase };
