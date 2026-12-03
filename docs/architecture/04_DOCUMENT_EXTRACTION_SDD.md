# SOFTWARE DESIGN DOCUMENT (SDD)
# CONTRATO DE EXTRACCIÓN DOCUMENTAL

## 1. PROPÓSITO
Definir la arquitectura conceptual y el contrato técnico (`ExtractionResult`) para aislar la capacidad de transformación de un documento (PDF crudo) en información estructurada, garantizando que el Core Domain de RobotSIA (como `ExpedienteSIA`) permanezca agnóstico respecto a la infraestructura de parseo, OCR o modelos de Inteligencia Artificial.

## 2. ALCANCE
**En alcance:**
- Extraer texto de documentos válidos (con o sin OCR).
- Aplicar reglas, parsers o Modelos de Lenguaje para detectar campos.
- Normalizar campos a formatos estándar.
- Retornar un contrato técnico predecible (`ExtractionResult`).
- Manejo de fallos técnicos de lectura/parseo.

**Fuera de alcance (Límites y Fronteras de Inteligencia Documental):**
- **Clasificación por Cuenta:** Determinar si un documento pertenece al pago/cuenta "05".
- **Selección de Documentos:** Decidir qué documentos son obligatorios o cuáles faltan.
- **Identidad del Documento:** Vincular el resultado de extracción a un *Slot* de negocio de `ExpedienteSIA`.
- Estas capacidades pertenecerán a una capa superior ("Naranja") que consumirá este contrato técnico.

## 3. ARQUITECTURA DE CAPAS DE PROCESAMIENTO

El pipeline de extracción se diseña bajo un patrón de embudo en 5 capas:

1. **RAW:** Archivo físico validado (`descargas/1731-2026/archivo.pdf`).
2. **TEXT / CONTENT:** Texto plano bruto. Aquí actúa el parser PDF (`pdf-parse`) o el motor de OCR si el documento es un escaneo sin capa de texto.
3. **EXTRACTED:** Campos identificados en bruto ("Estiven Mendez", "1731", "Valor: $2.000"). Producido por Regex o LLM.
4. **NORMALIZED:** Datos limpios y estandarizados (Nombres en mayúsculas, fechas ISO, montos numéricos).
5. **DOMAIN:** Consumo por parte del Core (El Core evalúa este resultado para alimentar la entidad).

## 4. CONTRATO: `ExtractionResult`

El extractor debe retornar un objeto con el siguiente contrato conceptual, el cual separa la procedencia del resultado funcional:

```typescript
interface ExtractionResult {
  // Identidad y Procedencia
  documentId: string;             // Hash o ID único temporal del archivo
  storageRef: string;             // URI o Path opaco ("downloads/1731-2026/Doc0.pdf")
  
  // Metadatos de Procesamiento
  processingType: "NATIVE_TEXT" | "OCR" | "LLM_VISION";
  status: "SUCCESS" | "PARTIAL" | "ERROR";
  
  // Contenido
  contentReference?: string;      // URI al texto completo extraído (para no saturar memoria)
  extractedFields: Record<string, NormalizedValue>; // Diccionario de llaves/valores encontrados
  
  // Trazabilidad
  confidenceScore: number;        // Nivel de confianza general (0-100)
  warnings: string[];             // Advertencias (ej. "Texto ambiguo", "Múltiples fechas detectadas")
  errors: string[];               // Errores fatales de parseo o fallo de modelo
}

interface NormalizedValue {
  raw: string;           // Dato tal cual apareció ("dos millones")
  normalized: any;       // Dato casteado (2000000)
  confidence: number;    // Confianza específica del campo
}
```

## 5. ENTRADAS Y SALIDAS
- **Entrada:** `StorageRef` (Ruta o URI a un PDF físicamente validado) + `ExtractionSchema` (Qué campos se buscan).
- **Salida:** Instancia de `ExtractionResult`.

## 6. RESPONSABILIDADES Y DEPENDENCIAS
- **Extraction Layer:** Responsable exclusivo de leer bytes, llamar a librerías de PDF (ej. `pdf-parse`), llamar a APIs de IA (`OpenAI`/`Ollama`) o motores OCR. Depende de la red y del filesystem.
- **Core Domain:** Depende únicamente de la firma `ExtractionResult`. No conoce de librerías ni tokens LLM.

## 7. WHAT-IF TÉCNICOS (CASOS DE USO Y CONTINGENCIAS)

| Escenario | Condición | Comportamiento Esperado (Estado y Acción) |
|-----------|-----------|------------------------------------------|
| **W1** | PDF válido con texto normal | Estado: `SUCCESS`. Se parsea nativamente y se extraen campos. |
| **W2** | PDF válido sin texto extraíble | Se detecta texto vacío/basura. Pasa a fallback OCR. Estado: Dependerá del OCR. |
| **W3** | PDF escaneado (Imágenes) | El parser falla al obtener texto. Transición a capa `OCR`. Produce evidencia del costo/proceso. |
| **W4** | OCR necesario pero indisponible | Estado: `ERROR`. El documento no se puede leer. Se requiere intervención o reintento. |
| **W5** | Extracción parcial (campos faltan) | Estado: `PARTIAL`. Faltan llaves en `extractedFields`. Lanza `warnings`. |
| **W6** | Campo esperado ausente | Estado: `PARTIAL`. El campo llega como nulo o vacío. |
| **W7** | Dato ambiguo o ilegible | El LLM/Parser reporta baja confianza (`confidence < 50`). Agrega warning. |
| **W8** | Dos valores candidatos | Se retorna el de mayor confianza; el alternativo se documenta en `warnings`. |
| **W9** | Error del parser (archivo roto) | Estado: `ERROR`. A pesar de tener magic bytes, el parser colapsó. No se reintenta (requiere intervención). |
| **W10** | Error del OCR | Estado: `ERROR`. Posible reintento técnico. |
| **W11** | Error del Modelo (LLM Timeout) | Estado: `ERROR`. Se encola para reintento automático (falla de red/API). |
| **W12** | Contenido inesperado (PDF en blanco) | Estado: `SUCCESS` técnico pero `extractedFields` vacío. El Dominio decidirá qué hacer. |

## 8. DECISIONES PENDIENTES
- Definir si el texto crudo (`contentReference`) se almacenará en un sistema caché (Redis) o en la base de datos documental, dado que los contratos pueden contener megabytes de texto extraído que sobrecargarían el Event Bus.
- Determinar el motor definitivo para el Fallback OCR en caso de escaneos.
- Establecer un límite de tokens o de páginas si el documento supera las 100 páginas.

---

## 9. ADENDA TÉCNICA (`AGENT-01.3` / `AGENT-01.4`)

Con la implementación de `ContractMetadataExtractor`, `SafeLlmDocumentAdapter` y `AnalizarExpedienteDocumentalUseCase`:
- `status` incorpora formalmente `'NEEDS_OCR'` cuando el documento no posee texto nativo suficiente y no se dispone de OCR exitoso (evitando extraer o inventar campos vacíos).
- Cada campo extraído extiende `NormalizedValue` (`raw`, `normalized`) con trazabilidad obligatoria: `pagina`, `evidencia`, `regla`, `metodo` (`WHITEBOX_DETERMINISTIC` | `LLM_FALLBACK` | `NONE`), `estadoValidacion` (`VERIFIED` | `NEEDS_REVIEW` | `CONTRADICTION` | `MISSING`), `advertencias` y `contradicciones`.
- El motor opera estrictamente **White-Box First**: `SafeLlmDocumentAdapter` permanece deshabilitado por defecto, sin herramientas operacionales, y jamás sobrescribe valores deterministas `VERIFIED`.
- Las puntuaciones heurísticas de clasificación no constituyen probabilidades estadísticas calibradas.
- La orquestación de expediente, consolidación de fuentes y persistencia unificada SQLite se rigen por [05_EXPEDIENTE_BRAIN_PERSISTENCE_SDD.md](./05_EXPEDIENTE_BRAIN_PERSISTENCE_SDD.md).
