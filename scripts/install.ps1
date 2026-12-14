param(
  [string]$ProjectName = "robotsia-preprod"
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Test-Path ".env.preprod")) {
  Copy-Item ".env.preprod.example" ".env.preprod"
  Write-Host "[INFO] Se creo .env.preprod desde .env.preprod.example."
  Write-Host "[ACCION REQUERIDA] Edite .env.preprod y complete APP_SECRET, JWT_SECRET, REDIS_PASSWORD, PREPROD_ADMIN_EMAIL y PREPROD_ADMIN_PASSWORD (>=12 caracteres, sin credenciales demo)."
  exit 1
}

$envText = Get-Content ".env.preprod" -Raw
if ($envText -match "REEMPLAZAR_CON_") {
  Write-Error ".env.preprod aun contiene marcadores REEMPLAZAR_CON_*. Complete los secretos y la clave del administrador antes de continuar."
  exit 1
}

Write-Host "[INFO] Construyendo e iniciando RobotSIA 2.1 RC2 (proyecto: $ProjectName)..."
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName up -d --build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$portLine = (Get-Content ".env.preprod" | Where-Object { $_ -match "^APP_PORT=" } | Select-Object -First 1)
$appPort = if ($portLine) { ($portLine -split "=", 2)[1].Trim() } else { "3104" }

Write-Host "[INFO] Esperando salud en http://127.0.0.1:$appPort/api/health ..."
for ($i = 0; $i -lt 20; $i++) {
  try {
    $resp = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$appPort/api/health" -TimeoutSec 3
    if ($resp.StatusCode -eq 200) {
      Write-Host "[OK] RobotSIA 2.1 RC2 operativo en http://localhost:$appPort"
      Write-Host $resp.Content
      exit 0
    }
  } catch {}
  Start-Sleep -Seconds 2
}
Write-Host "[WARN] El contenedor sigue iniciando. Ejecute .\scripts\diagnostico.ps1 -ProjectName $ProjectName"
