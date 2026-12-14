# Manual de Instalación y Operación — RobotSIA 2.1 RC2 (PREPROD)

> **Distribución:** `RobotSIA-2.1-RC2-PREPROD`  
> **Naturaleza de esta versión:** Candidata para **pruebas controladas de despliegue e integración** por el equipo de ingenieros de la Secretaría de Educación del Cauca. **No es una versión certificada para producción.**

---

## 1. Requisitos Previos

- **Sistema operativo:** Linux (Ubuntu/Debian/RHEL) o Windows 10/11 con **Docker Engine / Docker Desktop** y plugin **Docker Compose v2** (`docker compose version`).
- **Recursos mínimos recomendados:** 4 GB RAM disponibles para Docker, 8 GB libres en disco (imagen Chromium/Playwright + Ghostscript).
- **Puertos:** Puerto HTTP local libre (por defecto `127.0.0.1:3104`, configurable en `.env.preprod` mediante `APP_PORT`).
- **Conectividad:** Acceso a red solo durante la construcción inicial de imágenes Docker (`npm ci` y Chromium) y únicamente cuando el ingeniero habilite explícitamente una integración específica.

---

## 2. Instalación Limpia Paso a Paso (Sin Editar Código Fuente)

### Paso 1 — Descomprimir la distribución
Descomprima `RobotSIA-2.1-RC2-PREPROD.zip` en una carpeta de trabajo dedicada (sin espacios ni rutas compartidas de OneDrive).

### Paso 2 — Configurar el archivo de entorno (`.env.preprod`)
Copie `.env.preprod.example` a `.env.preprod`:

- **Linux / macOS:** `cp .env.preprod.example .env.preprod && chmod 600 .env.preprod`
- **Windows (PowerShell):** `Copy-Item .env.preprod.example .env.preprod`

Complete obligatoriamente en `.env.preprod` (reemplazando todos los marcadores `REEMPLAZAR_CON_*`):
1. `APP_SECRET` (cadena aleatoria >= 32 caracteres).
2. `JWT_SECRET` (cadena aleatoria >= 32 caracteres).
3. `REDIS_PASSWORD` (contraseña aleatoria fuerte).
4. `PREPROD_ADMIN_EMAIL` y `PREPROD_ADMIN_PASSWORD` (mínimo 12 caracteres; **prohibido** usar `admin@sia.local` ni `admin123`).
5. Opcional: `APP_PORT` si desea usar un puerto distinto a `3104`.

> **Importante:** En la instalación inicial mantenga **todas las integraciones deshabilitadas** (`BLOCK_EXTERNAL_INTEGRATIONS=true`, `ENABLE_*=false`, `SIA_DRY_RUN=true`).

### Paso 3 — Construir e iniciar con Docker Compose
- **Linux:** `./scripts/install.sh`
- **Windows (PowerShell):** `.\scripts\install.ps1`

*(Opcional: puede indicar un nombre de proyecto personalizado, p. ej. `./scripts/install.sh robotsia-sed-preprod`.)*

### Paso 4 — Verificar arranque y acceder al Dashboard
1. Ejecute el diagnóstico:
   - **Linux:** `./scripts/diagnostico.sh`
   - **Windows:** `.\scripts\diagnostico.ps1`
2. Abra en su navegador `http://localhost:3104` (o el `APP_PORT` configurado).
3. Inicie sesión con el administrador aprovisionado en `.env.preprod`.
4. Verifique en la barra superior **`ENTORNO PREPRODUCCIÓN`** que todas las integraciones figuren en estado seguro:
   - `Bloqueo maestro: ACTIVO` · `Gmail IMAP: OFF` · `Gmail SMTP: OFF` · `SECOP II: OFF` · `SIA Observa: OFF` · `Carga real SIA: OFF` · `Modo DRY_RUN: ACTIVO`.

---

## 3. Operación Rutinaria (Arranque, Parada, Respaldo y Restauración)

| Operación | Linux | Windows (PowerShell) |
|---|---|---|
| Iniciar servicios | `./scripts/start.sh` | `.\scripts\start.ps1` |
| Detener (preserva datos) | `./scripts/stop.sh` | `.\scripts\stop.ps1` |
| Aplicar cambios de `.env.preprod` | `docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p robotsia-preprod up -d --force-recreate preprod-app preprod-workers` | Igual comando en PowerShell |
| Diagnóstico general | `./scripts/diagnostico.sh` | `.\scripts\diagnostico.ps1` |
| Prueba conectividad IMAP (`MAIL-01`) | `./scripts/diagnostico.sh robotsia-preprod test-imap` | `.\scripts\diagnostico.ps1 -Mode test-imap` |
| Prueba conectividad SMTP (`MAIL-01`) | `./scripts/diagnostico.sh robotsia-preprod test-smtp` | `.\scripts\diagnostico.ps1 -Mode test-smtp` |
| Envío restringido de prueba (`MAIL-03`) | `./scripts/diagnostico.sh robotsia-preprod send-test correo@permitido` | `.\scripts\diagnostico.ps1 -Mode send-test -TargetEmail correo@permitido` |
| Respaldo consistente | `./scripts/backup.sh` | `.\scripts\backup.ps1` |

> **Advertencia:** No ejecute `docker compose down -v` en operación rutinaria; ese comando elimina los volúmenes nombrados y la base de datos SQLite.

### Procedimiento breve de restauración desde respaldo
1. Detenga el entorno: `./scripts/stop.sh` (o `.\scripts\stop.ps1`).
2. Verifique la huella SHA-256 de `sqlite/auditoria_preprod.db` contra `SHA256SUMS.txt`.
3. Copie la base SQLite y `downloads/` hacia un **proyecto Docker nuevo** (volúmenes limpios) antes de arrancar, siguiendo el patrón verificado en SAF-03-R2.

---

## 4. Limitaciones Conocidas y Mecanismos Soportados en RC2

1. **Autenticación de correo (`infraestructura.sise@cauca.gov.co`):**
   - Implementado en RC2: **autenticación estándar por usuario/contraseña o contraseña de aplicación (`IMAP_AUTH_MODE=password`, `SMTP_AUTH_MODE=password`)** sobre TLS (`993` / `587` o `465`), agnóstico del proveedor (Exchange/Microsoft 365, Google Workspace, Zimbra o servidor IMAP/SMTP propio).
   - **Limitación:** OAuth2 / XOAUTH2 moderno (p. ej. Microsoft 365 con Basic Auth deshabilitado) **no** está implementado en RC2; si el buzón institucional exige OAuth2, repórtelo en **MAIL-01** para habilitar el flujo OAuth2 en la siguiente iteración.
   - Por defecto `IMAP_READ_ONLY=true`: la lectura jamás elimina, mueve ni marca mensajes como leídos (`\Seen`); la deduplicación se realiza en SQLite (`correos_procesados`).
2. **SECOP II:** Operación exclusivamente de **lectura y descarga**. Si el portal exige CAPTCHA o MFA interactivo, o cambia selectores según el perfil de la cuenta, el módulo registra el diagnóstico y se detiene sin evadir controles.
3. **SIA Observa:** `SIA_DRY_RUN=true` y `ENABLE_SIA_UPLOAD=false` por defecto. La carga real permanece deshabilitada hasta calibrar selectores reales en `SIA-01` y recibir autorización formal.
4. **Capacidades fuera del alcance de RC2:** OCR real para PDFs escaneados sin capa de texto y generación automática de certificados Word/Excel (**AGENT-02**) no forman parte de esta entrega.
5. **Tipografía del Dashboard:** conserva enlaces a Google Fonts del diseño institucional con respaldo automático a fuentes del sistema si el servidor no tiene acceso a internet; el visor PDF es 100 % local (`PDF.js` embebido, sin CDN).
