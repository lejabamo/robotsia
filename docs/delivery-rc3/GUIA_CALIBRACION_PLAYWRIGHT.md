# Guía de Calibración Playwright (SECOP II y SIA Observa) — RobotSIA 2.1 RC3

> **Nota de responsabilidad:** Ninguna sesión real de SECOP II ni SIA Observa fue ejecutada desde el computador de desarrollo. El Ingeniero 1 deberá calibrar los selectores contra los portales reales con credenciales institucionales autorizadas antes de habilitar carga real.

---

## 1. SECOP II (`src/playwright/secop-download.js`)
- **Operación estrictamente de lectura y descarga.**
- **Variables de parametrización (sin editar código):**
  - `SECOP_URL`, `SECOP_USER`, `SECOP_PASSWORD`
  - `SECOP_ENTITY_NAME` (ej. `GOBERNACIÓN DEL CAUCA`)
  - `SECOP_PROFILE_LABEL` (si el usuario tiene varios perfiles en SECOP II)
  - `SECOP_HEADLESS=false` (temporalmente en estación de ingeniería para inspección visual)
  - `SECOP_TIMEOUT_MS=60000`
- **Eventos auditados ante incidencias:** fallos de autenticación, presencia de MFA/CAPTCHA (RobotSIA **no intenta evadir controles de autenticación**, detiene y reporta), cambios de selectores y contrato no encontrado.

## 2. SIA Observa (`src/playwright/sia-upload.js`)
- **Tres modos estrictamente separados:**
  1. `navigation_only`: autenticación, selección de entidad (`SIA_ENTITY_NAME`), búsqueda de contrato y verificación previa de anexos sin mutación.
  2. `DRY_RUN` (`SIA_DRY_RUN=true`, valor por defecto): ejecuta todo el flujo de navegación + inspección de tabla de anexos, guarda captura `sia_dry_run_<contrato>.png` y `sia_evidencia_<contrato>_<ts>.json`, y **jamás** pulsa `Insertar` ni marca `carga_completada`.
  3. `authorized_real_upload`: requiere simultáneamente `BLOCK_EXTERNAL_INTEGRATIONS=false`, `ENABLE_SIA_INTEGRATION=true`, `ENABLE_SIA_UPLOAD=true`, `SIA_DRY_RUN=false`, expediente completo V2, autorización humana vigente y confirmación explícita del operador.
- **Calibración de selectores sin editar código (`SIA_SELECTORS_OVERRIDE`):**
  Puede sobrescribir selectores en `.env.preprod` mediante JSON:
  ```env
  SIA_SELECTORS_OVERRIDE={"menuContratos":"#miMenu","btnInsertar":"#btnGuardarAnexo"}
  ```
  Claves soportadas: `userInput`, `passInput`, `loginBtn`, `menuContratos`, `inputContrato`, `btnConsultar`, `lupa`, `seccionDocumentos`, `tablaAnexos`, `btnAnexar`, `selectEtapa`, `selectFase`, `selectDocumento`, `inputArchivo`, `btnInsertar`.
- **Prevención de duplicados y escrituras ambiguas:**
  - Antes de subir, inspecciona `tablaAnexos`; si el archivo ya figura cargado, omite el duplicado remoto.
  - Si ocurre un timeout o desconexión **después** de iniciar `btnInsertar.click()`, RobotSIA **NO reintenta automáticamente**, registra `AMBIGUA_REQUIERE_VERIFICACION` en `expediente_operaciones_carga` y bloquea intentos posteriores hasta que un ingeniero/operador verifique directamente en SIA Observa qué quedó cargado.
