# Flujo Bot-Humano de Extremo a Extremo

RobotSIA implementa un flujo asistido de **23 estados** y **11 fases** donde las tareas mecánicas corren en workers asíncronos (BullMQ + Redis) y los puntos críticos quedan retenidos hasta obtener decisión nominal registrada en la base de datos SQLite.

![Proceso Integral de Negocio](../diagramas/png/20_Proceso_Integral_Negocio.png)

## Etapas del trámite

1. **Recepción de solicitud:** ingreso manual desde el Dashboard (con carga de PDFs o solicitud de descarga SECOP II) o lectura controlada desde el buzón institucional (`infraestructura.sise@cauca.gov.co`).
2. **Adquisición documental:** incorporación de archivos PDF aislados por solicitud, contrato y cuenta, o descarga de solo lectura desde SECOP II.
3. **Procesamiento físico y OCR local (AGENT-03):** cálculo de SHA-256, validación de integridad, compresión controlada preservando el original y OCR local en español para páginas sin capa de texto.
4. **Análisis y consolidación documental (AGENT-01):** clasificación por contenido, verificación de identidad contractual (`VERIFIED` / `UNVERIFIED` / `MISMATCH`), resolución de cuenta y consolidación de campos contractuales.
5. **Revisión humana de bloqueos y conflictos:** si existen faltantes, archivos ajenos o conflictos de versión (`VERSION_CONFLICT_REQUIRES_REVIEW`), el operador compara evidencias y PDFs desde el Dashboard y registra su decisión justificada; luego reanaliza.
6. **Autorización y carga en SIA Observa:** solo con expediente `COMPLETO`, sin conflictos bloqueantes y con autorización humana vigente, se ejecuta la carga en SIA Observa (en `DRY_RUN` durante calibración o en modo real cuando se autorice).
7. **Generación y aprobación documental (AGENT-02):** generación de borrador de certificado Word (Natural o Jurídica) y registro Excel, revisión de datos y aprobación inmutable *(bloqueada sin carga SIA verificada una vez corregido `B-1`)*.
8. **Respuesta y cierre auditado:** generación de borrador de correo con adjuntos aprobados, aprobación humana, envío restringido y cierre con trazabilidad horaria en `America/Bogota`.

## Máquina de estados de una solicitud

![Diagrama de Estados](../diagramas/png/16_Estados_Solicitud.png)
