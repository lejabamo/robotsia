class PdfDocumentExtractor {
    constructor({ nativeParser, ocrAdapter, llmAdapter }) {
        this.nativeParser = nativeParser;
        this.ocrAdapter = ocrAdapter;
        this.llmAdapter = llmAdapter;
    }

    async extract({ documentId, storageRef, schema }) {
        let textContent = '';
        let processingType = 'NATIVE_TEXT';
        let errors = [];

        // 1. Intentar parseo nativo
        try {
            const result = await this.nativeParser(storageRef);
            textContent = result.text.trim();
        } catch (err) {
            errors.push(err.message);
            return this._buildErrorResult(documentId, storageRef, errors);
        }

        // 2. Si el texto es basura o vacío, usar fallback OCR
        if (textContent.length < 10) {
            try {
                processingType = 'OCR';
                const result = await this.ocrAdapter(storageRef);
                textContent = result.text.trim();
            } catch (err) {
                errors.push(err.message);
                return this._buildErrorResult(documentId, storageRef, errors);
            }
        }

        // 3. Evaluar contenido extraído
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

        // 4. Invocar modelo de IA para extraer esquema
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
