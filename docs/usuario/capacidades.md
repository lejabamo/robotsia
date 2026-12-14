# Capacidades del Sistema

RobotSIA 2.1 RC3 integra tres agentes especializados coordinados por una arquitectura web + colas asíncronas sobre Docker.

## Módulos principales

| Módulo | Capacidades implementadas en RC3 | Estado |
|---|---|---|
| **AGENT-01 — Cerebro Documental** | Taxonomía documental canónica por contenido (independiente del nombre de archivo), sanitización anti *prompt injection*, clasificación multipágina y segmentación lógica, resolución de cuenta/periodo, identidad contractual (`VERIFIED` / `UNVERIFIED` / `MISMATCH`), deduplicación física SHA-256, detección de conflictos de versión y consolidación por autoridad documental. | Verificado localmente (ajuste menor `NB-1` pendiente para representante legal). |
| **AGENT-02 — Generación Documental** | Generación de certificados Word (`.docx`) para Persona Natural y Persona Jurídica y registro Excel (`.xlsx`) a partir de `datosContratoConsolidados` V2, versionado inmutable, bloqueo ante campos faltantes y aprobación humana. | Verificado localmente (**requiere cerrar `B-1`** antes de emisión definitiva). |
| **AGENT-03 — OCR Local** | Detección automática de PDFs escaneados, rasterizado con `pdftoppm`, reconocimiento en español (`spa`) con Tesseract local, preservación del PDF original, generación de derivado con hash y caché por SHA-256. | Verificado localmente con PDFs sintéticos escaneados. |
| **Dashboard Institucional y RBAC** | Gestión de solicitudes, carga manual multi-PDF, visor PDF local sin CDN, horarios en `America/Bogota`, resolución de conflictos con justificación, roles (`admin`, `engineer`, `operator`), diagnóstico técnico y auditoría. | Verificado localmente (ajustes menores `NB-2` y `NB-4` pendientes). |
| **Integración Correo Institucional** | Conector agnóstico de proveedor (`IMAP` / `SMTP` sobre TLS, contraseña u `OAuth2/XOAUTH2`), lectura no destructiva, deduplicación, lista blanca de destinatarios y borradores de respuesta aprobados. | Preparado para calibración con `infraestructura.sise@cauca.gov.co`. |
| **Integración SECOP II** | Automatización Playwright en modo exclusivamente de lectura y descarga, parametrizada por entidad y credenciales externas, sin dependencias personales. | Preparado para calibración institucional (`SECOP-01`). |
| **Integración SIA Observa** | Flujo Playwright separado en solo lectura, `SIA_DRY_RUN` y carga real autorizada con prevención de duplicados y compuerta Fail-Closed. | Preparado para calibración institucional (`SIA-01` / `SIA-02`). |

## Qué automatiza vs. qué exige decisión humana

- **Automatiza:** ingesta/descarga documental, OCR local, clasificación por contenido, detección de duplicados/faltantes/ajenos, extracción de metadatos contractuales, preparación de borradores Word/Excel y borrador de respuesta.
- **Exige decisión humana nominal auditada:** resolución de conflictos de versiones, autorización de carga en SIA Observa, aprobación de certificados definitivos y aprobación de envío de respuestas al solicitante.
