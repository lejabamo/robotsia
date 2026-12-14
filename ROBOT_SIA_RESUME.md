# RobotSIA 2.1 RC1 — Documento de Continuidad Operacional (`ROBOT_SIA_RESUME.md`)

> **Última actualización:** 14 de diciembre de 2026  
> **Entrega vigente:** **`RobotSIA-2.1-RC2-PREPROD`** (`DELIVERY-01`, rama `release/v2.1-rc2-preprod`, tag local `delivery/v2.1-rc2-preprod`) — candidata instalable para pruebas de despliegue e integración por el equipo de ingenieros de la Secretaría de Educación del Cauca (**no certificada aún para producción**).  
> **Veredicto RC1 previo:** Aprobado en alcance funcional e interfaz (`bafafe7`), restauración **SAF-03-R2 PASS** (`3103`) y perfil **PREPROD-01** (`053e5d2`, `3104`).  
> **Estado de ejecución:** `3100` (aislado), `3103` (SAF-03-R2) y `3104` (PREPROD-01) activos y saludables. Sin merge ni push.

---

## 1. Estado Funcional Actual

- **Versión candidata:** RobotSIA **2.1 RC1** — **Aprobada en el alcance funcional e interfaz probado**:
  - Gestión documental interactiva V1–V2 en el Dashboard institucional (Gobernación del Cauca · GOV.CO), carga múltiple de PDFs aislada por solicitud/contrato/cuenta, análisis documental V2 real vía BullMQ, detección y comparación lado a lado de conflictos de versiones, resolución humana justificada, reanálisis, autorización SIA Fail-Closed y detención limpia en `integracion_deshabilitada` sin reintentos automáticos.
  - Cuatro correcciones de interfaz aprobadas en **SAF-02-R2** (`bafafe7`):
    1. Interpretación explícita de timestamps UTC SQLite y visualización consistente en `America/Bogota` sin doble conversión ni alteración de registros históricos.
    2. Cobertura documental V2 en listado general obtenida desde fuente canónica (`completitud_json` / `analysis_snapshot_json`), distinguiendo `100 %`, `0 %` y `Sin analizar`.
    3. Conservación coherente de etapa y progreso en bloqueos externos: descarga SECOP en `Origen Docs` (`20 %`) y carga SIA en `Carga SIA` (`55 %`), sin retrocesos artificiales ni indicadores falsos de éxito.
    4. Visor PDF local con `PDF.js` servido localmente (`/vendor/pdfjs/pdf.js` y `/vendor/pdfjs/pdf.worker.js`), sin CDN, con acceso autenticado, aislamiento por solicitud, navegación multipágina (`Anterior` / `Siguiente`), zoom y manejo visible de errores.
- **Pruebas automatizadas:** **25/25 suites · 181/181 pruebas Jest en verde** (`npm test`), preservando 0 regresiones respecto al baseline estable.

---

## 2. Ramas, Commits y Tags Preservados

| Referencia | Hash | Rol / Estado |
|---|---|---|
| `release/v2.0-mvp` | `a35db43` | Baseline estable 2.0 (intacto, sin merge) |
| `feature/agent-01-document-brain` | `b5962d6` | Cierre técnico aprobado de AGENT-01 (intacto) |
| `checkpoint/robotsia-2026-12-03` *(tag local)* | `9d18e6d` | Checkpoint previo post-RC1-BUG-001 (intacto) |
| `feature/robotsia-2.1-functional` *(código RC1)* | **`bafafe7`** / `557ce9f` | RobotSIA 2.1 RC1 + RC1-BUG-001 + 4 correcciones SAF-02-R1 + continuidad (preservada) |
| `feature/robotsia-2.1-preprod` *(preproducción)* | `053e5d2` | PREPROD-01: controles granulares Fail-Closed, perfil `docker-compose.preprod.yml` (`3104`) e indicador de integraciones |
| `release/v2.1-rc2-preprod` *(entrega RC2)* | `1ab8588` + cierre documental | **DELIVERY-01 (`RobotSIA-2.1-RC2-PREPROD`)** — distribución instalable validada en instalación limpia; tag `delivery/v2.1-rc2-preprod` |

*(El commit inmediatamente posterior a `bafafe7` en `feature/robotsia-2.1-functional` corresponde exclusivamente a esta actualización de `ROBOT_SIA_RESUME.md` y no modifica código fuente.)*

---

## 3. Imágenes Docker Preservadas

| Imagen y etiqueta | ID exacto (SHA-256) | Tamaño | Procedencia verificada |
|---|---|---:|---|
| `robotsia-release-app:2.1-rc1-bafafe7` | `sha256:322d770df7584b56304d07d788de7e748736a1f8966d2336c16d64948b7ee2c7` | 556 MB | Construida desde `feature/robotsia-2.1-functional` (`bafafe7`) |
| `robotsia-release-workers:2.1-rc1-bafafe7` | `sha256:aed9ff5376bc4061a98c696a87579f3e3ebda5b60e52ad92b431c20ac966e0e1` | 2.14 GB | Construida desde `feature/robotsia-2.1-functional` (`bafafe7`) |
| `robotsia-release-app:2.1-rc1-9d18e6d` | `sha256:bce1f4aea07830b3bb880614ff737b03b51545f68ea6d1d6e1cac6601bea3d70` | 556 MB | Checkpoint anterior (`9d18e6d`, preservado) |
| `robotsia-release-workers:2.1-rc1-9d18e6d` | `sha256:069260e396f202d41a704e50998cb2a7ae928d5a5f5d2b291fce3d469193f0b2` | 2.14 GB | Checkpoint anterior (`9d18e6d`, preservado) |

> **Advertencia de trazabilidad de etiquetas:** Las etiquetas `robotsia-release-app:v2.0-mvp` y `robotsia-release-workers:v2.0-mvp` en el daemon local apuntan a los mismos IDs de imagen de RC1 (`bafafe7`) porque `docker-compose.isolated.yml` utiliza esos nombres de imagen. **No deben declararse como imágenes del baseline estable `a35db43`** sin reconstruir explícitamente desde `release/v2.0-mvp`.

---

## 4. Comandos Exactos de Arranque y Parada

Todos los comandos operan exclusivamente sobre el stack aislado `robotsia-release-isolated` desde la raíz `C:\Users\jefes\OneDrive\Desktop\Automatizacion-SIA-release`:

```powershell
# Reanudar entorno aislado (sin reconstruir ni borrar volúmenes ni datos)
cd "C:\Users\jefes\OneDrive\Desktop\Automatizacion-SIA-release"
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated start

# Verificar salud del servidor y estado de contenedores
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated ps
curl http://localhost:3100/api/health

# Detener entorno de forma segura (conserva contenedores y volúmenes intactos)
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated stop
```

- **URL del Dashboard:** `http://localhost:3100`
- **Mailpit aislado (local):** `http://127.0.0.1:8125`
- **Prohibido en operación rutinaria:** ejecutar `docker compose down -v` (borraría los volúmenes nombrados).

---

## 5. Ubicación y Comprobación de Respaldos (Fuera de Git)

### Respaldo vigente de `bafafe7` (11 de diciembre de 2026)

Generado con `0` jobs activos y `0` en espera en BullMQ, `REDIS SAVE = OK`, `PRAGMA wal_checkpoint(TRUNCATE)` y `VACUUM INTO`:

- **Directorio:** `C:\Users\jefes\.gemini\antigravity\brain\28ba27a1-445b-4644-8645-c1b103676877\scratch\backups\robotsia-2026-12-11_bafafe7\`
  - `sqlite\auditoria_isolated.db` — **839,680 bytes** · SHA-256 `ccbc5d56ea6a798038962bcfdea223c9022e34a247e19b9c2c19338c614aeba8` · `PRAGMA integrity_check = ok`
  - Conteo verificado sobre la copia SQLite: **7** solicitudes (`#1`–`#5` preservadas + sintéticas `#6` y `#7`), **5** expedientes, **5** decisiones humanas, **105** eventos de auditoría (solicitud `#5`: `EXP:5:9827-2026:C2`, `v5`, `2` decisiones, `33` eventos de auditoría).
  - `storage\` — 2 archivos (copia completa de `/app/storage`)
  - `downloads\` — 67 archivos (incluyendo los 7 PDFs intactos de `sol_5_9827-2026_c2`)
  - `redis\` — 4 archivos de persistencia Redis
  - `manifest.json` — registro de hashes, conteos e IDs de imagen.

### Respaldo histórico anterior de `9d18e6d` (3 de diciembre de 2026, preservado)

- **Directorio:** `C:\Users\jefes\.gemini\antigravity\brain\28ba27a1-445b-4644-8645-c1b103676877\scratch\backups\robotsia-2026-12-03_9d18e6d\`
  - `sqlite\auditoria_isolated.db` (761,856 bytes · SHA-256 `d5d46dd28d92785277e5af7366121aa9c09748a814241db81982cb1e70c83b34`).
- **Volúmenes Docker preservados:** `robotsia-release-isolated_iso_app_storage`, `robotsia-release-isolated_iso_redis_data`, `robotsia-release-isolated_iso_worker_downloads`, `robotsia-release-isolated_iso_worker_screenshots`.

---

## 6. Resultados de Evaluaciones Independientes y Evidencias

### SAF-02 (3 de diciembre de 2026) y corrección RC1-BUG-001 (`9d18e6d`)
- **Resultado inicial:** FAIL por falsa clasificación `NEEDS_OCR` de los dos informes del supervisor en `#5` debido a `byteOffset > 0` del *Buffer pool* de Node.js en `pdf-parse`, enmascaramiento de `EXTRACTION_ERROR` y ausencia de reglas genéricas para encabezados `INFORME DEL SUPERVISOR` / `INFORME DEL CONTRATISTA`. Corregido en `9d18e6d`.
- **Evidencia original:** `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\RobotSIA_SAF02_prueba_y_evidencias.zip`

### SAF-02-R1 (11 de diciembre de 2026 — Evaluación independiente del flujo funcional)
- **Resultado:** **APROBADO con observaciones de interfaz.**
- **Verificado en solicitud `#5` (`9827-2026`, cuenta `2`):**
  - 7 PDFs reconocidos sin pendientes de OCR y documento ajeno excluido como `MISMATCH`.
  - Conflicto resuelto seleccionando versión 1 con justificación auditada.
  - Reanálisis a **`v5`: `COMPLETO`, `100 %`, `0` conflictos**.
  - Autorización explícita registrada.
  - Carga detenida en **`Integración Deshabilitada`**, sin reintentos durante **120 segundos** (cola `sia-upload`: `0` activos, `0` en espera, `0` fallidos).
  - Decisiones y estado preservados tras recarga.
- **Observaciones detectadas (resueltas posteriormente en `bafafe7`):** visor PDF gris en navegador integrado, cobertura ausente en listado general, desfase horario UTC/Bogotá entre decisiones y auditoría, y retroceso de etapa/progreso en `integracion_deshabilitada`.
- **Rutas de evidencia SAF-02-R1:**
  - Paquete completo: `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\RobotSIA_SAF02_R1_resultados_2026-12-11.zip`
  - Captura estado final `#5`: `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\SAF02_R1_2026-12-11\11_estado_final.jpg`

### SAF-02-R2 (11 de diciembre de 2026 — Evaluación independiente de las cuatro correcciones de interfaz sobre `bafafe7`)
- **Resultado:** **APROBADO para las cuatro correcciones de interfaz.**
- **Verificado en navegador por el evaluador independiente:**
  - Horarios de decisiones y auditoría coinciden en `America/Bogota`.
  - Cobertura en listado y detalle distingue **`100 %`**, **`0 %`** y **`Sin analizar`**.
  - Bloqueos muestran la etapa y progreso correctos: **SECOP `20 %` (`Origen Docs`)** y **Carga SIA `55 %` (`Carga SIA`)**.
  - Visor PDF local legible; navegación de tres páginas y controles de zoom funcionan.
  - Solicitud `#5` intacta (`v5`, 2 decisiones, 33 eventos de auditoría); integraciones externas bloqueadas.
- **Verificaciones explícitamente NO repetidas en SAF-02-R2 independiente:**
  1. **Error PDF `404`** en el visor (verificado únicamente en la prueba del desarrollador: `saf02r2_09_visor_error_visible.png`).
  2. **Funcionamiento sin conectividad de red** (verificado únicamente en la prueba del desarrollador con bloqueo de rutas externas en Playwright).
- **Rutas de evidencia SAF-02-R2:**
  - Paquete completo (informe + 15 capturas): `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\RobotSIA_SAF02_R2_resultados_2026-12-11.zip`
  - Captura visor PDF corregido: `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\SAF02_R2_2026-12-11\04_visor_acta.jpg`

### SAF-03-R2 (14 de diciembre de 2026 — Restauración completa y validación visual)
- **Resultado:** **PASS operacional y visual** sobre el proyecto nuevo `robotsia-restore-rc1-r2-20261211` (`http://localhost:3103`), utilizando red `backend` interna (`redis` y `workers` exclusivos) + red `frontend` dedicada solo a `app`, imágenes exactas de `bafafe7` y comparador `sqlite-typed-v1` sin modificaciones.
- **Verificado:** 74 archivos `seed` intactos, `17/17` tablas canónicas idénticas antes y después de **120 s**, `0` jobs pendientes en Redis antes y después de 120 s, contenedores originales (`3100`) intactos, y validación visual en navegador en `http://localhost:3103`: 7 solicitudes, `#5` en `v5`, `100 %`, 2 decisiones, 33 eventos, 7 PDFs, acta legible, horarios `America/Bogota` coincidentes y `Carga SIA` (`55 %`).
- **Evidencia SAF-03-R2:** `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\SAF03_R2_RESTORE_RC1_2026-12-11\evidence\result.json`

### PREPROD-01 (14 de diciembre de 2026 — Perfil de preproducción y controles granulares Fail-Closed)
- **URL:** `http://localhost:3104` (proyecto `robotsia-preprod`, BD `/storage/auditoria_preprod.db`, volúmenes/redes/Redis independientes).
- **Pruebas automatizadas:** **26/26 suites · 187/187 pruebas Jest PASS** (`src/v1/tests/preprod-integration-controls.test.js`).
- **Controles efectivos por defecto:** `BLOCK_EXTERNAL_INTEGRATIONS=true` (prevalece sobre todos), `ENABLE_EMAIL_IMAP=false`, `ENABLE_EMAIL_SMTP=false`, `ENABLE_SECOP_INTEGRATION=false`, `ENABLE_SIA_INTEGRATION=false`, `ENABLE_SIA_UPLOAD=false`, `SIA_DRY_RUN=true`, `ALLOWED_EMAIL_RECIPIENTS=""`. Credenciales demo rechazadas (`401`); `.env.preprod` excluido de Git.
- **Comandos de operación `robotsia-preprod`:**
  - Arranque: `docker compose -f docker-compose.preprod.yml -p robotsia-preprod up -d`
  - Parada segura: `docker compose -f docker-compose.preprod.yml -p robotsia-preprod stop`
- **Próximo paso autorizado pendiente:** **PREPROD-02** (primera prueba real solo lectura contra SECOP II con credenciales y contrato piloto autorizados por el responsable en `.env.preprod`).

### DELIVERY-01 — Distribución Instalable `RobotSIA-2.1-RC2-PREPROD` (14 de diciembre de 2026)
- **Rama y tag:** `release/v2.1-rc2-preprod` · tag local `delivery/v2.1-rc2-preprod` (creado tras validar instalación limpia).
- **Paquete instalable (fuera de Git):** `dist/RobotSIA-2.1-RC2-PREPROD.zip` (auditado automáticamente: 0 secretos, 0 `.env`, 0 bases `.db`, 0 PDFs reales, 0 rutas locales del desarrollador, 0 nombres personales).
- **Pruebas automatizadas:** **26/26 suites · 189/189 pruebas Jest PASS**.
- **Instalación limpia validada:** descomprimido en carpeta nueva, proyecto Docker efímero `robotsia-rc2-clean-test` (`http://localhost:3105`, BD vacía), `install.ps1` + `diagnostico.ps1` OK, credenciales demo rechazadas (`401`), login con admin aprovisionado OK, creación manual + 5 PDFs + Cerebro Documental V2 OK, parada/reinicio (`stop.ps1` → `start.ps1`) con persistencia verificada, y limpieza del proyecto efímero preservando `3100`, `3103` y `3104`.
- **Correo institucional preparado:** parametrizado de forma agnóstica de proveedor para `infraestructura.sise@cauca.gov.co` (`IMAP_READ_ONLY=true`, deduplicación local en SQLite `correos_procesados`, `ALLOWED_EMAIL_RECIPIENTS` Fail-Closed; autenticación implementada: `password` sobre TLS; OAuth2/XOAUTH2 pendiente si el proveedor lo exige).
- **Documentación entregada en `docs/delivery-rc2/` y raíz del ZIP:** `MANUAL_INSTALACION.md`, `GUIA_PRUEBAS_INTEGRACION.md` (`DEPLOY-01`, `SECOP-01`, `DOC-01`, `MAIL-01`, `MAIL-02`, `MAIL-03`, `SIA-01`), `PLANTILLA_REPORTE_INCIDENCIAS.md` y `VERSION.json`.
- **Pendiente de ejecución por el equipo de despliegue:** las pruebas institucionales reales (`SECOP-01`, `DOC-01` con contrato real, `MAIL-01`/`02`/`03` y `SIA-01` en `DRY_RUN`) no se ejecutan desde el equipo del desarrollador.

### RC3 FEATURE COMPLETE — Finalización Funcional y Transferencia Tecnológica (14 de diciembre de 2026)
- **Rama y tag:** `feature/robotsia-2.1-feature-complete` · tag local `delivery/v2.1-rc3-feature-complete`.
- **Paquete de transferencia (fuera de Git):** `dist/RobotSIA-2.1-RC3-FEATURE-COMPLETE.zip` (preservando intacto `dist/RobotSIA-2.1-RC2-PREPROD.zip`; incluye código fuente completo + pruebas automatizadas + Dockerfiles/Compose + scripts Linux/Windows + plantillas oficiales Word + 9 documentos de transferencia en `docs/` + `ROBOT_SIA_RESUME.md` sanitizado + `VERSION.json`).
- **Módulos completados y verificados:**
  1. **RBAC y Seguridad (`6d8f766`):** roles institucionales `admin` (Administrador Técnico), `ingeniero` (Ingeniero de Soporte), `operador` (Operador SIA, más aliases `supervisor`/`visor`), gestión de usuarios `/api/usuarios` (solo `admin`), `/api/diagnostico` y `/api/colas` (solo `admin`/`ingeniero`, `403` para `operador`), soporte `TRUST_PROXY`/`CORS_ORIGIN` para despliegue detrás de HTTPS, y **cero dependencias CDN externas en el frontend** (Google Fonts removidos de `dashboard.html`).
  2. **AGENT-03 OCR Local (`d5b4c50`):** `LocalPdfOcrAdapter` con `tesseract-ocr` + `tesseract-ocr-spa` + `poppler-utils` en `Dockerfile.workers` (100% local, cero APIs externas), selectivo por página sin texto nativo, preservación inmutable del PDF original, derivado `_ocr/<hash16>_ocr.json`, caché persistente en `ocr_artefactos` por SHA-256 y bloqueo `OCR_REQUIRES_HUMAN_REVIEW` ante calidad ambigua/insuficiente.
  3. **AGENT-02 Generación Word y Excel (`191da2a`):** `InstitutionalDocumentGenerator` sobre `datosContratoConsolidados` V2 para Persona Natural y Persona Jurídica (mapeando `EMP_CONTRATISTA`, `NIT` y representante legal sobre las plantillas oficiales), bloqueo Fail-Closed ante faltantes/contradicciones sin inventar campos, generación versionada `.docx` + `.xlsx` en `documentos_generados`, descarga autenticada, aprobación inmutable y regeneración controlada sin sobrescribir versiones aprobadas.
  4. **SIA Observa Completo y Correo Institucional OAuth2/Borradores (`2f719a8`):** modos separados `navigation_only` / `DRY_RUN` / `authorized_real_upload`, `SIA_ENTITY_NAME` y `SIA_SELECTORS_OVERRIDE`, verificación previa/posterior anti-duplicados y bloqueo `AMBIGUA_REQUIERE_VERIFICACION` sin reintento ciego ante escrituras inciertas; correo agnóstico de proveedor con `password` + `oauth2_xoauth2` (RFC 7628), parser White-Box determinista (`extraerDatosCorreoDeterminista`) y ciclo completo de `borradores_respuesta` con aprobación humana obligatoria y bloqueo Fail-Closed SMTP.
  5. **UX Operador y Dashboard RC3 (`2482094`):** traducción a español comprensible de bloqueos V2 con `<details>Ver detalle técnico</details>`, pestañas **Certificados (Word/Excel)** y **Respuestas** en el Expediente, badge **OCR Local** en Inventario, confirmación explícita antes de carga SIA y vistas RBAC de **Diagnóstico Técnico** y **Usuarios y Roles**.
  6. **Pruebas automatizadas (`0de69ec`, `ad2b89f`):** **30/30 suites · 204/204 pruebas Jest PASS**.
  7. **Validación de instalación limpia real en Docker (`robotsia-rc3-clean-test`, puerto `3106`, BD vacía):** verificación real de **Tesseract 5.3.0 español** sobre PDF escaneado solo imagen (95.65% confianza, `ACTA_INICIO` clasificada y cacheada en `ocr_artefactos`), generación/descarga/aprobación inmutable de Word + Excel, borrador de respuesta con bloqueo Fail-Closed SMTP (`403`), separación RBAC (`403` operador en `/api/usuarios`, `/api/diagnostico`, `/api/colas`), persistencia comprobada tras `stop`/`start`, 4 capturas verificadas visualmente y limpieza del proyecto temporal preservando `3100`, `3103` y `3104` saludables.
- **Documentación de transferencia en `docs/delivery-rc3/`:** `MANUAL_INSTALACION.md`, `MANUAL_TECNICO.md`, `MANUAL_OPERADOR.md`, `GUIA_INTEGRACION_INSTITUCIONAL.md`, `GUIA_CALIBRACION_PLAYWRIGHT.md`, `GUIA_CONFIGURACION_CORREO.md`, `MATRIZ_FUNCIONALIDADES_Y_LIMITACIONES.md`, `PLAN_TRANSFERENCIA_INGENIEROS.md` y `PLANTILLA_REPORTE_INCIDENCIAS.md`.
- **Pendiente de ejecución por el equipo de 2 ingenieros con credenciales institucionales:** calibración real de selectores SECOP II (`SECOP-01`) y SIA Observa (`SIA-01` en `DRY_RUN`), y pruebas reales de buzón institucional (`MAIL-01`/`02`/`03` en `infraestructura.sise@cauca.gov.co`).

---

## 7. Estado Preservado de las Solicitudes en SQLite

- **Solicitudes `#1`–`#5` preservadas sin alteraciones**, en particular **`#5` (`9827-2026`, cuenta `2`)**:
  - Expediente `EXP:5:9827-2026:C2`, versión **`v5`**, `COMPLETO`, cobertura **`100 %`**, `0` conflictos, `0` `NEEDS_OCR`, `7` PDFs locales, `2` decisiones humanas auditadas (resolución de conflicto y autorización SIA), `33` eventos de auditoría, detenida en `integracion_deshabilitada` (presentada en `Carga SIA` / `55 %` en modo solo lectura sin mutar el registro histórico).
- **Solicitudes sintéticas creadas para validar ambos puntos de bloqueo y multipágina (`bafafe7`):**
  - `#6` (`SYN-SECOP-2026`, cuenta `1`): bloqueo en descarga SECOP (`Origen Docs`, `20 %`, `Sin analizar`).
  - `#7` (`9940-2026`, cuenta `3`): incluye PDF sintético de 3 páginas; autorizada en `v2` (`100 %`) y bloqueada en carga SIA (`Carga SIA`, `55 %`).

---

## 8. Funcionalidades Pendientes y Limitaciones Conocidas

1. **Verificaciones pendientes de repetición independiente (si se requieren antes de despliegue):** error PDF `404` en el visor y operación completamente sin red.
2. **Fuente tipográfica externa heredada del baseline:** `dashboard.html` conserva enlaces a Google Fonts de la v2.0 (con fallback a fuentes locales del sistema); el visor PDF no realiza solicitudes externas.
3. **OCR real** para documentos escaneados genuinamente sin capa de texto (`PENDING_OCR`).
4. **Integraciones SECOP II, SIA Observa y correo institucional** (calibración controlada en preproducción).
5. **Generación de certificados (`AGENT-02`)** conectada estrictamente a `datosContratoConsolidados` V2 y validación sobre Holdout Set (incluyendo Persona Jurídica).
6. **Configuración de autenticación y gestión de usuarios para despliegue institucional** (las credenciales de prueba del entorno aislado ya están bloqueadas automáticamente en `NODE_ENV=production`).

---

## 9. Restricciones de Seguridad Vigentes

- `BLOCK_EXTERNAL_INTEGRATIONS=true` y `DISABLE_EMAIL_POLLING=true` activos en `robotsia-iso-app` y `robotsia-iso-workers`.
- Red `iso-backend` marcada `internal: true` y `extra_hosts` bloqueando dominios de SECOP II, SIA Observa, Gmail y OpenAI hacia `127.0.0.1`.
- Autorización por rol (`requiereRol('admin', 'supervisor')`), aislamiento físico por solicitud/contrato/cuenta, validación `%PDF-` y protección anti path-traversal.
- Sin credenciales, PII ni PDFs reales incorporados al repositorio Git.

---

## 10. Próximos Pasos Sujetos a Autorización Explícita

No iniciar ninguna actividad sin autorización expresa:
1. Decidir estrategia de merge controlado de `feature/robotsia-2.1-functional` hacia la rama de release y etiquetado formal de RC1.
2. Evaluar si se requiere verificación independiente adicional del error PDF `404` y operación sin red.
3. Planificar e iniciar **AGENT-02** (certificados DOCX/Excel sobre `datosContratoConsolidados` V2 + Holdout Set) y/o adaptador OCR real.
4. Ventana controlada de preproducción para calibración real de SECOP II, SIA Observa y correo institucional.
