# Diagnóstico y Soporte Técnico

Documento completo (23 escenarios de fallo, árbol de decisión y matriz de escalamiento L1–L3):  
[RS-DOC-10 — Manual de Diagnóstico y Soporte](../descargas/word/RS-DOC-10_Diagnostico_Soporte.docx).

## Comandos rápidos de diagnóstico

```bash
# 1. Salud de contenedores
docker compose -f docker-compose.preprod.yml --env-file .env.preprod ps

# 2. Salud del backend HTTP
curl -fsS http://127.0.0.1:3104/api/health

# 3. Verificación de integraciones y configuración no sensible
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js

# 4. Script de diagnóstico integral
./scripts/diagnose.sh   # o .\scripts\diagnose.ps1 en Windows
```

## Vista de diagnóstico en Dashboard (observación `NB-2`)

![Diagnóstico técnico evidenciando NB-2](../assets/06_Ingeniero_Diagnostico_Tecnico_NB2.png)

*Nota: en RC3 el panel visual de diagnóstico muestra falsos negativos en `OCR LOCAL` y correo debido al hallazgo no bloqueante `NB-2` (`public/app.js` lee `d.ocr.*` en lugar de `d.configuracionNoSensible.*`). Verifique siempre con `/api/sistema/diagnostico` o `check-integrations.js` hasta aplicar la corrección `NB-2`.*
