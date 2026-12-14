# Instalación en Windows (Docker Desktop)

Adecuado para estaciones técnicas de ingeniería, pruebas de integración controlada y validación local.

## 1. Requisitos previos

- Windows 10/11 Pro o Windows Server con **Docker Desktop** (motor WSL2 habilitado).
- Git para Windows y PowerShell 5.1 o PowerShell 7+.

## 2. Clonar la rama `deploy`

```powershell
git clone --branch deploy --single-branch https://github.com/lejabamo/robotsia.git C:\robotsia
Set-Location C:\robotsia
```

## 3. Configurar `.env.preprod`

```powershell
Copy-Item .env.preprod.example .env.preprod
```

Edite `.env.preprod` definiendo `JWT_SECRET` (mínimo 32 caracteres aleatorios) y las credenciales del administrador inicial. No versione jamás `.env.preprod`.

## 4. Ejecutar instalación y arranque

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

O directamente con Docker Compose:

```powershell
docker compose -f docker-compose.preprod.yml --env-file .env.preprod up -d --build
```

## 5. Verificar estado y diagnóstico

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\diagnose.ps1
docker compose -f docker-compose.preprod.yml --env-file .env.preprod ps
```

Acceda al Dashboard en `http://127.0.0.1:3104`.

!!! note "Observación SAF-04 NB-3 (PowerShell 5.1)"
    En Windows PowerShell 5.1 algunos caracteres acentuados en salida de consola pueden mostrarse sin UTF-8 hasta ejecutar `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`. Los scripts de instalación muestran aún la etiqueta RC2 en pantalla hasta que el Ingeniero 2 aplique el ajuste `NB-3`.
