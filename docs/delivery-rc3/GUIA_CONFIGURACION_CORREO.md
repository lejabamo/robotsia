# Guía de Configuración de Correo Institucional — RobotSIA 2.1 RC3

**Buzón institucional piloto:** `infraestructura.sise@cauca.gov.co`  
RobotSIA es **agnóstico de proveedor**: no asume Gmail ni autenticación básica. Soporta TLS estándar y **dos mecanismos de autenticación** tanto en IMAP como en SMTP: `password` y `oauth2_xoauth2` (RFC 7628 SASL XOAUTH2).

---

## Opción A — Autenticación Estándar / App Password (`password`)
Válida para servidores IMAP/SMTP institucionales (Zimbra, Exchange local con AUTH habilitado, o Google Workspace con contraseña de aplicación autorizada).
```env
IMAP_HOST=imap.proveedor.gov.co
IMAP_PORT=993
IMAP_TLS=true
IMAP_AUTH_MODE=password
IMAP_USER=infraestructura.sise@cauca.gov.co
IMAP_PASS=<CLAVE_O_APP_PASSWORD>
IMAP_MAILBOX=INBOX
IMAP_READ_ONLY=true

SMTP_HOST=smtp.proveedor.gov.co
SMTP_PORT=587
SMTP_SECURE=false
SMTP_TLS=true
SMTP_AUTH_MODE=password
SMTP_USER=infraestructura.sise@cauca.gov.co
SMTP_PASS=<CLAVE_O_APP_PASSWORD>
SMTP_FROM=infraestructura.sise@cauca.gov.co
```

## Opción B — OAuth2 / XOAUTH2 (`oauth2_xoauth2`)
Recomendada para **Microsoft 365 (Entra ID)** y **Google Workspace** donde la autenticación básica está deshabilitada por política institucional.

### Microsoft 365 (Entra ID / Exchange Online)
1. Registrar aplicación en Entra ID con permisos delegados `IMAP.AccessAsUser.All`, `SMTP.Send` y `offline_access`.
2. Obtener un `refresh_token` autorizado para `infraestructura.sise@cauca.gov.co`.
3. Configurar en `.env.preprod`:
```env
IMAP_HOST=outlook.office365.com
IMAP_PORT=993
IMAP_TLS=true
IMAP_AUTH_MODE=oauth2_xoauth2
IMAP_USER=infraestructura.sise@cauca.gov.co
IMAP_READ_ONLY=true

SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_TLS=true
SMTP_AUTH_MODE=oauth2_xoauth2
SMTP_USER=infraestructura.sise@cauca.gov.co
SMTP_FROM=infraestructura.sise@cauca.gov.co

EMAIL_OAUTH2_TOKEN_URL=https://login.microsoftonline.com/<TENANT_ID>/oauth2/v2.0/token
EMAIL_OAUTH2_CLIENT_ID=<APP_CLIENT_ID>
EMAIL_OAUTH2_CLIENT_SECRET=<APP_CLIENT_SECRET>
EMAIL_OAUTH2_REFRESH_TOKEN=<REFRESH_TOKEN>
EMAIL_OAUTH2_SCOPE=https://outlook.office365.com/IMAP.AccessAsUser.All https://outlook.office365.com/SMTP.Send offline_access
```

### Google Workspace
```env
IMAP_HOST=imap.gmail.com
IMAP_PORT=993
IMAP_AUTH_MODE=oauth2_xoauth2
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_AUTH_MODE=oauth2_xoauth2
EMAIL_OAUTH2_TOKEN_URL=https://oauth2.googleapis.com/token
EMAIL_OAUTH2_CLIENT_ID=<GOOGLE_CLIENT_ID>
EMAIL_OAUTH2_CLIENT_SECRET=<GOOGLE_CLIENT_SECRET>
EMAIL_OAUTH2_REFRESH_TOKEN=<REFRESH_TOKEN>
EMAIL_OAUTH2_SCOPE=https://mail.google.com/
```

---

## Controles Obligatorios de Seguridad en Correo
- `IMAP_READ_ONLY=true` por defecto: jamás elimina, mueve ni marca mensajes como leídos (`\Seen`).
- Deduplicación local en SQLite (`correos_procesados`).
- Extracción determinista **White-Box** (`extraerDatosCorreoDeterminista`) sin dependencia de LLM externo; correos ambiguos quedan auditados sin crear trámites erróneos.
- `ALLOWED_EMAIL_RECIPIENTS`: lista blanca obligatoria en preproducción. Todo envío requiere borrador aprobado humanamente desde la pestaña **Respuestas** del Dashboard.
