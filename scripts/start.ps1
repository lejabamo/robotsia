param([string]$ProjectName = "robotsia-preprod")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName up -d
docker compose --env-file .env.preprod -f docker-compose.preprod.yml -p $ProjectName ps
