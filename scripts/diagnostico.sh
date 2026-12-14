#!/usr/bin/env bash
set -euo pipefail
PROJECT_NAME="${1:-robotsia-preprod}"
MODE="${2:-status}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

APP_PORT="$(grep -E '^APP_PORT=' .env.preprod 2>/dev/null | cut -d= -f2- | tr -d '\r' || true)"
APP_PORT="${APP_PORT:-3104}"

echo "=== Contenedores (${PROJECT_NAME}) ==="
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" ps

echo "=== Endpoint /api/health (puerto ${APP_PORT}) ==="
curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" || echo "[WARN] No responde /api/health"
echo ""

echo "=== Diagnostico interno (${MODE}) ==="
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" exec -T preprod-app node /app/scripts/check-integrations.js "$MODE" "${3:-}"
