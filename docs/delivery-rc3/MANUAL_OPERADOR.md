# Manual del Operador SIA Observa — RobotSIA 2.1 RC3

Guía práctica para funcionarios encargados del trámite de certificación SIA Observa en la Secretaría de Educación y Cultura del Cauca.

---

## 1. Ingreso al Sistema
1. Abra la dirección institucional del Dashboard en su navegador.
2. Ingrese su correo institucional y contraseña asignada por el Administrador Técnico.
3. Su menú lateral mostrará únicamente las secciones operativas: **Dashboard**, **Solicitudes** y **Auditoría**.

## 2. Cómo Procesar una Solicitud Paso a Paso

### Paso 1 — Crear o abrir la solicitud
- Si la solicitud llegó por correo institucional (cuando el buzón esté habilitado), aparecerá en **Solicitudes** con estado **Pendiente Aprobación**.
- Para crear una solicitud manualmente, haga clic en **➕ Nueva Solicitud**, ingrese número de contrato, cuenta/pago, contratista, seleccione **Incorporación manual de PDF** (o SECOP II cuando esté habilitado) y adjunte los archivos PDF.

### Paso 2 — Analizar los documentos
- Haga clic en **📂 Expediente** y luego en **🧠 Analizar documentos**.
- RobotSIA clasifica cada archivo por su contenido real (sin depender del nombre del archivo), verifica a qué contrato y cuenta pertenece, aplica OCR local automático si algún PDF es escaneado y consolida los datos del contrato.

### Paso 3 — Entender y resolver bloqueos
Si el expediente muestra un recuadro de alerta en la parte superior, leerá en español el motivo exacto:
- **Faltan documentos obligatorios:** adjunte el PDF faltante con **📤 Adjuntar PDFs** y haga clic en **🧠 Reanalizar documentos**.
- **Conflicto de versiones (ej. dos informes del supervisor para la misma cuenta):** en la pestaña **⚔️ Conflictos y Requisitos**, use **👁️ Ver PDF** para comparar ambos documentos lado a lado y haga clic en **Seleccionar esta versión** registrando su justificación. El sistema reanalizará automáticamente.
- **Documento escaneado con OCR ambiguo:** revise el archivo en **📄 Inventario y Evidencias** y, si es ilegible, adjunte una copia más nítida.

### Paso 4 — Autorizar la carga SIA Observa
- Cuando la **Completitud Real V2** sea **COMPLETO** y existan **0 conflictos**, se habilitará el botón **🛡️ Autorizar carga SIA**.
- Registre su justificación y confirme. Luego use **▶️ Ejecutar / Reanudar carga SIA**; el sistema le mostrará una confirmación indicando si SIA Observa está bloqueado, en modo simulación segura (`DRY_RUN`) o habilitado para carga real.

### Paso 5 — Generar y aprobar Certificado Word y Registro Excel
1. Abra la pestaña **📝 Certificados (Word/Excel)**.
2. Verifique los datos consolidados extraídos del contrato. Si falta algún campo obligatorio, el sistema le indicará exactamente cuál para evitar errores jurídicos.
3. Haga clic en **📝 Generar Borrador (Word + Excel)**.
4. Descargue el archivo `.docx` y el `.xlsx` con **⬇️ Descargar**, revíselos y haga clic en **✅ Aprobar** con su justificación.
5. Una versión aprobada es **inmutable** (no se sobrescribe). Si necesita un cambio posterior, haga clic en **Generar Nueva Versión**.

### Paso 6 — Preparar, aprobar y enviar la respuesta
1. Abra la pestaña **✉️ Respuestas** y haga clic en **✉️ Generar Borrador de Respuesta**.
2. RobotSIA vincula automáticamente los documentos aprobados. Revise o edite el asunto y texto si es necesario y guarde cambios.
3. Haga clic en **✅ Aprobar Respuesta**.
4. Haga clic en **📨 Enviar Respuesta Aprobada** (solo enviará si el correo SMTP institucional está habilitado y el destinatario está autorizado).
