#!/usr/bin/env bash
set -euo pipefail
PROJECT_NAME="${1:-robotsia-preprod}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" up -d
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" ps
