# TEST PLAN: DOCUMENT EXTRACTION (V2)

Este documento define la estrategia de certificación TDD para el módulo de extracción documental, asegurando el cumplimiento del contrato `ExtractionResult` sin acoplar el dominio a librerías específicas ni modelos de IA.

## 1. ESCENARIOS DE ÉXITO

### 1.1 Extracción Normal (Texto Nativo)
- **Dado** un PDF válido con texto nativo extraíble.
- **Cuando** se solicita su extracción.
- **Entonces** el `status` debe ser `SUCCESS`, `processingType` debe ser `NATIVE_TEXT` y los `extractedFields` deben contener los valores esperados con `confidence` alto.

### 1.2 Múltiples Páginas
- **Dado** un documento extenso.
- **Cuando** se extrae la información.
- **Entonces** la extracción debe ser capaz de procesar hasta el límite definido sin lanzar error y consolidar los datos encontrados a lo largo del documento.

## 2. ESCENARIOS DE TEXTO DEGRADADO Y FALLBACKS

### 2.1 Texto Vacío o Basura (Requiere OCR)
- **Dado** un PDF que devuelve texto vacío o menos de N caracteres legibles con el parser nativo.
- **Cuando** se solicita su extracción.
- **Entonces** el adaptador debe transicionar internamente y el `ExtractionResult` debe indicar `processingType` igual a `OCR`, retornando los campos encontrados.

### 2.2 OCR y Texto Inexistente
- **Dado** un documento que, incluso tras OCR, no posee texto.
- **Cuando** el modelo intenta parsear.
- **Entonces** el `status` es `SUCCESS` (la extracción operó) pero `extractedFields` está vacío y `warnings` incluye "No se detectó contenido semántico".

## 3. ESCENARIOS DE DATOS PARCIALES Y AMBIGÜEDAD

### 3.1 Extracción Parcial (Datos Ausentes)
- **Dado** un PDF válido donde el contratista se menciona pero falta explícitamente el número de contrato.
- **Cuando** se evalúa el resultado.
- **Entonces** el `status` es `PARTIAL` y se reporta en `warnings` la ausencia de campos clave solicitados en el esquema.

### 3.2 Dato Ambiguo (Baja Confianza)
- **Dado** un texto donde el monto del contrato tiene dos cifras contradictorias ($2.000 y $20.000).
- **Cuando** el modelo extrae la información.
- **Entonces** el valor extraído en `NormalizedValue.confidence` es menor a 50 y en `warnings` se indica "Posible ambigüedad en campo X".

## 4. ESCENARIOS DE ERROR (EXCEPCIONES)

### 4.1 Error de Parser PDF
- **Dado** un archivo que falla al ser parseado (ej. protegido con contraseña o corrupto a nivel interno).
- **Cuando** el módulo de extracción inicia.
- **Entonces** retorna `status: ERROR`, puebla la propiedad `errors` con el detalle ("PDF encriptado" o "Stream corrupto") y no crashea la aplicación.

### 4.2 Error de Conexión OCR / LLM
- **Dado** una caída en el servicio de IA o timeout de la API.
- **Cuando** el texto es enviado para extracción.
- **Entonces** se debe lanzar un error controlable o retornar `status: ERROR` indicando "API Timeout", permitiendo a la orquestación encolar un reintento.

## 5. SEPARACIÓN DE RESPONSABILIDADES (AISLAMIENTO)

### 5.1 Test de Aislamiento del Dominio
- **Propósito:** Verificar que el Core no importa `pdf-parse`, `tesseract.js` ni `openai`.
- **Estrategia:** El test debe instanciar un "Fake Extractor" que implemente la interfaz `IDocumentExtractor` devolviendo un `ExtractionResult` predefinido, y el Core debe consumirlo correctamente.

### 5.2 Test de Trazabilidad
- **Propósito:** Todo resultado debe poder auditarse.
- **Estrategia:** Se verifica que el `ExtractionResult` contenga siempre un `documentId` y `storageRef` que correspondan unívocamente al archivo solicitado.
