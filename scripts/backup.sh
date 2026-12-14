#!/usr/bin/env bash
set -euo pipefail
PROJECT_NAME="${1:-robotsia-preprod}"
OUT_DIR="${2:-./backups/backup_$(date +%Y%m%d_%H%M%S)}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

mkdir -p "$OUT_DIR/sqlite" "$OUT_DIR/downloads"
APP_CID="$(docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p "$PROJECT_NAME" ps -q preprod-app)"
if [ -z "$APP_CID" ]; then
  echo "[ERROR] Contenedor preprod-app no encontrado para proyecto ${PROJECT_NAME}"
  exit 1
fi

docker exec "$APP_CID" node -e "const D=require('better-sqlite3'), fs=require('fs'); const out='/tmp/backup_preprod.db'; if(fs.existsSync(out)) fs.unlinkSync(out); const db=new D(process.env.DB_PATH); db.pragma('wal_checkpoint(TRUNCATE)'); db.prepare('VACUUM INTO ?').run(out); db.close();"
docker cp "${APP_CID}:/tmp/backup_preprod.db" "${OUT_DIR}/sqlite/auditoria_preprod.db"
docker exec "$APP_CID" rm -f /tmp/backup_preprod.db
docker cp "${APP_CID}:/app/downloads/." "${OUT_DIR}/downloads/"

sha256sum "${OUT_DIR}/sqlite/auditoria_preprod.db" > "${OUT_DIR}/SHA256SUMS.txt"
echo "[OK] Respaldo consistente creado en ${OUT_DIR}"
