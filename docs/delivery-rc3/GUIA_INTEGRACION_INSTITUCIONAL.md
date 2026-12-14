# Guía de Integración y Aceptación Institucional — RobotSIA 2.1 RC3

> **Principio de activación gradual:** Ninguna integración externa se activa al instalar el producto. Habilite **una sola integración a la vez** en `.env.preprod`, reinicie con `start.sh`/`start.ps1` y ejecute el caso correspondiente antes de avanzar al siguiente.

---

## Casos de Prueba Institucionales (Responsabilidad del Equipo de Ingeniería)

| Caso | Objetivo | Interruptores Requeridos | Evidencia Mínima |
|---|---|---|---|
| **DEPLOY-01** | Instalación limpia, creación de roles (`admin`, `ingeniero`, `operador`), separación 403 y persistencia tras reinicio. | `BLOCK_EXTERNAL_INTEGRATIONS=true` (todo OFF). | Salida `diagnostico`, capturas login por rol y solicitud conservada tras `stop`/`start`. |
| **DOC-01** | Carga manual de PDFs de un contrato real autorizado, clasificación por contenido, conflictos y consolidación V2. | `BLOCK_EXTERNAL_INTEGRATIONS=true`. | Captura de pestañas *Conflictos*, *Inventario* y *Datos Consolidados V2*. |
| **OCR-01** | Carga de un PDF escaneado (solo imagen) y verificación de OCR local Tesseract español + trazabilidad/bloqueo si calidad es ambigua. | `DISABLE_LOCAL_OCR=false` (local, sin internet). | Badge `OCR Local (calidad · %)` en Inventario y verificación en segunda pasada desde caché. |
| **CERT-01** | Generación de Word (`.docx`) Persona Natural y Persona Jurídica + Excel (`.xlsx`), aprobación inmutable y regeneración `v2`. | Sin integraciones externas. | Archivos `.docx` y `.xlsx` descargados y revisados con plantilla oficial. |
| **SECOP-01** | Autenticación y descarga solo lectura de un contrato real autorizado desde SECOP II. | `BLOCK_EXTERNAL_INTEGRATIONS=false`, `ENABLE_SECOP_INTEGRATION=true`, `SECOP_USER/PASSWORD/ENTITY_NAME`. | PDFs descargados en carpeta aislada, análisis V2 ejecutado y log sin credenciales. |
| **MAIL-01** | Verificación de conectividad IMAP/SMTP contra `infraestructura.sise@cauca.gov.co` (`password` o `oauth2_xoauth2`). | `BLOCK_EXTERNAL_INTEGRATIONS=false`, `ENABLE_EMAIL_IMAP=true` (`IMAP_READ_ONLY=true`). | Salida JSON de `check-integrations.js --test-imap` y `--test-smtp`. |
| **MAIL-02** | Recepción controlada de un correo de prueba sin alterar el buzón (`\Seen` intacto) y sin duplicar al re-ejecutar. | `ENABLE_EMAIL_IMAP=true`, `IMAP_READ_ONLY=true`. | Solicitud creada en `pendiente_aprobacion` y registro en `correos_procesados`. |
| **MAIL-03** | Borrador de respuesta aprobado con adjunto `.docx` enviado únicamente a dirección en `ALLOWED_EMAIL_RECIPIENTS`. | `ENABLE_EMAIL_SMTP=true`, `ALLOWED_EMAIL_RECIPIENTS=<correo_ingeniero>`. | Correo recibido con adjunto + verificación de rechazo `403` para destinatario fuera de lista blanca. |
| **SIA-01** | Navegación y verificación previa en SIA Observa en modo `SIA_DRY_RUN=true` (cero escrituras remotas). | `ENABLE_SIA_INTEGRATION=true`, `ENABLE_SIA_UPLOAD=false`, `SIA_DRY_RUN=true`. | Capturas `sia_login_*.png`, `sia_contrato_*.png`, `sia_dry_run_*.png` y archivo `sia_evidencia_*.json`. |
| **SIA-02** *(solo con autorización institucional expresa)* | Carga real controlada sobre un contrato piloto autorizado + verificación posterior en SIA Observa. | `ENABLE_SIA_INTEGRATION=true`, `ENABLE_SIA_UPLOAD=true`, `SIA_DRY_RUN=false`. | Evidencia posterior (`sia_final_*.png`) y verificación humana en el portal SIA Observa. |

---

## Comandos de Verificación en Contenedor
```bash
# Verificar estado efectivo de integraciones
docker compose -f docker-compose.preprod.yml -p robotsia-preprod exec preprod-app node scripts/check-integrations.js

# Probar conectividad IMAP (solo lectura)
docker compose -f docker-compose.preprod.yml -p robotsia-preprod exec preprod-app node scripts/check-integrations.js --test-imap

# Probar conectividad SMTP (verify sin enviar correo)
docker compose -f docker-compose.preprod.yml -p robotsia-preprod exec preprod-app node scripts/check-integrations.js --test-smtp
```
