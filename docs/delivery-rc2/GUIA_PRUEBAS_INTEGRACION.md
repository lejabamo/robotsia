# Guía de Pruebas de Integración Institucional — RobotSIA 2.1 RC2

> **Importante:** Ninguna de las pruebas institucionales (`SECOP-01`, `DOC-01`, `MAIL-01`, `MAIL-02`, `MAIL-03`, `SIA-01`) ha sido ejecutada contra plataformas productivas por el equipo de desarrollo. Su ejecución y aprobación corresponden al equipo de ingenieros de despliegue con credenciales y contratos autorizados.

> **Regla de oro de seguridad:** Habilite **una sola integración a la vez** en `.env.preprod`, ejecute su caso de prueba, guarde las evidencias y restablezca `BLOCK_EXTERNAL_INTEGRATIONS=true` al concluir.

---

## Caso 1 — `DEPLOY-01`: Instalación limpia y controles Fail-Closed

- **Prerrequisitos:** Docker Engine/Desktop instalado, `.env.preprod` configurado con secretos propios y administrador inicial (>= 12 caracteres), `BLOCK_EXTERNAL_INTEGRATIONS=true`, todos los `ENABLE_*=false`, `SIA_DRY_RUN=true`.
- **Pasos:**
  1. Ejecutar `./scripts/install.sh` (o `.\scripts\install.ps1`).
  2. Ejecutar `./scripts/diagnostico.sh` (o `.\scripts\diagnostico.ps1`).
  3. Abrir `http://localhost:<APP_PORT>` e intentar iniciar sesión con `admin@sia.local` / `admin123`.
  4. Iniciar sesión con `PREPROD_ADMIN_EMAIL` / `PREPROD_ADMIN_PASSWORD`.
  5. Crear una solicitud manual de prueba, adjuntar 1 o más PDFs y ejecutar **Analizar documentos**.
  6. Detener (`stop`) y reiniciar (`start`) el stack y recargar el Dashboard.
- **Resultado esperado:**
  - `/api/health` responde `healthy` (`redis: true`, `database: true`).
  - Credenciales demo rechazadas (`401`).
  - Barra `ENTORNO PREPRODUCCIÓN` muestra `Bloqueo maestro: ACTIVO`, todas las integraciones `OFF` y `Modo DRY_RUN: ACTIVO`.
  - La solicitud y su análisis V2 persisten tras el reinicio.
- **Evidencia mínima:** Salida de `diagnostico`, captura de la barra `ENTORNO PREPRODUCCIÓN` y captura del expediente tras reinicio.

---

## Caso 2 — `SECOP-01`: Autenticación y descarga solo lectura de contrato autorizado

- **Prerrequisitos:** `DEPLOY-01` aprobado; credenciales autorizadas de SECOP II y código de contrato real piloto.
- **Configuración temporal en `.env.preprod`:**
  - `BLOCK_EXTERNAL_INTEGRATIONS=false`
  - `ENABLE_SECOP_INTEGRATION=true`
  - `SECOP_USER`, `SECOP_PASSWORD`, `SECOP_ENTITY_NAME` (y `SECOP_PROFILE_LABEL` si aplica)
  - Mantener `ENABLE_EMAIL_IMAP=false`, `ENABLE_EMAIL_SMTP=false`, `ENABLE_SIA_INTEGRATION=false`, `ENABLE_SIA_UPLOAD=false`, `SIA_DRY_RUN=true`.
  - Recrear contenedores: `docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p robotsia-preprod up -d --force-recreate preprod-app preprod-workers`.
- **Pasos:**
  1. Confirmar en el Dashboard `SECOP II: ON` y el resto en `OFF`.
  2. Crear nueva solicitud con el código del contrato piloto, número de cuenta y origen **`Descarga automática desde SECOP II`**.
  3. Aprobar la solicitud en el punto de control **`Aprobar`**.
  4. Observar el progreso y revisar los logs de `preprod-workers`.
- **Resultado esperado:**
  - `secop-worker` inicia sesión, localiza el contrato en solo lectura y descarga los documentos a la carpeta aislada `sol_<id>_<contrato>_c<cuenta>`.
  - Si aparece MFA, CAPTCHA, fallo de autenticación o cambio de selector, el error queda registrado con código específico (`SECOP_MFA_OR_CAPTCHA_REQUIRED`, `SECOP_AUTH_FAILED`, `SECOP_CONTRACT_NOT_FOUND`, `SECOP_SELECTOR_NOT_FOUND`) sin evadir controles.
  - No se dispara ninguna acción en SIA ni correo.
- **Evidencia mínima:** Logs anonimizados de `preprod-workers`, captura del expediente con los PDFs descargados o captura del error estructurado si requiere calibración de selectores.

---

## Caso 3 — `DOC-01`: Clasificación documental V2 del contrato descargado

- **Prerrequisitos:** `SECOP-01` ejecutado (o PDFs reales del contrato cargados manualmente en el expediente).
- **Pasos:**
  1. Abrir el expediente en el Dashboard y verificar la ejecución del análisis documental V2.
  2. Revisar las pestañas **Conflictos y Requisitos**, **Inventario y Evidencias** (incluyendo visor PDF local) y **Datos Consolidados V2**.
- **Resultado esperado:**
  - Clasificación por contenido (no por nombre de archivo), identificación de cuenta/periodo, detección real de faltantes, documentos `NEEDS_OCR` o conflictos de versión, sin falsas completitudes ni cargas automáticas.
  - Visor PDF local legible con navegación multipágina.
- **Evidencia mínima:** Capturas de cobertura/requisitos, inventario con páginas de evidencia, datos consolidados y visor PDF abierto.

---

## Caso 4 — `MAIL-01`: Conectividad con el buzón institucional (`infraestructura.sise@cauca.gov.co`)

- **Prerrequisitos:** Datos del servidor de correo institucional (`IMAP_HOST`, `IMAP_PORT`, `SMTP_HOST`, `SMTP_PORT`, mecanismo de autenticación y credenciales autorizadas para `infraestructura.sise@cauca.gov.co`).
- **Configuración temporal en `.env.preprod`:**
  - `BLOCK_EXTERNAL_INTEGRATIONS=false`
  - `ENABLE_EMAIL_IMAP=true`, `DISABLE_EMAIL_POLLING=true` *(deshabilitar polling automático durante la prueba puntual)*
  - `ENABLE_EMAIL_SMTP=true`
  - `IMAP_READ_ONLY=true` *(obligatorio: no modifica el buzón)*
  - `ALLOWED_EMAIL_RECIPIENTS=<correo_de_prueba_del_ingeniero>`
  - Recrear contenedores.
- **Pasos:**
  1. Ejecutar `./scripts/diagnostico.sh robotsia-preprod test-imap` (o `.\scripts\diagnostico.ps1 -Mode test-imap`).
  2. Ejecutar `./scripts/diagnostico.sh robotsia-preprod test-smtp` (o `.\scripts\diagnostico.ps1 -Mode test-smtp`).
- **Resultado esperado:**
  - `test-imap` devuelve `"ok": true, "readOnly": true` con conteo de mensajes de `IMAP_MAILBOX` (sin marcar ni mover nada).
  - `test-smtp` devuelve `"ok": true` (verificación de handshake/autenticación sin enviar mensajes).
  - Si el proveedor exige OAuth2/XOAUTH2 y rechaza `password`, documentar el mensaje exacto del servidor en la plantilla de incidencias.
- **Evidencia mínima:** Salida JSON de `test-imap` y `test-smtp` (sin contraseñas).

---

## Caso 5 — `MAIL-02`: Recepción controlada de solicitud de prueba (solo lectura, sin duplicados)

- **Prerrequisitos:** `MAIL-01` aprobado; `IMAP_READ_ONLY=true`, `ENABLE_EMAIL_IMAP=true`, `DISABLE_EMAIL_POLLING=false` (o disparo manual controlado), `IMAP_FROM_FILTER` apuntando al correo del ingeniero para aislar el mensaje de prueba.
- **Pasos:**
  1. Enviar un correo de prueba hacia `infraestructura.sise@cauca.gov.co` desde el correo del ingeniero con formato de solicitud de certificado (número de contrato, contratista y número de pago).
  2. Permitir un ciclo de lectura de `email-worker` (o consultar logs tras el intervalo `IMAP_POLL_INTERVAL_MINUTES`).
  3. Permitir un segundo ciclo sobre el mismo buzón.
  4. Verificar en el buzón institucional que el correo original sigue intacto (no eliminado, no movido, no marcado como leído).
- **Resultado esperado:**
  - En el primer ciclo se crea **una sola** solicitud en estado **`Pend. Aprobación`**, sin iniciar SECOP ni SIA y sin enviar respuesta al remitente.
  - En el segundo ciclo el mensaje se omite como duplicado (`duplicadosOmitidos >= 1`) gracias a `correos_procesados`.
- **Evidencia mínima:** Captura de la solicitud en `Pend. Aprobación`, log de deduplicación en el segundo ciclo y confirmación de buzón intacto.

---

## Caso 6 — `MAIL-03`: Envío restringido de correo de prueba (lista blanca)

- **Prerrequisitos:** `MAIL-01` aprobado; `ENABLE_EMAIL_SMTP=true`, `ALLOWED_EMAIL_RECIPIENTS` configurado con un único correo de prueba del equipo de despliegue.
- **Pasos:**
  1. Intentar enviar a un correo **NO** incluido en `ALLOWED_EMAIL_RECIPIENTS`:
     `./scripts/diagnostico.sh robotsia-preprod send-test no-autorizado@ejemplo.com`
  2. Enviar al correo autorizado en `ALLOWED_EMAIL_RECIPIENTS`:
     `./scripts/diagnostico.sh robotsia-preprod send-test <correo_autorizado>`
- **Resultado esperado:**
  - Paso 1 bloqueado (`RECIPIENT_NOT_IN_ALLOWLIST`), cero envíos externos.
  - Paso 2 entregado correctamente al buzón de prueba autorizado.
- **Evidencia mínima:** Salidas JSON de ambos comandos y captura del correo recibido en el buzón autorizado.

---

## Caso 7 — `SIA-01`: Autenticación y navegación SIA Observa en modo `SIA_DRY_RUN=true`

- **Prerrequisitos:** Credenciales autorizadas de SIA Observa; contrato piloto visible en SIA Observa.
- **Configuración temporal en `.env.preprod`:**
  - `BLOCK_EXTERNAL_INTEGRATIONS=false`
  - `ENABLE_SIA_INTEGRATION=true`
  - `ENABLE_SIA_UPLOAD=false`
  - `SIA_DRY_RUN=true` *(OBLIGATORIO — nunca cambiar a `false` en RC2)*
  - `SIA_USER`, `SIA_PASSWORD`, `SIA_URL`
  - Recrear contenedores.
- **Pasos:**
  1. Verificar en el Dashboard: `SIA Observa: ON`, `Carga real SIA: OFF`, `Modo DRY_RUN: ACTIVO`.
  2. Verificar que cualquier intento desde `sia-worker` queda retenido en `SIA_DRY_RUN_SOLO_LECTURA` (`integracion_deshabilitada`, `Carga SIA 55 %`) sin ejecutar escritura remota.
  3. Para calibrar selectores de navegación en modo solo lectura (sin carga): ejecutar una prueba controlada con `dryRun: true` registrando capturas en `screenshots/` y validando si los selectores de login/búsqueda de `src/playwright/sia-upload.js` coinciden con la interfaz actual del portal.
- **Resultado esperado:**
  - Ninguna escritura, anexo ni modificación en SIA Observa.
  - Identificación exacta de selectores reales que requieran ajuste antes de una futura autorización de carga real.
- **Evidencia mínima:** Capturas de navegación en modo `DRY_RUN`, estado `Carga SIA (55 %)` sin `carga_completada` y lista de selectores observados.

---

## Cierre Obligatorio Tras Cada Sesión de Pruebas

Restablecer `BLOCK_EXTERNAL_INTEGRATIONS=true` en `.env.preprod` y recrear `preprod-app` y `preprod-workers` para devolver el entorno a bloqueo maestro.
