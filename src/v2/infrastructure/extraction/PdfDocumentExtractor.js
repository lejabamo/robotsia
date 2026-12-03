const { FIELD_VALIDATION_STATUS } = require('./ContractMetadataExtractor');

class PdfDocumentExtractor {
    constructor({
        nativeParser,
        ocrAdapter = null,
        llmAdapter = null,
        deterministicExtractor = null,
        safeLlmAdapter = null,
        minAlphanumericChars = 15
    }) {
        this.nativeParser = nativeParser;
        this.ocrAdapter = ocrAdapter;
        this.llmAdapter = llmAdapter;
        this.deterministicExtractor = deterministicExtractor;
        this.safeLlmAdapter = safeLlmAdapter;
        this.minAlphanumericChars = minAlphanumericChars;
    }

    async extract({ documentId, storageRef, schema = [], segmentosDetectados = [] }) {
        let textContent = '';
        let pages = [];
        let processingType = 'NATIVE_TEXT';
        const errors = [];

        // 1. Intentar parseo nativo
        try {
            const result = await this.nativeParser(storageRef);
            if (Array.isArray(result?.pages) && result.pages.length > 0) {
                pages = result.pages.map((p, idx) => ({
                    pageNumber: typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : idx + 1,
                    text: typeof p === 'string' ? p : (p.text || '')
                }));
                textContent = (typeof result.text === 'string' ? result.text : pages.map(p => p.text).join('\n')).trim();
            } else {
                textContent = String(result?.text || '').trim();
                pages = textContent ? [{ pageNumber: 1, text: textContent }] : [];
            }
        } catch (err) {
            errors.push(err.message);
            return this._buildErrorResult(documentId, storageRef, errors);
        }

        // 2. Modo White-Box First (ContractMetadataExtractor + SafeLlmDocumentAdapter opcional)
        if (this.deterministicExtractor) {
            return this._extractWhiteBoxFirst({
                documentId,
                storageRef,
                schema,
                segmentosDetectados,
                textContent,
                pages
            });
        }

        // 3. Modo legado compatible con contrato SDD-04 (preserva 100% de pruebas existentes)
        if (textContent.length < 10) {
            if (!this.ocrAdapter) {
                return {
                    documentId,
                    storageRef,
                    processingType: 'NONE',
                    status: 'NEEDS_OCR',
                    extractedFields: {},
                    warnings: ['NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR'],
                    errors: []
                };
            }
            try {
                processingType = 'OCR';
                const result = await this.ocrAdapter(storageRef);
                textContent = String(result?.text || '').trim();
            } catch (err) {
                errors.push(err.message);
                return this._buildErrorResult(documentId, storageRef, errors);
            }
        }

        if (textContent.length === 0) {
            return {
                documentId,
                storageRef,
                processingType,
                status: 'SUCCESS',
                extractedFields: {},
                warnings: ['No se detectó contenido semántico'],
                errors: []
            };
        }

        try {
            const llmResult = await this.llmAdapter(textContent, schema);
            return {
                documentId,
                storageRef,
                processingType,
                status: llmResult.status,
                extractedFields: llmResult.fields || {},
                warnings: llmResult.warnings || [],
                errors: []
            };
        } catch (err) {
            errors.push(err.message);
            return this._buildErrorResult(documentId, storageRef, errors);
        }
    }

    async _extractWhiteBoxFirst({
        documentId,
        storageRef,
        schema,
        segmentosDetectados,
        textContent,
        pages
    }) {
        let processingType = 'NATIVE_TEXT';
        let workingText = textContent;
        let workingPages = pages;

        const countAlnum = (txt) => String(txt || '').replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ]/g, '').length;

        // Si el texto nativo es insuficiente, intentar OCR solo si fue inyectado; de lo contrario NEEDS_OCR
        if (countAlnum(workingText) < this.minAlphanumericChars) {
            if (!this.ocrAdapter) {
                return {
                    documentId,
                    storageRef,
                    processingType: 'NONE',
                    status: 'NEEDS_OCR',
                    extractedFields: {},
                    warnings: ['NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR'],
                    errors: [],
                    securityFlags: [],
                    contradictions: []
                };
            }
            try {
                processingType = 'OCR';
                const ocrResult = await this.ocrAdapter(storageRef);
                if (Array.isArray(ocrResult?.pages) && ocrResult.pages.length > 0) {
                    workingPages = ocrResult.pages.map((p, idx) => ({
                        pageNumber: typeof p === 'object' && typeof p.pageNumber === 'number' ? p.pageNumber : idx + 1,
                        text: typeof p === 'string' ? p : (p.text || '')
                    }));
                    workingText = (typeof ocrResult.text === 'string' ? ocrResult.text : workingPages.map(p => p.text).join('\n')).trim();
                } else {
                    workingText = String(ocrResult?.text || '').trim();
                    workingPages = workingText ? [{ pageNumber: 1, text: workingText }] : [];
                }
            } catch (err) {
                return this._buildErrorResult(documentId, storageRef, [err.message]);
            }

            if (countAlnum(workingText) < this.minAlphanumericChars) {
                return {
                    documentId,
                    storageRef,
                    processingType: 'NONE',
                    status: 'NEEDS_OCR',
                    extractedFields: {},
                    warnings: ['NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR'],
                    errors: [],
                    securityFlags: [],
                    contradictions: []
                };
            }
        }

        // Paso 1: Extracción determinista White-Box
        const requestedFields = Array.isArray(schema) && schema.length > 0 ? schema : null;
        const detResult = this.deterministicExtractor.extract({
            pages: workingPages,
            rawText: workingText,
            segmentosDetectados,
            requestedFields
        });

        if (detResult.status === 'NEEDS_OCR') {
            return {
                documentId,
                storageRef,
                processingType: 'NONE',
                status: 'NEEDS_OCR',
                extractedFields: {},
                warnings: [...detResult.warnings],
                errors: [],
                securityFlags: [...detResult.securityFlags],
                contradictions: [...detResult.contradictions]
            };
        }

        const mergedFields = { ...detResult.fields };
        const warnings = [...detResult.warnings];
        const errors = [...detResult.errors];
        const securityFlags = new Set(detResult.securityFlags);
        let status = detResult.status;

        // Paso 2: Fallback opcional con SafeLlmDocumentAdapter (deshabilitado por defecto)
        if (this.safeLlmAdapter && typeof this.safeLlmAdapter.extractMissingFields === 'function') {
            const llmFallback = await this.safeLlmAdapter.extractMissingFields({
                pages: workingPages,
                deterministicFields: detResult.fields,
                requestedFields: requestedFields || Object.keys(detResult.fields)
            });

            for (const f of (llmFallback.securityFlags || [])) securityFlags.add(f);
            for (const w of (llmFallback.warnings || [])) warnings.push(w);
            for (const e of (llmFallback.errors || [])) errors.push(e);

            // Defensa en profundidad: jamás sobrescribir un campo determinista VERIFIED
            for (const [fieldName, fieldVal] of Object.entries(llmFallback.fields || {})) {
                const existing = mergedFields[fieldName];
                if (existing && existing.estadoValidacion === FIELD_VALIDATION_STATUS.VERIFIED) {
                    warnings.push(`EXTRACTOR_BLOCKED_VERIFIED_OVERWRITE:${fieldName}`);
                    continue;
                }
                mergedFields[fieldName] = fieldVal;
                // Cualquier campo cubierto vía LLM mantiene estado NEEDS_REVIEW -> extracción global PARTIAL hasta verificación
                if (status === 'SUCCESS') {
                    status = 'PARTIAL';
                }
            }
        }

        return {
            documentId,
            storageRef,
            processingType,
            status,
            extractedFields: mergedFields,
            warnings: Array.from(new Set(warnings)),
            errors,
            securityFlags: Array.from(securityFlags),
            contradictions: [...detResult.contradictions]
        };
    }

    _buildErrorResult(documentId, storageRef, errors) {
        return {
            documentId,
            storageRef,
            processingType: 'UNKNOWN',
            status: 'ERROR',
            extractedFields: {},
            warnings: [],
            errors
        };
    }
}

module.exports = { PdfDocumentExtractor };
