# Manual Técnico y Arquitectura — RobotSIA 2.1 RC3 Feature Complete

## 1. Arquitectura General
RobotSIA opera con arquitectura híbrida **White-Box First** sobre Node.js 20, SQLite (`better-sqlite3`), Redis 7 + BullMQ, Playwright y Tesseract OCR local, desplegada en tres contenedores aislados:
- **`preprod-app` (Express + Socket.IO + SPA Institucional):** conectado a red `frontend` (loopback) y `backend` (`internal: true`). Sin dependencias CDN externas (visor PDF.js 100% local en `src/dashboard/vendor/pdfjs/`).
- **`preprod-workers` (BullMQ + Playwright + Ghostscript + Tesseract `spa` + Poppler):** conectado a `backend` y `egress`. Ejecuta validación física, OCR local selectivo, Cerebro Documental V2, SECOP II, SIA Observa, generación documental y correo controlado.
- **`preprod-redis` (Redis 7 AOF con contraseña):** conectado únicamente a `backend` (`internal: true`).

## 2. Módulos Principales
| Módulo | Ubicación | Responsabilidad |
|---|---|---|
| **AGENT-01 (Cerebro Documental V2)** | `src/v2/` | Taxonomía, sanitización anti prompt-injection, clasificación por contenido multipágina, resolución de cuenta/periodo, extracción contractual determinista, consolidación por jerarquía de fuentes y repositorio SQLite (`SqliteExpedienteRepository`). |
| **AGENT-02 (Generación Word/Excel)** | `src/v2/infrastructure/documents/InstitutionalDocumentGenerator.js` | Generación versionada `.docx` (Persona Natural y Persona Jurídica con `EMP_CONTRATISTA`, `NIT` y representante legal) y `.xlsx` con trazabilidad V2, bloqueo Fail-Closed ante faltantes/contradicciones y aprobación inmutable. |
| **AGENT-03 (OCR Local)** | `src/v2/infrastructure/ocr/LocalPdfOcrAdapter.js` | OCR 100% local con `pdftoppm` + `tesseract -l spa`, selectivo por página sin capa de texto, preservación de PDF original, derivado `_ocr/<hash16>_ocr.json`, caché en `ocr_artefactos` y bloqueo `OCR_REQUIRES_HUMAN_REVIEW` ante calidad ambigua/insuficiente. |
| **Puente V1–V2 & Gate Fail-Closed** | `src/v2/infrastructure/bridge/DocumentBrainBridge.js` | Punto único de análisis documental, aislamiento físico `downloads/sol_<id>_<contrato>_c<cuenta>`, Gate de 10 controles antes de SIA y bloqueo ante cargas previas completadas o ambiguas. |
| **Controles Granulares** | `src/config/integration-controls.js` | Interruptor maestro `BLOCK_EXTERNAL_INTEGRATIONS` + banderas independientes (`ENABLE_EMAIL_IMAP`, `ENABLE_EMAIL_SMTP`, `ENABLE_SECOP_INTEGRATION`, `ENABLE_SIA_INTEGRATION`, `ENABLE_SIA_UPLOAD`, `SIA_DRY_RUN`, `ALLOWED_EMAIL_RECIPIENTS`). |
| **SECOP II y SIA Observa** | `src/playwright/secop-download.js`, `src/playwright/sia-upload.js` | SECOP solo lectura parametrizado por entidad (`SECOP_ENTITY_NAME`). SIA con modos `navigation_only` / `DRY_RUN` / `authorized_real_upload`, verificación previa y posterior, prevención de duplicados y protección ante escrituras ambiguas sin reintento ciego. |
| **Correo Institucional** | `src/services/email-service.js`, `src/ai/extractor.js`, `src/workers/email-worker.js` | IMAP/SMTP sobre TLS agnóstico de proveedor (`password` y `oauth2_xoauth2`), lectura en solo lectura (`IMAP_READ_ONLY=true`), deduplicación local (`correos_procesados`), parser White-Box determinista y ciclo de borradores aprobados (`borradores_respuesta`). |
| **RBAC y Seguridad** | `src/api/middleware/auth.js`, `src/server.js` | JWT + bcrypt cost 12, roles `admin`, `ingeniero`, `operador` (más `supervisor`/`visor`), bloqueo `403` en backend para rutas técnicas y de usuarios, anti path-traversal y validación SHA-256. |

## 3. Esquema SQLite (Única Fuente de Verdad)
- **Operación y auditoría:** `usuarios`, `solicitudes`, `auditoria`, `supervisiones`, `correos_procesados`.
- **Cerebro Documental V2:** `v2_schema_migrations`, `expedientes_sia`, `expediente_documentos_agregado`, `expediente_evidencias_agregado`, `expediente_archivos_fisicos`, `expediente_segmentos_logicos`, `expediente_campos_consolidados`, `expediente_anomalias_conflictos`, `expediente_seleccion_activa`, `expediente_eventos_dominio`, `expediente_decisiones_humanas`, `expediente_archivos_derivados`, `expediente_operaciones_carga`.
- **Módulos RC3:** `documentos_generados`, `borradores_respuesta`, `ocr_artefactos`.

## 4. Pruebas Automatizadas
Ejecutar localmente (Node 20):
```bash
npm install
npm test
```
Suite actual: **30 suites / 204 pruebas automatizadas** (dominio V2, seguridad anti prompt-injection, OCR, generación Word/Excel, controles Fail-Closed, SIA ambiguo, OAuth2/XOAUTH2, RBAC y persistencia).
