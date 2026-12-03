# SOFTWARE DESIGN DOCUMENT (SDD-06)
# PUENTE OPERACIONAL V1–V2 Y CERTIFICACIÓN EN RUNTIME (`AGENT-01.5`)

> **Versión:** `1.0` · **Estado:** Vigente (`AGENT-01.5`)  
> **Principios:** Punto Único de Invocación del Cerebro Documental · Fail-Closed · Inmutabilidad de PDF Originales · Única Fuente de Verdad SQLite · Cero Datos Quemados · Cero Búsqueda por Nombre de Archivo

---

## 1. Flujo Operacional Definitivo (Pipeline V1 ↔ Cerebro Documental V2)

```mermaid
flowchart LR
    Secop["secop-worker<br/>(secop-download)"]
    PdfW["pdf-worker<br/>(pdf-validation)"]
    Bridge["DocumentBrainBridge<br/>(Punto Único V2)"]
    Repo[("SqliteExpedienteRepository<br/>auditoria.db (Única Fuente)")]
    SiaW["sia-worker<br/>(sia-upload + Gate Fail-Closed)"]
    ExtW["extraction-worker<br/>(data-extraction + Adaptador V2→V1)"]
    CertW["certificate-worker<br/>(Sin cambios en AGENT-01.5)"]

    Secop -->|descarga_completada| PdfW
    PdfW -->|"1. Integridad + Derivados _derived/ (Original inmutable)"| Bridge
    Bridge -->|"2. AnalizarExpedienteDocumentalUseCase"| Repo
    PdfW -->|"Si bloqueado/faltante/conflicto"| Block["requiere_correccion_documentos<br/>(Sin reintento infinito · 0 llamadas SIA)"]
    PdfW -->|"Si aptoTecnico + derivados válidos"| SiaW
    Repo -->|"seleccionActiva + derivados + autorizacion"| SiaW
    SiaW -->|"carga_completada -> carga_verificada (Humano)"| ExtW
    Repo -->|"datosContratoConsolidados"| ExtW
    ExtW -->|"solicitudes.actualizarDatos() -> datos_extraidos"| CertW
```

---

## 2. Punto Único de Invocación y Responsabilidades por Worker

| Worker / Componente | Cola BullMQ | Responsabilidad Exacta | Lo que NO Hace |
|---|---|---|---|
| `secop-worker.js` | `secop-download` | Descarga inventario desde SECOP II hacia `downloads/<contrato>/`. Sin cambios de contrato. | No clasifica ni analiza. |
| `pdf-worker.js` | `pdf-validation` | **Rol técnico + punto único de despacho del Cerebro Documental:** valida rutas (anti path-traversal), verifica magic bytes `%PDF-`, ejecuta `validarYComprimirPDFs` en modo **no destructivo** (preservando originales intactos y generando derivados en `_derived/`), registra `original → derivado` en SQLite e invoca `DocumentBrainBridge.analizarExpedienteDesdeDirectorio()` una sola vez. | No contiene reglas de clasificación, ni heurísticas de negocio, ni selecciona documentos para SIA. |
| `DocumentBrainBridge.js` | *(Infraestructura V2)* | Adaptador único V1–V2: lee originales inmutables, construye inventario con SHA-256 original, invoca `createAnalizarExpedienteUseCase` → `AnalizarExpedienteDocumentalUseCase`, persiste en `SqliteExpedienteRepository`, valida el Gate Fail-Closed para `sia-worker` y provee el adaptador explícito `mapConsolidatedV2ToLegacyV1` para `extraction-worker`. | No accede a servicios externos ni simula decisiones humanas en producción. |
| `sia-worker.js` | `sia-upload` | Consume **exclusivamente** el expediente persistido en `SqliteExpedienteRepository`. Ejecuta el **Gate Fail-Closed** completo (existencia, contrato, cuenta, snapshot no obsoleto, completitud, 0 conflictos/alertas, autorización humana explícita, existencia física y verificación SHA-256 en disco, límite de tamaño, guarda de aislamiento externo) antes de invocar el adaptador SIA. | **0 búsquedas por nombre de archivo** (`Supervisor`, `Contratista`, `Pago`, `includes`, primer PDF). Jamás simula éxito ante bloqueo. |
| `extraction-worker.js` | `data-extraction` | Consume **exclusivamente** `datosContratoConsolidados` del expediente persistido en `SqliteExpedienteRepository`, valida campos `VERIFIED` y los traduce al contrato legado de `solicitudes.actualizarDatos()` con trazabilidad `_trazabilidadV2`. | **0 hardcodes (`1311-2026`)**, **0 búsquedas `f.includes('Contrato')`**, **0 datos ficticios por `SIMULATION_MODE`**. No modifica `certificate-worker.js` ni generadores DOCX/Excel. |

---

## 3. Contrato Operacional BullMQ y Máquina de Estados

### 3.1 Payload Estándar de Jobs entre Colas
```json
{
  "solicitudId": 42,
  "contrato": "4502-2026",
  "expedienteId": "EXP:42:4502-2026:C5",
  "numeroCuentaSolicitada": 5,
  "inventarioVersion": "INV-SIA-2026-V1",
  "versionConcurrencia": 1,
  "snapshotHash": "<sha256>"
}
```
- **Deduplicación de jobs:** `agregarJob` acepta `jobId` determinista (`${cola}-${solicitudId}-v${versionConcurrencia}`) para mitigar entregas duplicadas de BullMQ.
- **Rechazo de snapshots obsoletos:** Si `job.data.versionConcurrencia` o `job.data.snapshotHash` no coincide con el estado vigente en `expedientes_sia`, el worker rechaza la ejecución fail-closed (`STALE_SNAPSHOT_REJECTED`) sin invocar SIA ni sobrescribir datos.

### 3.2 Diferenciación de Bloqueos vs Errores y Máquina de Estados V1
- Se preservan intactas las **11 fases**, los **3 puntos de supervisión humana** (`pendiente_aprobacion`, `carga_completada`, `certificado_generado`) y las **5 macrotransiciones V2** (`Solicitud.js`).
- Se habilita la transición desde `validando_pdfs`, `cargando_sia` y `extrayendo_datos` hacia el estado ya existente **`requiere_correccion_documentos`** para bloqueos funcionales:

| Categoría | Ejemplos | Acción del Worker | Reintento BullMQ |
|---|---|---|:---:|
| **Bloqueo Documental Funcional** | Faltantes obligatorios, `VERSION_CONFLICT_REQUIRES_REVIEW`, identidad `UNVERIFIED`, contradicción material, alerta prompt injection, OCR pendiente, sin autorización humana | Transiciona a `requiere_correccion_documentos`, registra auditoría estructurada y retorna `{ exito: false, bloqueado: true, estadoOperacional }` | **NO** (0 ciclos infinitos) |
| **Fallo Técnico de Compresión PDF** | PDF excede 4 MB incluso tras Ghostscript `/screen` | Transiciona a `requiere_reescaneo` y retorna `{ exito: false, requiereIntervencion: true }` | **NO** |
| **Error Técnico Permanente** | Path traversal detectado, hash alterado en disco, archivo seleccionado inexistente, snapshot obsoleto | Registra auditoría `error`, no invoca adaptadores externos y detiene sin reintentar (`UnrecoverableError` / retorno bloqueado) | **NO** |
| **Error Técnico Transitorio** | Fallo temporal de I/O o contención breve | Lanza excepción estándar controlada por BullMQ (`attempts: 3`, backoff exponencial) | **SÍ (acotado)** |

---

## 4. Identidad Física y Trazabilidad de Derivados (`SCHEMA_VERSION = 2`)

Para garantizar inmutabilidad de los PDF originales y evitar falsos conflictos de versión por compresión Ghostscript:
- `pdf-validator.js` **nunca sobrescribe** el PDF original.
- Los derivados comprimidos se guardan únicamente en `<dir>/_derived/<shaOriginal12>_<nivel>.pdf`.
- Se añade la migración aditiva `SCHEMA_VERSION = 2` en `SqliteExpedienteRepository`:
  - `expediente_archivos_derivados (expediente_id, hash_original, ruta_original, hash_derivado, ruta_derivado, metodo_transformacion, tamano_original_bytes, tamano_derivado_bytes, integridad_ok, cumple_limite_tamano, paginas_original, paginas_derivado, UNIQUE(expediente_id, hash_original))`
  - `expediente_operaciones_carga (expediente_id, version_concurrencia, clave_idempotencia, estado_operacion, resultado_json, created_at, UNIQUE(expediente_id, version_concurrencia, clave_idempotencia))` — previene cargas simuladas duplicadas por reentrega de jobs BullMQ.

---

## 5. Estrategia de Recuperación SQLite ↔ Redis y Límites de Garantías

- **Interrupción entre persistencia SQLite y despacho BullMQ:** Si el proceso cae después de persistir el expediente en SQLite pero antes de encolar el siguiente job, la reejecución del job `pdf-validation` rehidrata el expediente por `expedienteId`, detecta `idempotentNoOp: true` (`0` eventos duplicados) y completa el despacho pendiente.
- **Reinicio de workers:** Toda la verdad documental y el registro de cargas completadas viven en SQLite (`WAL`); al reiniciar `robotsia-iso-workers`, los workers leen directamente de SQLite sin perder estado.
- **Límite explícito sobre sistemas externos:** La idempotencia (`expediente_operaciones_carga` + `jobId` BullMQ) se garantiza sobre el estado interno SQLite/Redis y adaptadores simulados; **NO se afirman garantías `exactly-once` sobre el portal externo real SIA Observa**, el cual requerirá reconciliación de comprobantes externos en fase posterior.
- **Supervisión humana:** El registro de una decisión humana en `expediente_decisiones_humanas` es un prerrequisito auditable (no se simulan decisiones en runtime productivo ni se agregan endpoints de aprobación en Dashboard sin control de autorización).

---

## 6. Seguridad Operacional

- **White-Box First:** LLM real deshabilitado (`llmEnabled: false`), OCR real deshabilitado.
- **Validación de rutas (Anti Path-Traversal):** Todas las rutas resueltas se validan dentro de los directorios raíz permitidos (`path.resolve` + verificación de prefijo).
- **Integridad previa a carga:** Antes de entregar cualquier archivo al adaptador SIA, se recalcula su SHA-256 en disco y se verifica coincidencia exacta contra `hash_derivado` (o `hash_original`) y `<= PDF_MAX_SIZE_MB`.
- **Aislamiento externo verificable:** No depende únicamente de `SIMULATION_MODE`; `BLOCK_EXTERNAL_INTEGRATIONS=true` (y la inyección de adaptadores simulados en pruebas) bloquean físicamente cualquier invocación a Playwright/SECOP/SIA/SMTP institucional.
- **Minimización de PII en logs:** Los logs operacionales registran `solicitudId`, `expedienteId`, `codigoContrato`, `numeroCuenta`, `versionConcurrencia` y códigos de bloqueo, sin volcar cédulas ni nombres propios innecesarios.
