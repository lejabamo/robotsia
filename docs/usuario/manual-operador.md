# Manual del Operador SIA Observa

Destinatario: funcionario operador del trámite SIA Observa sin conocimientos de programación.  
Versión completa editable paso a paso: [RS-DOC-01 — Manual de Usuario y Operación](../descargas/word/RS-DOC-01_Manual_Usuario_RobotSIA.docx).

!!! danger "Advertencia obligatoria (Hallazgo SAF-04 B-1)"
    Antes de emitir certificados definitivos o aprobar el envío de respuestas al solicitante en operación real, el equipo de ingeniería debe haber cerrado y verificado el hallazgo **B-1** (bloqueo automático cuando la carga SIA es obligatoria y aún no está confirmada).

## Flujo diario del operador

1. **Inicio de sesión:** ingrese con su usuario nominal (`operator`). Verifique en la barra superior el entorno activo y el estado de las integraciones.
2. **Creación o revisión de solicitud:** cree una solicitud manual (contrato, cuenta, adjuntos PDF) o revise una solicitud recibida desde el buzón institucional.
3. **Análisis documental y OCR local:** pulse **Analizar documentos**. El sistema clasifica cada PDF por contenido, ejecuta OCR local en español si detecta páginas escaneadas y excluye automáticamente documentos ajenos (`MISMATCH`).
4. **Resolución de conflictos y faltantes:** si existen dos versiones incompatibles de un mismo documento (por ejemplo, dos informes del supervisor), use el **Visor PDF integrado** y las evidencias por página, seleccione la versión válida con una justificación escrita y pulse **Reanalizar**.
5. **Autorización de carga SIA:** cuando el expediente alcance estado **COMPLETO (100 %)** y **0 conflictos**, autorice la carga en SIA Observa y verifique el resultado (distinguiendo `DRY_RUN` de carga real).
6. **Certificados Word/Excel y respuesta:** genere el borrador de certificado Word (Natural o Jurídica) y el registro Excel, valide todos los datos consolidados, apruebe la versión definitiva y revise/apruebe el borrador de respuesta.

## Vistas reales del Dashboard (datos 100 % sintéticos)

![Inventario documental y OCR local](../assets/01_Operador_OCR_Local_Inventario.png)

![Generación y aprobación de certificados Word y Excel](../assets/02_Operador_Certificados_Word_Excel.png)

![Borradores y aprobación de respuesta](../assets/03_Operador_Borrador_Respuesta_SMTP.png)
