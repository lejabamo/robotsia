# Integraciones Institucionales

Documento detallado: [RS-DOC-05 — Guía de Integraciones Institucionales](../descargas/word/RS-DOC-05_Integraciones_Institucionales.docx).

Todas las pruebas con credenciales reales institucionales son responsabilidad de los dos ingenieros autorizados por la Secretaría de Educación y Cultura.

## 1. Correo institucional (`infraestructura.sise@cauca.gov.co`)

- **Proveedor agnóstico:** configurable mediante servidor/puerto IMAP y SMTP sobre TLS.
- **Autenticación soportada:** contraseña estándar (cuando esté autorizada por el proveedor) y **OAuth2 / XOAUTH2** (Microsoft 365 / Entra ID o Google Workspace).
- **Modo inicial obligatorio:** lectura controlada sin eliminar ni mover mensajes (`EMAIL_IMAP_READ_ONLY=true`), sin respuestas automáticas y envíos de prueba restringidos a `ALLOWED_EMAIL_RECIPIENTS`.
- **Comandos reales de verificación CLI** *(nota SAF-04 NB-3: sin prefijo `--`)*:

```bash
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js test-imap
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js test-smtp
```

## 2. SECOP II (Solo lectura)

- Operación exclusivamente de consulta y descarga de documentos contractuales.
- Parametrizado mediante `SECOP_ENTITY_NAME`, `SECOP_USER`, `SECOP_PASS` y timeouts configurables (cero referencias personales).
- Nunca intenta evadir controles de autenticación, MFA o CAPTCHA; ante cualquier reto o cambio de selector registra el evento y solicita intervención técnica.

## 3. SIA Observa (Solo lectura → DRY_RUN → Carga real)

- **Fase 1 (Calibración):** `ENABLE_SIA_INTEGRATION=true`, `SIA_DRY_RUN=true`, `ENABLE_SIA_UPLOAD=false`. Permite validar autenticación, navegación, búsqueda de contrato/cuenta y selectores Playwright sin escritura remota.
- **Fase 2 (Carga real controlada):** requiere **haber cerrado `B-1` y `B-2`**, aprobación de Dirección Técnica, `SIA_DRY_RUN=false`, `ENABLE_SIA_UPLOAD=true`, expediente `COMPLETO` y autorización nominal vigente del operador.
- Ante pérdida de conexión durante una operación remota, el sistema evita reintentos ciegos de escritura y exige verificación previa del destino.
