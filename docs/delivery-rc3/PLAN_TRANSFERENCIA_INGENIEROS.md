# Plan de Transferencia Tecnológica — Equipo de Ingeniería (2 Ingenieros)

**Objetivo:** Permitir que los dos ingenieros asignados por la Secretaría de Educación del Cauca reciban RobotSIA 2.1 RC3, calibren las integraciones reales con credenciales autorizadas, desplieguen en infraestructura institucional segura y entreguen el sistema al Operador SIA.

---

## Asignación de Responsabilidades

### Ingeniero 1 — Integraciones Institucionales (SECOP II, SIA Observa y Correo)
1. **Correo institucional (`infraestructura.sise@cauca.gov.co`):**
   - Confirmar proveedor real del dominio `cauca.gov.co` y mecanismo autorizado (`password` o `oauth2_xoauth2`).
   - Configurar `.env.preprod` siguiendo `GUIA_CONFIGURACION_CORREO.md` y ejecutar `MAIL-01`, `MAIL-02` y `MAIL-03`.
2. **SECOP II:**
   - Configurar `SECOP_USER`, `SECOP_PASSWORD`, `SECOP_ENTITY_NAME` (y `SECOP_PROFILE_LABEL` si aplica).
   - Ejecutar `SECOP-01` con un contrato real autorizado; ajustar selectores en `src/playwright/secop-download.js` si el portal cambió.
3. **SIA Observa:**
   - Ejecutar `SIA-01` estrictamente con `SIA_DRY_RUN=true` y `ENABLE_SIA_UPLOAD=false`.
   - Calibrar selectores mediante `SIA_SELECTORS_OVERRIDE` o `src/playwright/sia-upload.js` siguiendo `GUIA_CALIBRACION_PLAYWRIGHT.md`.
   - Solicitar autorización institucional expresa antes de habilitar `SIA-02` (`ENABLE_SIA_UPLOAD=true` y `SIA_DRY_RUN=false`).
4. **Plantillas Word/Excel:**
   - Validar que `templates/plantilla_persona_natural.docx` y `templates/plantilla_persona_juridica.docx` correspondan a la versión jurídica vigente y completar `FUNCIONARIO_NOMBRE` y `SUPERVISOR_NOMBRE`.

### Ingeniero 2 — Infraestructura, Seguridad, Despliegue y Mantenimiento
1. **Despliegue limpio y endurecimiento:**
   - Instalar en servidor institucional Linux/Windows siguiendo `MANUAL_INSTALACION.md` (`DEPLOY-01`).
   - Configurar proxy inverso HTTPS (`TRUST_PROXY=true`, `CORS_ORIGIN`, restricción por VPN/red interna).
   - Proteger `.env.preprod` (`chmod 600`), rotar secretos (`APP_SECRET`, `JWT_SECRET`, `REDIS_PASSWORD`) y aprovisionar usuarios individuales (`admin`, `ingeniero`, `operador`).
2. **Operación, OCR y monitoreo:**
   - Verificar recursos asignados a `preprod-workers` (2 GB RAM) y validar `OCR-01` con documentos escaneados reales.
   - Programar respaldos automáticos diarios con `scripts/backup.sh` / `backup.ps1` y probar al menos un simulacro de restauración.
   - Monitorear **Colas de Trabajo**, **Diagnóstico Técnico** y **Auditoría**.

### Actividades Conjuntas (Ingeniero 1 + Ingeniero 2 → Entrega al Operador SIA)
1. Ejecutar los casos `DEPLOY-01`, `DOC-01`, `OCR-01`, `CERT-01`, `SECOP-01`, `MAIL-01/02/03` y `SIA-01`.
2. Documentar cualquier incidencia usando `PLANTILLA_REPORTE_INCIDENCIAS.md` y ejecutar `npm test` tras cualquier ajuste.
3. Capacitar al Operador SIA utilizando `MANUAL_OPERADOR.md` en una sesión guiada con un expediente piloto antes del paso a operación regular.
