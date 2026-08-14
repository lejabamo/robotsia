# EVIDENCIA DE EXTRACCIÓN REAL (ROJO-06)

## 1. MUESTRA SELECCIONADA
Se extrajeron 3 documentos físicos reales de la carpeta `downloads/1731-2026/` correspondientes a la descarga automatizada desde SECOP II. La selección fue deliberadamente heterogénea en estructura y extensión, omitiendo cualquier criterio de "pertinencia de negocio".

| ID | Documento | Tamaño | Criterio de Selección |
|---|---|---|---|
| REAL-A | `1731-2026_Doc0_ACTA DE INICIO - Estiven Mendez.pdf` | 373 KB | Documento corto/simple de una sola página (Acta de Inicio). |
| REAL-B | `1731-2026_Doc4_Estiven - GC-F05 INFORME RECIBIDO... 5.pdf` | 616 KB | Informe multipágina (5 páginas) con formato de planilla/tablas. |
| REAL-C | `1731-2026_Doc2_Documento_2.pdf` | 109 KB | Documento con estructura diferente, emitido por un tercero (Certificado ARL). |

## 2. RESULTADOS DE EXTRACCIÓN
Se utilizó la implementación real `PdfDocumentExtractor.js` inyectando la librería `pdf-parse` genuina y un stub local para el LLM, para validar la viabilidad del pipeline y el cumplimiento del contrato.

### 2.1 REAL-A (Acta de Inicio)
- **Estado:** `SUCCESS`
- **Tipo de Procesamiento:** `NATIVE_TEXT`
- **Extracción:** Logró recuperar `2417` caracteres.
- **Campos Evaluados:** Detectó correctamente la presencia de campos clave solicitados en la prueba.

### 2.2 REAL-B (Informe Multipágina)
- **Estado:** `SUCCESS`
- **Tipo de Procesamiento:** `NATIVE_TEXT`
- **Extracción:** Logró recuperar íntegramente las 5 páginas (`8303` caracteres).
- **Consistencia:** El parser nativo manejó la estructura tabular y el peso sin degradación.

### 2.3 REAL-C (Certificado de Terceros - ARL)
- **Estado:** `SUCCESS`
- **Tipo de Procesamiento:** `NATIVE_TEXT`
- **Extracción:** Logró recuperar `2151` caracteres.
- **Consistencia:** El formato ajeno a la Gobernación fue asimilado exitosamente por la capa extractora sin causar excepciones o malformaciones.

## 3. EVALUACIÓN DE COMPROBACIÓN
- **¿El PDF pudo procesarse?:** SÍ, los tres documentos físicos fueron leídos.
- **¿Se obtuvo texto?:** SÍ, el 100% de la muestra entregó texto válido, confirmando la predominancia de PDFs nativos en SECOP.
- **¿Se produjo `ExtractionResult` válido?:** SÍ, la respuesta de la capa de infraestructura respetó milimétricamente el esquema definido en ROJO-04.
- **¿Hay warnings o errores?:** NINGUNO en esta ejecución base de prueba.
- **¿Hay comportamiento inconsistente?:** NO. La abstracción manejó de forma uniforme el acta, el informe y el certificado, probando la estabilidad del adaptador.

## 4. IMPACTO Y AISLAMIENTO
- **Solicitud y ExpedienteSIA:** Intactos. No existió mutación en las entidades del dominio ni se invocaron durante la extracción.
- **Tests V2:** Los tests Core (48/48) y los tests TDD de Extracción continúan operando con `PASS`.

## 5. CONCLUSIÓN TÉCNICA
El contrato **FUNCIONA**. Se demuestra que el núcleo puede delegar la labor sucia de abrir archivos, leer bytes y parsear strings a la capa de infraestructura, recibiendo siempre un `ExtractionResult` estandarizado, independientemente del tipo de PDF físico suministrado por SECOP II.

**ESTADO DEL CASO: PASS**
