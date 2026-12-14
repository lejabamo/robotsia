# Qué es RobotSIA

**RobotSIA** es una solución de software institucional diseñada para asistir al equipo de la **Secretaría de Educación y Cultura de la Gobernación del Cauca** en la recepción, verificación documental, clasificación, consolidación de datos contractuales, cargue controlado en **SIA Observa**, emisión de certificados y respuesta formal al solicitante.

## Problema institucional que resuelve

El trámite manual de validación de cuentas y soportes en SIA Observa exige revisar múltiples PDFs por cada solicitud (clausulado, acta de inicio, informes del supervisor y del contratista, comprobantes de egreso, RP, CDP, otrosíes, ARL), detectar documentos escaneados sin capa de texto, descartar archivos de otros contratos o cuentas, resolver versiones duplicadas, cargar los soportes en el portal SIA Observa y diligenciar certificados Word y registros Excel sin errores de transcripción.

RobotSIA reduce la carga repetitiva y aumenta la trazabilidad mediante una arquitectura **White-Box First** con control humano obligatorio (*Human-in-the-Loop*).

## Principios rectores

1. **White-Box First:** La clasificación documental, resolución de cuentas y extracción de metadatos contractuales se ejecutan con reglas deterministas auditables (página de origen, fragmento de evidencia y regla aplicada). El adaptador LLM permanece deshabilitado por defecto (`LLM_ENABLED=false`).
2. **Privacidad y soberanía documental:** El OCR (`Tesseract 5.3.0` + `Poppler`) y el visor PDF (`PDF.js` local) se ejecutan 100 % dentro de la infraestructura institucional, sin enviar contratos ni datos personales a servicios externos.
3. **Política Fail-Closed:** Todas las integraciones externas inician bloqueadas (`BLOCK_EXTERNAL_INTEGRATIONS=true`, `SIA_DRY_RUN=true`) y se habilitan de manera granular únicamente tras verificación técnica.
4. **Supervisión humana obligatoria:** El sistema nunca selecciona automáticamente la versión documental más reciente ante un conflicto, nunca aprueba certificados por su cuenta y nunca ejecuta cargas reales en SIA Observa sin autorización nominal auditada.

Para la ficha ejecutiva completa, consulte [RS-DOC-12 — Ficha Técnica](../descargas/word/RS-DOC-12_Ficha_Tecnica_RobotSIA.docx).
