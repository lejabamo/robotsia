param(
  [string]$ProjectName = "robotsia-preprod",
  [string]$Mode = "status",
  [string]$TargetEmail = ""
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$portLine = if (Test-Path ".env.preprod") { Get-Content ".env.preprod" | Where-Object { $_ -match "^APP_PORT=" } | Select-Object -First 1 } else { $null }
$appPort = if ($portLine) { ($portLine -split "=", 2)[1].Trim() } else { "3104" }

Write-Host "=== Contenedores ($ProjectName) ==="
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName ps

Write-Host "=== Endpoint /api/health (puerto $appPort) ==="
try {
  (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$appPort/api/health" -TimeoutSec 5).Content
} catch {
  Write-Warning "No responde /api/health: $($_.Exception.Message)"
}

Write-Host "=== Diagnostico interno ($Mode) ==="
if ($TargetEmail) {
  docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName exec -T preprod-app node /app/scripts/check-integrations.js $Mode $TargetEmail
} else {
  docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName exec -T preprod-app node /app/scripts/check-integrations.js $Mode
}
