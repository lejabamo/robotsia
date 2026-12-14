# Primeros Pasos para el Equipo de Ingeniería

Esta guía permite levantar RobotSIA en un entorno limpio con integraciones externas bloqueadas por defecto (`BLOCK_EXTERNAL_INTEGRATIONS=true`) en pocos minutos.

## 1. Clonar la rama oficial `deploy`

```bash
git clone --branch deploy --single-branch https://github.com/lejabamo/robotsia.git robotsia
cd robotsia
```

## 2. Requisitos previos

- **Docker Engine 24+** y **Docker Compose v2** (`docker compose version`).
- **4 vCPU**, **8 GB RAM** mínimo (16 GB recomendados para OCR + Playwright concurrentes) y **50 GB** de almacenamiento libre.
- **Sistema operativo recomendado para servidor institucional:** Ubuntu Server 22.04 LTS / 24.04 LTS (también compatible con Windows 10/11 + Docker Desktop).

## 3. Preparar configuración sin secretos en Git

```bash
cp .env.preprod.example .env.preprod
chmod 600 .env.preprod
```

Defina un valor aleatorio de al menos 32 caracteres para `JWT_SECRET` y las credenciales iniciales del administrador (`PREPROD_ADMIN_EMAIL`, `PREPROD_ADMIN_PASSWORD`, mínimo 12 caracteres) antes del primer arranque. Mantenga `BLOCK_EXTERNAL_INTEGRATIONS=true` hasta completar la verificación local.

## 4. Construir y arrancar

- **Linux:** siga [Instalación Linux](linux.md) (`./scripts/install.sh`).
- **Windows:** siga [Instalación Windows](windows.md) (`powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1`).

## 5. Verificar salud y acceder al Dashboard

```bash
docker compose -f docker-compose.preprod.yml --env-file .env.preprod ps
curl -fsS http://127.0.0.1:3104/api/health
```

Abra `http://127.0.0.1:3104` (o la URL HTTPS de su proxy Nginx institucional) e inicie sesión con el administrador aprovisionado.
