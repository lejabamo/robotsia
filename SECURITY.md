# Política de Seguridad — RobotSIA

## 1. Principios de seguridad obligatorios

- **Fail-Closed por defecto:** `BLOCK_EXTERNAL_INTEGRATIONS=true`, `SIA_DRY_RUN=true`, `ENABLE_SIA_UPLOAD=false`, `LLM_ENABLED=false`.
- **Cero secretos en Git:** Nunca commitear `.env`, `.env.preprod`, contraseñas, tokens OAuth2, certificados privados (`.pem`, `.key`, `.p12`), sesiones Playwright, bases de datos SQLite ni documentos contractuales reales.
- **Confidencialidad institucional:** Los detalles técnicos de hallazgos pendientes de seguridad, configuraciones sensibles de infraestructura y matrices reservadas (`RS-DOC-07`, `Registro_Incidencias_SAF04.xlsx`) se mantienen fuera del repositorio público y del portal GitHub Pages hasta que el repositorio sea privatizado por el propietario.
- **White-Box First:** Los PDFs se procesan como entradas no confiables (`DocumentTextSanitizer`), el OCR (`Tesseract`) y el visor PDF (`PDF.js`) operan 100 % en local sin enviar información a terceros.

## 2. Compuertas bloqueantes antes de operación real

Conforme a la auditoría independiente **SAF-04**, ninguna operación de escritura remota en SIA Observa ni emisión definitiva de certificados/respuestas debe habilitarse en producción hasta cerrar y verificar:

1. **`B-1`:** Validación obligatoria en backend de carga SIA confirmada (`carga_verificada`) antes de aprobar/emitir certificados definitivos o enviar respuestas.
2. **`B-2`:** Inclusión completa de `/storage/certificados/` y `certificados_preprod.xlsx` en los respaldos y script de restauración consistente con limpieza `-wal`/`-shm`.

## 3. Reporte de vulnerabilidades o incidentes

Ante cualquier sospecha de fuga de credenciales, exposición de datos personales, falla de control de acceso RBAC o comportamiento anómalo en integraciones:

1. Activar inmediatamente el interruptor maestro de emergencia: `BLOCK_EXTERNAL_INTEGRATIONS=true` y reiniciar `sia-app` y `sia-workers`.
2. Revocar y rotar credenciales/tokens afectados (JWT, correo institucional, SECOP II, SIA Observa).
3. Registrar el incidente de manera privada ante la Dirección Técnica de **Servicios Informáticos del Sector Educativo (SISE)** de la Secretaría de Educación y Cultura del Cauca siguiendo el procedimiento de [`RS-DOC-07 — Seguridad de la Información`](docs/descargas/word/RS-DOC-07_Seguridad_Informacion.docx).
4. **No divulgar detalles técnicos de vulnerabilidades ni credenciales en canales o repositorios públicos.**
