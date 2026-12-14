# Plan y Protocolo de Pruebas

Documento completo ejecutable (20 casos de prueba detallados):  
[RS-DOC-06 — Plan y Protocolo de Pruebas](../descargas/word/RS-DOC-06_Plan_Protocolo_Pruebas.docx) · [Matriz de Trazabilidad](../descargas/excel/Matriz_Trazabilidad_Requisitos.xlsx).

## Suites automatizadas incluidas en el repositorio

- **30 suites / 204 pruebas aprobadas** en RC3 (`npm test`), cubriendo taxonomía, sanitización anti-inyección, clasificador White-Box, resolución de cuentas, extracción contractual, adaptador LLM seguro (simulado), persistencia SQLite, OCR local, generación Word/Excel, RBAC y controles Fail-Closed.

## Matriz resumida de protocolos de aceptación

| Bloque | Casos de prueba (`RS-DOC-06`) | Responsable |
|---|---|---|
| **Instalación y acceso** | `INST-01`, `INST-02`, `AUTH-01`, `RBAC-01`, `SEC-01`, `SEC-02` | Ingeniero 2 |
| **Cerebro Documental y OCR** | `DOC-01`, `DOC-02`, `OCR-01`, `HUM-01` | Ingeniero 1 + Operador |
| **Generación documental** | `CERT-01` (Natural), `CERT-02` (Jurídica) | Ingeniero 1 + Operador |
| **Cierre bloqueantes SAF-04** | **`FIX-B1-01`** (compuerta SIA obligatoria), **`FIX-B2-01`** (respaldo + restauración completa) | Ingeniero 1 (`B-1`) · Ingeniero 2 (`B-2`) |
| **Integraciones institucionales** | `MAIL-01`, `MAIL-02`, `MAIL-03`, `SECOP-01`, `SIA-01` (`DRY_RUN`), `SIA-02` (carga controlada) | Ingeniero 1 + Ingeniero 2 |
| **Continuidad operacional** | `BK-01` (respaldo y restauración en entorno independiente) | Ingeniero 2 |
