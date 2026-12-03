# SOFTWARE DESIGN DOCUMENT (SDD-05)
# ORQUESTACIÓN, CONSOLIDACIÓN Y PERSISTENCIA DEL CEREBRO DOCUMENTAL (`AGENT-01.4`)

> **Versión:** `1.0` · **Estado:** Aprobado para `AGENT-01.4`  
> **Principio Rector:** White-Box First · Arquitectura Hexagonal Pura · Única Fuente de Verdad en SQLite · Cero Selección Automática de Versiones en Conflicto

---

## 1. Propósito y Alcance

Definir formalmente el contrato de aplicación (`AnalizarExpedienteDocumentalUseCase`), las políticas de negocio de identidad contractual, cardinalidad documental, segmentación física/lógica, consolidación por autoridad documental, supervisión humana y el **contrato único de persistencia relacional en SQLite** (`SqliteExpedienteRepository`) que implementa `IExpedienteRepository`.

Este documento elimina cualquier fragmentación previa de nombres de tablas y sirve como única fuente de verdad tanto para el Core V2 como para los futuros adaptadores de workers V1 (`AGENT-01.5`).

---

## 2. Separación Conceptual de Dimensiones de Evaluación

El cerebro documental diferencia explícitamente **cinco dimensiones independientes**:

1. **Cobertura Documental (`coberturaRequisitos`):** Presencia de tipos documentales obligatorios u opcionales detectados en el inventario. *Tener 100% de cobertura por tipo NO implica completitud.*
2. **Pertinencia Contractual (`pertinenciaContractual`):** Clasificación formal de cada segmento lógico respecto al contrato objetivo:
   - `VERIFIED`: código completo del contrato acreditado directamente o mediante corroboración cruzada independiente reproducible.
   - `UNVERIFIED`: evidencia contractual insuficiente (ej. número sin vigencia o ausencia de código contractual). **Un documento obligatorio `UNVERIFIED` bloquea automáticamente la completitud.**
   - `MISMATCH`: documento correspondiente a otro contrato. **Excluido de la selección activa**, preservando trazabilidad completa.
   - *Prohibiciones estrictas:* la coincidencia aislada de nombre, cédula/NIT o número de cuenta NO acredita identidad contractual; jamás se infiere vigencia por fecha de pago, nombre de archivo o carpeta.
3. **Pertinencia de Cuenta (`pertinenciaCuenta`):** Aislamiento estricto por número de cuenta (`EXPLICIT` | `INFERRED` | `INDETERMINATE`). Documentos de ejecución de otra cuenta nunca son reutilizados como pertinentes.
4. **Completitud Final (`completitudFinal`):** Un expediente únicamente alcanza `completo: true` y `bloqueado: false` cuando todos los requisitos obligatorios tienen cobertura pertinente (`VERIFIED`), cero conflictos de versión, cero contradicciones materiales, cero OCR pendientes en obligatorios, cero segmentos críticos indeterminados y cero alertas de seguridad abiertas.
5. **Autorización Operacional / Aptitud Técnica para SIA (`aptitudCargaSia`):** Incluso con `completo: true`, la carga operacional en SIA Observa exige confirmación explícita (`requiereAutorizacionHumana: true`) o política explícita de gobierno; las decisiones humanas nunca se simulan.

---

## 3. Cardinalidad Documental y Versionado

| Categoría de Cardinalidad | Tipos Canónicos | Política ante Múltiples Archivos (`distinct SHA-256`) |
|---|---|---|
| `UNICO_CONTRATO` | `CLAUSULADO_CONTRATO`, `ACTA_INICIO` | 2+ documentos independientes distintos ⇒ `VERSION_CONFLICT_REQUIRES_REVIEW` (jamás auto-elegir último). Una copia secundaria embebida en un PDF compuesto con metadatos consistentes actúa como respaldo corroborante sin conflicto. |
| `RECURRENTE_POR_CUENTA` | `INFORME_SUPERVISOR`, `INFORME_CONTRATISTA` | Aislado por `(tipoDocumental, numeroCuenta)`. 2+ variantes distintas para la misma cuenta ⇒ `VERSION_CONFLICT_REQUIRES_REVIEW`. |
| `MULTIPLE_POR_CUENTA` | `COMPROBANTE_EGRESO` | Distingue **pagos complementarios** (distinto número de comprobante `CE-XXXX`) de **versiones alternativas** (mismo número de comprobante o número indeterminado con distinto SHA-256 ⇒ `VERSION_CONFLICT_REQUIRES_REVIEW`). |
| `SOPORTE_COMPLEMENTARIO_MULTIPLE` | `REGISTRO_PRESUPUESTAL`, `CDP`, `OTROSI_MODIFICACION`, `CERTIFICADO_ARL`, `DESIGNACION_SUPERVISION` | Soportes con distinto número lógico (ej. `RP-1510` contrato inicial y `RP-6564` adición) son **soportes complementarios legítimos** (sin conflicto). Mismo número de soporte con distinto SHA-256 ⇒ `VERSION_CONFLICT_REQUIRES_REVIEW`. |

---

## 4. Documentos Físicos vs Segmentos Lógicos

- **Identidad Física:** Representada por `hashFisico` (SHA-256 de 64 hex) y `storageLocator` opaco. Los PDF originales jamás se fragmentan ni modifican.
- **Identidad Lógica (`segmentId`):** Cada segmento contiguo detectado dentro de un PDF posee `paginaInicio`, `paginaFin`, `limitesDeterminados`, `tipoDocumental`, `numeroSoporte`, `identidadContractual`, `pertinenciaCuenta`, `evidencias` y `acreditadoParaRequisito`.
- Un segmento secundario en un PDF compuesto solo puede acreditar un requisito obligatorio si tiene límites de página determinados, evidencia fuerte (no mera mención textual) e identidad contractual `VERIFIED`. Segmentos con límites indeterminados generan revisión pendiente.

---

## 5. Política de Consolidación Contractual (Autoridad por Campo)

| Grupo de Campos | Jerarquía de Autoridad Documental | Diferencias de Representación (NO Contradicción) |
|---|---|---|
| `codigoContrato`, `codigoProceso`, `tipoPersona`, `contratista`, `identificacion`, `lugarExpedicion`, `representanteLegal` | `CLAUSULADO_CONTRATO` > `OTROSI_MODIFICACION` > `ACTA_INICIO` > `INFORME_CONTRATISTA` > `INFORME_SUPERVISOR` > `REGISTRO_PRESUPUESTAL` > `CDP` | `CC` vs `Nit: <CC>-<DV>` en RP (misma raíz numérica); reordenamiento `NOMBRES APELLIDOS` vs `APELLIDOS NOMBRES` (mismo conjunto de tokens). |
| `objeto` | `CLAUSULADO_CONTRATO` (original) + modificaciones acreditadas en `OTROSI_MODIFICACION` | Prefijos administrativos / `BPIN` en `RP` o `CDP` cuando el texto nuclear coincide. Modificaciones explícitas de objeto vía `OTROSI_MODIFICACION` se registran como modificación legítima, no contradicción. |
| `fechaInicioContrato`, `plazoMesesOriginal` | `ACTA_INICIO` > `CLAUSULADO_CONTRATO` | Formatos numéricos vs prosa jurídica equivalente. |
| `soportesPresupuestales` / `pagos` | `REGISTRO_PRESUPUESTAL`, `CDP` / `COMPROBANTE_EGRESO` | Colección preservada sin colapsar soportes distintos. |

**Regla inviolable:** La jerarquía de autoridad **jamás oculta una contradicción material** (distintos números base de identificación, contratistas distintos, códigos de contrato distintos). Toda contradicción material marca `estadoValidacion = 'CONTRADICTION'` y bloquea la completitud.

---

## 6. Contrato Unificado de Persistencia SQLite (`SCHEMA_VERSION = 1`)

Alineado a `src/config/database.js` (`better-sqlite3`, `WAL`, `foreign_keys = ON`, `snake_case`, consultas parametrizadas, migración aditiva idempotente):

| Tabla | Propósito | Claves / Restricciones Clave |
|---|---|---|
| `v2_schema_migrations` | Versionado explícito de migraciones aditivas | `PK(version)` |
| `expedientes_sia` | Cabecera del agregado, snapshot de inventario, estado, control de concurrencia optimista (`version_concurrencia`) y snapshot consolidado | `PK(expediente_id)`, `UNIQUE(solicitud_id, numero_cuenta)` (índice parcial `WHERE solicitud_id IS NOT NULL`) |
| `expediente_documentos_agregado` | Documentos integrados al agregado `ExpedienteSIA` (preservando `VIGENTE` y `OBSOLETO` para hidratación fiel) | `FK(expediente_id)`, `UNIQUE(expediente_id, hash_fisico)` |
| `expediente_evidencias_agregado` | Evidencias adjuntas al agregado `ExpedienteSIA` | `FK(expediente_id)`, `UNIQUE(expediente_id, storage_locator, descripcion)` |
| `expediente_archivos_fisicos` | Inventario físico completo por SHA-256 (incluye duplicados y `NEEDS_OCR`) | `FK(expediente_id)`, `UNIQUE(expediente_id, hash_fisico, storage_locator)` |
| `expediente_segmentos_logicos` | Unidades documentales lógicas por rango de páginas, identidad contractual y cuenta | `FK(expediente_id)`, `UNIQUE(expediente_id, segment_id)` |
| `expediente_campos_consolidados` | Campos contractuales consolidados con fuente primaria, corroborantes, regla y discrepancias | `FK(expediente_id)`, `UNIQUE(expediente_id, campo)` |
| `expediente_anomalias_conflictos` | Anomalías, conflictos de versión, contradicciones, identidades `UNVERIFIED`/`MISMATCH`, `NEEDS_OCR` y alertas de seguridad | `FK(expediente_id)`, `UNIQUE(expediente_id, clave_idempotencia)` |
| `expediente_seleccion_activa` | Selección activa o estado de bloqueo por cada requisito/slot (única fuente para futuros workers V1) | `FK(expediente_id)`, `UNIQUE(expediente_id, slot_key)` |
| `expediente_eventos_dominio` | Bitácora append-only deduplicada de eventos de dominio | `FK(expediente_id)`, `UNIQUE(expediente_id, event_key)` |
| `expediente_decisiones_humanas` | Contrato formal de decisiones de supervisión humana (`responsable`, `fecha_decision`, `motivo`, `evidencia_json`, `version_afectada`) | `PK(id)`, `UNIQUE(decision_id)`, `FK(expediente_id)` |

### Garantías Transaccionales y de Concurrencia
- **Atomicidad y Rollback:** Toda escritura se ejecuta dentro de `db.transaction(...)`; ante cualquier error intermedio se revierte completamente la transacción.
- **Concurrencia Optimista:** Al guardar sobre un expediente existente con `expectedVersion`, si `version_concurrencia !== expectedVersion` se lanza `OptimisticConcurrencyError`, previniendo actualizaciones perdidas.
- **Idempotencia:** Reprocesar el mismo inventario sobre un expediente hidratado conserva `version_concurrencia` (o evita eventos/filas duplicadas mediante `event_key` y `clave_idempotencia`).
- **Aislamiento:** Solicitudes distintas y cuentas distintas del mismo contrato poseen `expediente_id` y llave `(solicitud_id, numero_cuenta)` aislados.
