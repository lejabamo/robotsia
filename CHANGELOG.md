# Registro de Cambios (CHANGELOG) — RobotSIA

Todos los hitos relevantes de **RobotSIA** se documentan en este archivo.

## [2.1.0-rc3-deploy] — 2026-12-14 (Rama `deploy`)

### Consolidación de transferencia al equipo de ingeniería
- Creada la rama oficial `deploy` a partir del baseline funcional verificado `a54e035` (`delivery/v2.1-rc3-feature-complete`), preservando íntegramente `main` y las ramas históricas.
- Incorporados en `docs/` los 12 manuales institucionales editables (`RS-DOC-01` a `RS-DOC-12`), el formato de informe semanal, las 6 matrices/checklists Excel, los 20 diagramas de arquitectura (PNG + fuentes Mermaid editables), el cronograma Gantt y las 6 capturas sintéticas autorizadas.
- Implementado portal documental **MkDocs Material** en español validado con `mkdocs build --strict` y dependencias fijadas en `requirements-docs.txt`.
- Agregados workflows de CI/CD en `.github/workflows/` (`ci.yml` y `docs.yml` con permisos mínimos y publicación pública en GitHub Pages deshabilitada por política de seguridad).
- Agregado gobierno del repositorio (`CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, plantillas de Pull Request e Issues y backlog estructurado `docs/transferencia/backlog-issues.json`).
- Saneadas referencias residuales de entorno local en archivos heredados de documentación/scripts de simulación sin modificar el código funcional RC3 ni corregir todavía los hallazgos `SAF-04` asignados al equipo de ingeniería.

## [2.1.0-rc3-feature-complete] — 2026-12-14 (`a54e035`)

- **AGENT-02:** Generación documental Word (Persona Natural / Jurídica) y Excel sobre `datosContratoConsolidados` V2 con versionado y aprobación inmutable.
- **AGENT-03:** OCR local selectivo en español (`Tesseract 5.3.0` + `Poppler`) con caché SHA-256 y preservación del PDF original.
- **Integraciones:** Flujo Playwright SIA Observa con protección de escrituras ambiguas, correo agnóstico con soporte `OAuth2/XOAUTH2` y borradores de respuesta aprobados.
- **RBAC y Dashboard:** Gestión de usuarios y roles (`admin`, `engineer`, `operator`), vistas de certificados, respuestas y diagnóstico técnico.
- **Auditoría SAF-04:** Dictamen **APTO PARA TRANSFERENCIA CON OBSERVACIONES** (`B-1`, `B-2`, `NB-1` a `NB-4`).

## [2.1.0-rc2-preprod] — 2026-12-14 (`6ac0d8b`)

- Eliminación de dependencias personales en SECOP II, correo agnóstico de proveedor y empaquetamiento reproducible de preproducción.

## [2.1.0-rc1] — 2026-12-11 (`bafafe7`)

- Expediente documental interactivo V2, resolución humana de conflictos, visor PDF local sin CDN, horarios `America/Bogota`, aprobado en `SAF-02-R1/R2` y `SAF-03-R2`.

## [2.0.0-mvp] — Baseline estable (`a35db43`)

- Interfaz institucional Gobernación del Cauca / GOV.CO y pipeline base V1.
