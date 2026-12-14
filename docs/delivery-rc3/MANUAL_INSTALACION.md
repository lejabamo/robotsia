# Manual de Instalación, Operación, Actualización y Respaldo — RobotSIA 2.1 RC3

**Distribución:** `RobotSIA-2.1-RC3-FEATURE-COMPLETE`  
**Entidad:** Secretaría de Educación y Cultura — Gobernación del Cauca  
**Compatibilidad:** Linux (Ubuntu/Debian/RHEL con Docker Engine + Compose v2) y Windows 10/11/Server con Docker Desktop.

---

## 1. Requisitos Previos
- Docker Engine 24+ y Docker Compose v2 (`docker compose version`).
- Mínimo 4 GB RAM asignados a Docker (2 GB reservados para workers Playwright + Tesseract OCR) y 10 GB de disco libre.
- Red restringida institucional y proxy inverso HTTPS (Nginx, Caddy o Apache) para acceso desde estaciones de funcionarios.

## 2. Instalación Limpia (Linux y Windows)

1. Descomprimir `RobotSIA-2.1-RC3-FEATURE-COMPLETE.zip` en el directorio del servidor (ej. `/opt/robotsia` o `C:\RobotSIA`).
2. Copiar `.env.preprod.example` a `.env.preprod`:
   - **Linux:** `cp .env.preprod.example .env.preprod && chmod 600 .env.preprod`
   - **Windows (PowerShell):** `Copy-Item .env.preprod.example .env.preprod`
3. Editar `.env.preprod` y reemplazar obligatoriamente:
   - `APP_SECRET`, `JWT_SECRET`, `REDIS_PASSWORD` (aleatorios ≥ 32 caracteres).
   - `PREPROD_ADMIN_NAME`, `PREPROD_ADMIN_EMAIL`, `PREPROD_ADMIN_PASSWORD` (≥ 12 caracteres; prohibido `admin@sia.local` o `admin123`).
   - Mantener inicialmente `BLOCK_EXTERNAL_INTEGRATIONS=true`, `ENABLE_*=false`, `SIA_DRY_RUN=true`.
4. Ejecutar instalación y arranque:
   - **Linux:** `./scripts/install.sh`
   - **Windows:** `.\scripts\install.ps1`
5. Verificar salud y políticas Fail-Closed:
   - **Linux:** `./scripts/diagnostico.sh`
   - **Windows:** `.\scripts\diagnostico.ps1`
6. Acceder al Dashboard en `http://127.0.0.1:<APP_PORT>` (defecto `3104`) con la cuenta `PREPROD_ADMIN_EMAIL`.
7. Desde **Usuarios y Roles**, crear las cuentas individuales con roles `ingeniero` y `operador` (nunca compartir cuentas).

## 3. Arranque y Parada Controlada
- **Iniciar:** `./scripts/start.sh` (Linux) / `.\scripts\start.ps1` (Windows)
- **Detener (sin perder datos):** `./scripts/stop.sh` (Linux) / `.\scripts\stop.ps1` (Windows)
- **Ver logs:** `docker compose -f docker-compose.preprod.yml -p robotsia-preprod logs -f --tail=100`

## 4. Publicación Detrás de HTTPS (Proxy Inverso Institucional)
RobotSIA publica únicamente en loopback (`APP_BIND_HOST=127.0.0.1`). En producción/preproducción compartida:
1. Configurar en `.env.preprod`: `TRUST_PROXY=true` y `CORS_ORIGIN=https://robotsia.cauca.gov.co`.
2. Configurar Nginx/Caddy con TLS 1.2+, cabeceras `X-Forwarded-For` / `X-Forwarded-Proto`, soporte WebSocket (`/socket.io/`), `client_max_body_size 150M` y restricción por subred institucional/VPN.

## 5. Respaldo y Restauración
- **Respaldo consistente (SQLite + almacenamiento + PDFs + Redis):**
  - **Linux:** `./scripts/backup.sh`
  - **Windows:** `.\scripts\backup.ps1`
- **Procedimiento de restauración:**
  1. Detener el stack con `stop.sh` / `stop.ps1` verificando cero jobs activos.
  2. Restaurar el archivo SQLite en el volumen `preprod_app_storage` (`/storage/auditoria_preprod.db`) y la carpeta de documentos en `preprod_worker_downloads` (`/app/downloads`).
  3. Reiniciar con `start.sh` / `start.ps1` y validar con `diagnostico.sh` / `diagnostico.ps1` y comprobación visual en el Dashboard.

## 6. Procedimiento de Actualización de Versión
1. Ejecutar respaldo completo (`backup.sh` / `backup.ps1`).
2. Conservar intacto `.env.preprod` y los volúmenes Docker existentes (`preprod_app_storage`, `preprod_worker_downloads`, `preprod_redis_data`).
3. Reemplazar el código fuente con la nueva distribución.
4. Ejecutar `docker compose -f docker-compose.preprod.yml -p robotsia-preprod up -d --build`.
5. Las migraciones SQLite son aditivas y no destructivas; se aplican automáticamente al arrancar.
6. Verificar `/api/health`, `/api/diagnostico` y las solicitudes existentes.
