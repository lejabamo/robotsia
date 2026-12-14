# Instalación en Linux (Ubuntu Server LTS — Recomendado)

Para servidores institucionales se recomienda **Ubuntu Server 22.04 LTS o 24.04 LTS** con Docker Engine, Docker Compose v2 y proxy reverso Nginx con certificado TLS institucional.

Referencia detallada: [RS-DOC-04 — Manual de Instalación y Despliegue](../descargas/word/RS-DOC-04_Manual_Instalacion_Despliegue.docx).

## 1. Clonar el repositorio

```bash
git clone --branch deploy --single-branch https://github.com/lejabamo/robotsia.git /opt/robotsia
cd /opt/robotsia
```

## 2. Configurar entorno de preproducción

```bash
cp .env.preprod.example .env.preprod
chmod 600 .env.preprod
# Generar secreto JWT aleatorio (64 hex chars)
openssl rand -hex 32
```

Edite `.env.preprod` y asigne `JWT_SECRET`, `APP_PORT` (por defecto `3104`), `APP_BIND_HOST=127.0.0.1` y credenciales del administrador inicial.

## 3. Instalación y arranque con Docker Compose

```bash
chmod +x scripts/*.sh
./scripts/install.sh
```

O manualmente mediante Docker Compose:

```bash
docker compose -f docker-compose.preprod.yml --env-file .env.preprod build
docker compose -f docker-compose.preprod.yml --env-file .env.preprod up -d
```

## 4. Verificación y diagnóstico

```bash
./scripts/diagnose.sh
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js
```

## 5. Parada segura y actualización controlada

```bash
# Parar conservando volúmenes SQLite y documentos
./scripts/stop.sh

# Reanudar
./scripts/start.sh
```

!!! tip "Publicación HTTPS institucional"
    Publique RobotSIA únicamente a través de Nginx con TLS 1.2/1.3 apuntando a `http://127.0.0.1:3104` y habilite soporte WebSocket (`Upgrade` / `Connection`) para Socket.IO. Consulte la sección de Nginx en `RS-DOC-04`.
