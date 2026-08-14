# EVIDENCIA DE TDD: CONTRATO DE EXTRACCIÓN DOCUMENTAL (ROJO-05)

## 1. OBJETIVO CUMPLIDO
Se ha certificado satisfactoriamente el contrato de extracción documental (`PdfDocumentExtractor.js`) mediante desarrollo guiado por pruebas (TDD), asegurando el aislamiento absoluto de la lógica de dominio frente a parsers, adaptadores LLM y utilidades OCR.

## 2. SUITE DE TESTS
Se implementó la suite unitaria en `src/v2/tests/infrastructure/extraction/DocumentExtraction.test.js`.
Todos los tests (57/57) ejecutados vía `npm run test:v2 -- --runInBand` arrojaron **PASS**, incluyendo los 9 escenarios específicos exigidos por el plan de pruebas:
1. Extracción Normal (Texto Nativo)
2. Múltiples Páginas
3. Texto Vacío o Basura (Fallback OCR)
4. OCR y Texto Inexistente
5. Extracción Parcial (Datos Ausentes)
6. Dato Ambiguo (Baja Confianza)
7. Error de Parser PDF
8. Error de Conexión LLM
9. Test de Trazabilidad (Aislamiento)

## 3. IMPLEMENTACIÓN MÍNIMA (`PdfDocumentExtractor.js`)
Se introdujo una implementación limpia en `src/v2/infrastructure/extraction/PdfDocumentExtractor.js` que no depende de librerías hardcodeadas, sino de inyección de dependencias (`nativeParser`, `ocrAdapter`, `llmAdapter`). Retorna estrictamente la firma dictaminada por el SDD. No existe acoplamiento con la entidad de ExpedienteSIA ni dependencias directas a frameworks concretos dentro del Core.

## 4. VALIDACIÓN CON ARCHIVO REAL
Se instanció el nuevo contrato conectando su dependencia `nativeParser` a la librería física `pdf-parse`, para procesar un documento físico de la muestra descargada.

**Archivo utilizado:**
`downloads/1731-2026/1731-2026_Doc4_Estiven - GC-F05 INFORME RECIBIDO A SATISFACCION DEL SUPERVISOR Y-O INTERVENTOR PARA PAGO DE HONORARIOS 5.pdf`

**Resultado Generado (`ExtractionResult`):**
```json
{
  "documentId": "REAL-001",
  "storageRef": "C:\\...\\downloads\\1731-2026\\1731-2026_Doc4_Estiven...pdf",
  "processingType": "NATIVE_TEXT",
  "status": "SUCCESS",
  "extractedFields": {
    "tipo": {
      "raw": "INFORME",
      "normalized": "INFORME",
      "confidence": 99
    }
  },
  "warnings": [],
  "errors": []
}
```

## 5. LIMITACIONES Y FRONTERAS REITERADAS
- El LLM y OCR usados durante la prueba unitaria fueron *stubs* (simuladores), tal como lo exige TDD para el nivel de infraestructura perimetral. **NO** se instaló ni implementó la versión productiva del extractor LLM en V2.
- El contrato no asume pertinencia. Se corrobora que la aplicación consume el documento, saca lo pertinente y obvia lo demás de manera estable, sin inferir si corresponde a un slot de dominio.

## 6. CONCLUSIÓN
- V2 `Solicitud`/`ExpedienteSIA` siguen **intactos** y sus tests continúan pasando 100%.
- El contrato base de Extracción Documental está listo, estable y hermético, marcando un hito estructural para las próximas capacidades operativas sin romper la Arquitectura Limpia del proyecto.
