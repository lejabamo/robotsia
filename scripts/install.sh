#!/usr/bin/env bash
set -euo pipefail

PROJECT_NAME="${1:-robotsia-preprod}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$SCRIPT_DIR"

if [ ! -f ".env.preprod" ]; then
  cp .env.preprod.example .env.preprod
  echo "[INFO] Se creo .env.preprod a partir de .env.preprod.example."
  echo "[ACCION REQUERIDA] Edite .env.preprod y configure APP_SECRET, JWT_SECRET, REDIS_PASSWORD, PREPROD_ADMIN_EMAIL y PREPROD_ADMIN_PASSWORD (>=12 caracteres, sin credenciales demo)."
  exit 1
fi

if grep -q "REEMPLAZAR_CON_" .env.preprod; then
  echo "[ERROR] .env.preprod aun contiene marcadores REEMPLAZAR_CON_*. Complete los secretos y la clave del administrador antes de instalar."
  exit 1
fi

echo "[INFO] Construyendo e iniciando RobotSIA 2.1 RC2 (proyecto: ${PROJECT_NAME})..."
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" up -d --build

APP_PORT="$(grep -E '^APP_PORT=' .env.preprod | cut -d= -f2- | tr -d '\r' || true)"
APP_PORT="${APP_PORT:-3104}"
echo "[INFO] Esperando salud de http://127.0.0.1:${APP_PORT}/api/health ..."
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
    echo "[OK] RobotSIA 2.1 RC2 operativo en http://localhost:${APP_PORT}"
    exit 0
  fi
  sleep 2
done
echo "[WARN] El servicio aun esta iniciando. Ejecute ./scripts/diagnostico.sh ${PROJECT_NAME}"
exit 0
