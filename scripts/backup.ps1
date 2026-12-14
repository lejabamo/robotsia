param(
  [string]$ProjectName = "robotsia-preprod",
  [string]$OutDir = ""
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not $OutDir) {
  $ts = Get-Date -Format "yyyyMMdd_HHmmss"
  $OutDir = Join-Path "." "backups\backup_$ts"
}
New-Item -ItemType Directory -Force -Path "$OutDir\sqlite", "$OutDir\downloads" | Out-Null

$appCid = (docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName ps -q preprod-app).Trim()
if (-not $appCid) { throw "Contenedor preprod-app no encontrado para proyecto $ProjectName" }

docker exec $appCid node -e "const D=require('better-sqlite3'), fs=require('fs'); const out='/tmp/backup_preprod.db'; if(fs.existsSync(out)) fs.unlinkSync(out); const db=new D(process.env.DB_PATH); db.pragma('wal_checkpoint(TRUNCATE)'); db.prepare('VACUUM INTO ?').run(out); db.close();"
docker cp "${appCid}:/tmp/backup_preprod.db" "$OutDir\sqlite\auditoria_preprod.db"
docker exec $appCid rm -f /tmp/backup_preprod.db
docker cp "${appCid}:/app/downloads/." "$OutDir\downloads\"

$hash = (Get-FileHash "$OutDir\sqlite\auditoria_preprod.db" -Algorithm SHA256).Hash.ToLower()
"$hash  sqlite/auditoria_preprod.db" | Set-Content "$OutDir\SHA256SUMS.txt"
Write-Host "[OK] Respaldo consistente creado en $OutDir (SHA-256: $hash)"
