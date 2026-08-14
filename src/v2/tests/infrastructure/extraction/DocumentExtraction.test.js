const { PdfDocumentExtractor } = require('../../../infrastructure/extraction/PdfDocumentExtractor');

describe('Document Extraction Contract - TDD', () => {
  let extractor;

  beforeEach(() => {
    // Inject mock dependencies for testing the contract logic
    // We will mock the native parser and LLM adapter
    extractor = new PdfDocumentExtractor({
      nativeParser: jest.fn(),
      ocrAdapter: jest.fn(),
      llmAdapter: jest.fn()
    });
  });

  describe('1. ESCENARIOS DE ÉXITO', () => {
    it('1.1 Extracción Normal (Texto Nativo)', async () => {
      // Mock un documento que se lee perfectamente y el LLM responde bien
      extractor.nativeParser.mockResolvedValue({ text: 'Contrato 123 entre Gobernacion y Juan', numpages: 1 });
      extractor.llmAdapter.mockResolvedValue({
        status: 'SUCCESS',
        fields: { contrato: { raw: '123', normalized: 123, confidence: 95 } },
        warnings: [],
        errors: []
      });

      const result = await extractor.extract({
        documentId: 'doc-001',
        storageRef: 'local://downloads/doc.pdf',
        schema: ['contrato']
      });

      expect(result.status).toBe('SUCCESS');
      expect(result.processingType).toBe('NATIVE_TEXT');
      expect(result.extractedFields.contrato.normalized).toBe(123);
      expect(result.extractedFields.contrato.confidence).toBe(95);
      expect(result.documentId).toBe('doc-001');
      expect(result.storageRef).toBe('local://downloads/doc.pdf');
    });

    it('1.2 Múltiples Páginas', async () => {
      extractor.nativeParser.mockResolvedValue({ text: 'Pagina 1... Pagina 2... Pagina 3', numpages: 3 });
      extractor.llmAdapter.mockResolvedValue({
        status: 'SUCCESS',
        fields: { contratista: { raw: 'Andres', normalized: 'Andres', confidence: 90 } },
        warnings: [],
        errors: []
      });

      const result = await extractor.extract({ documentId: 'doc-002', storageRef: 'path/to/multi.pdf', schema: ['contratista'] });
      expect(result.status).toBe('SUCCESS');
      expect(extractor.nativeParser).toHaveBeenCalled();
    });
  });

  describe('2. ESCENARIOS DE TEXTO DEGRADADO Y FALLBACKS', () => {
    it('2.1 Texto Vacío o Basura (Requiere OCR)', async () => {
      // Native parser returns empty text
      extractor.nativeParser.mockResolvedValue({ text: '   \n  ', numpages: 1 });
      // OCR works
      extractor.ocrAdapter.mockResolvedValue({ text: 'Texto recuperado por OCR', numpages: 1 });
      extractor.llmAdapter.mockResolvedValue({
        status: 'SUCCESS',
        fields: { valor: { raw: '1000', normalized: 1000, confidence: 80 } },
        warnings: [],
        errors: []
      });

      const result = await extractor.extract({ documentId: 'doc-003', storageRef: 'path/to/scan.pdf', schema: [] });
      
      expect(result.processingType).toBe('OCR');
      expect(extractor.ocrAdapter).toHaveBeenCalled();
      expect(result.status).toBe('SUCCESS');
    });

    it('2.2 OCR y Texto Inexistente', async () => {
      // Both fail to find text
      extractor.nativeParser.mockResolvedValue({ text: '', numpages: 1 });
      extractor.ocrAdapter.mockResolvedValue({ text: '', numpages: 1 });

      const result = await extractor.extract({ documentId: 'doc-004', storageRef: 'path/to/empty.pdf', schema: [] });
      
      expect(result.status).toBe('SUCCESS');
      expect(Object.keys(result.extractedFields).length).toBe(0);
      expect(result.warnings).toContain('No se detectó contenido semántico');
    });
  });

  describe('3. ESCENARIOS DE DATOS PARCIALES Y AMBIGÜEDAD', () => {
    it('3.1 Extracción Parcial (Datos Ausentes)', async () => {
      extractor.nativeParser.mockResolvedValue({ text: 'Contratista Juan pero sin numero', numpages: 1 });
      extractor.llmAdapter.mockResolvedValue({
        status: 'PARTIAL',
        fields: { contratista: { raw: 'Juan', normalized: 'Juan', confidence: 90 } },
        warnings: ['Falta el campo contrato'],
        errors: []
      });

      const result = await extractor.extract({ documentId: 'doc-005', storageRef: 'path/to.pdf', schema: ['contratista', 'contrato'] });
      
      expect(result.status).toBe('PARTIAL');
      expect(result.warnings).toContain('Falta el campo contrato');
      expect(result.extractedFields.contratista).toBeDefined();
      expect(result.extractedFields.contrato).toBeUndefined();
    });

    it('3.2 Dato Ambiguo (Baja Confianza)', async () => {
      extractor.nativeParser.mockResolvedValue({ text: 'El valor es 2000 o 20000', numpages: 1 });
      extractor.llmAdapter.mockResolvedValue({
        status: 'SUCCESS',
        fields: { valor: { raw: '2000', normalized: 2000, confidence: 40 } },
        warnings: ['Posible ambigüedad en campo valor'],
        errors: []
      });

      const result = await extractor.extract({ documentId: 'doc-006', storageRef: 'path/to.pdf', schema: ['valor'] });
      expect(result.extractedFields.valor.confidence).toBeLessThan(50);
      expect(result.warnings).toContain('Posible ambigüedad en campo valor');
    });
  });

  describe('4. ESCENARIOS DE ERROR (EXCEPCIONES)', () => {
    it('4.1 Error de Parser PDF', async () => {
      extractor.nativeParser.mockRejectedValue(new Error('PDF encriptado'));
      
      const result = await extractor.extract({ documentId: 'doc-007', storageRef: 'path.pdf', schema: [] });
      
      expect(result.status).toBe('ERROR');
      expect(result.errors).toContain('PDF encriptado');
    });

    it('4.2 Error de Conexión LLM', async () => {
      extractor.nativeParser.mockResolvedValue({ text: 'Texto valido', numpages: 1 });
      extractor.llmAdapter.mockRejectedValue(new Error('API Timeout'));
      
      const result = await extractor.extract({ documentId: 'doc-008', storageRef: 'path.pdf', schema: [] });
      
      expect(result.status).toBe('ERROR');
      expect(result.errors).toContain('API Timeout');
    });
  });

  describe('5. SEPARACIÓN DE RESPONSABILIDADES (AISLAMIENTO)', () => {
    it('5.2 Test de Trazabilidad', async () => {
      extractor.nativeParser.mockResolvedValue({ text: 'OK', numpages: 1 });
      extractor.llmAdapter.mockResolvedValue({ status: 'SUCCESS', fields: {}, warnings: [], errors: [] });
      
      const result = await extractor.extract({ documentId: 'AUDIT-999', storageRef: 's3://bucket/AUDIT-999.pdf', schema: [] });
      
      expect(result.documentId).toBe('AUDIT-999');
      expect(result.storageRef).toBe('s3://bucket/AUDIT-999.pdf');
    });
  });
});
