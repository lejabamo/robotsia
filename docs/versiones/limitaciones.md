# Limitaciones Conocidas y Observaciones SAF-04

Registro fiel de las limitaciones vigentes en el baseline **RC3 (`a54e035`)**, sin modificaciones artificiales.

## Hallazgos bloqueantes previos a producción

| ID | Severidad | Descripción | Evidencia |
|---|---|---|---|
| **B-1** | Bloqueante (Alta) | Reforzar la compuerta obligatoria de confirmación de carga SIA previa a la aprobación y emisión definitiva de certificados y respuestas (detalle técnico reservado para el equipo de ingeniería en paquete privado). | ![Evidencia de bloqueo operacional en etapa Carga SIA](../assets/05_Persona_Juridica_Bloqueo_SIA55.png) |
| **B-2** | Bloqueante (Alta) | Ampliar la cobertura de respaldo documental a todos los artefactos generados e incorporar procedimiento automatizado de restauración consistente (detalle operativo en `RS-DOC-08` y paquete privado). | Ver `RS-DOC-08` y plan de estabilización. |

## Hallazgos no bloqueantes y deuda controlada

- **NB-1 (Media):** `ContractMetadataExtractor` entrega `representanteLegal` como texto plano (cédula y lugar de expedición vacíos en Word Persona Jurídica) y no reconoce aún encabezados `CONTRATO DE SUMINISTRO` / líneas `NIT:` aisladas.
- **NB-2 (Media):** `renderDiagnostico()` en `public/app.js` lee propiedades desalineadas respecto a `/api/sistema/diagnostico`, provocando falsos negativos visuales en OCR/correo.
- **NB-3 (Baja):** Discrepancia de banderas CLI (`--test-imap` en guía antigua vs `test-imap` en `check-integrations.js`), banner `RC2` residual en instaladores y codificación UTF-8 en PowerShell 5.1.
- **NB-4 (Baja):** Ajuste menor de visualización en tabla para razones sociales muy extensas y estandarización de datos sintéticos en pruebas unitarias (más retiro controlado de rutas legadas en mantenimiento).

## Alcance aún no validado en entorno real

- Las integraciones reales con **correo institucional (`infraestructura.sise@cauca.gov.co`)**, **SECOP II** y **SIA Observa** no se han ejecutado con credenciales institucionales reales durante el desarrollo y deberán ser calibradas por los dos ingenieros asignados siguiendo `RS-DOC-05` y `RS-DOC-06`.
