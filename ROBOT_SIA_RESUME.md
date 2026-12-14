# RobotSIA 2.1 RC3 — Documento de Continuidad Operacional (`ROBOT_SIA_RESUME.md`)

> **Última actualización:** 14 de diciembre de 2026  
> **Hito vigente:** **DEPLOY FINAL — Consolidación del repositorio y transferencia al equipo de ingeniería**  
> **Rama oficial de transferencia:** `deploy` (creada a partir del baseline funcional `a54e035`, tag `delivery/v2.1-rc3-feature-complete`)  
> **Dictamen auditoría SAF-04:** **APTO PARA TRANSFERENCIA CON OBSERVACIONES** (30 suites · 204 pruebas aprobadas)

---

## 1. Resumen Ejecutivo de Estado

RobotSIA ha concluido su fase de desarrollo inicial (`2.1 RC3 Feature Complete`), superado la auditoría independiente **SAF-04** con dictamen **APTO PARA TRANSFERENCIA CON OBSERVACIONES**, y consolidado la rama oficial **`deploy`** con el código fuente completo, los 12 manuales institucionales editables (`RS-DOC-01` a `RS-DOC-12`), las 6 matrices/checklists Excel, los 20 diagramas de arquitectura (PNG + Mermaid), el portal documental **MkDocs Material**, los workflows de CI/CD en GitHub Actions y el gobierno del repositorio.

La estabilización de observaciones (`B-1`, `B-2`, `NB-1` a `NB-4`), la calibración de integraciones con credenciales reales (`infraestructura.sise@cauca.gov.co`, SECOP II y SIA Observa) y la puesta en producción quedan asignadas a los **dos ingenieros de la Secretaría de Educación y Cultura del Cauca**.

---

## 2. Ramas, Commits y Tags Preservados

| Referencia | Hash | Rol / Estado |
|---|---|---|
| `main` | `4ac8abd` | Rama histórica inicial (intacta, no modificada) |
| `release/v2.0-mvp` | `a35db43` | Baseline estable 2.0 (intacto, sin merge) |
| `feature/agent-01-document-brain` | `b5962d6` | Cierre técnico aprobado de AGENT-01 (intacto) |
| `checkpoint/robotsia-2026-12-03` *(tag)* | `9d18e6d` | Checkpoint post-RC1-BUG-001 (intacto) |
| `feature/robotsia-2.1-functional` | `bafafe7` / `557ce9f` | RobotSIA 2.1 RC1 aprobado en SAF-02-R1/R2 y SAF-03-R2 (intacto) |
| `feature/robotsia-2.1-preprod` | `053e5d2` | PREPROD-01: perfil Docker y controles granulares Fail-Closed (intacto) |
| `release/v2.1-rc2-preprod` / `delivery/v2.1-rc2-preprod` | `6ac0d8b` | DELIVERY-01 (`RobotSIA-2.1-RC2-PREPROD`, intacto) |
| `feature/robotsia-2.1-feature-complete` / `delivery/v2.1-rc3-feature-complete` | `a54e035` | Baseline funcional RC3 auditado en SAF-04 (intacto) |
| **`deploy`** | **Ver commit HEAD de `deploy`** | **Rama oficial de transferencia al equipo de ingeniería** |

---

## 3. Hitos Verificados y Evidencias

- **AGENT-01 (`b5962d6`):** Cerebro documental White-Box First, taxonomía canónica, sanitización anti *prompt injection*, clasificación multipágina, resolución de cuenta/periodo, extracción determinista, SQLite V2 e integración controlada con workers.
- **SAF-02-R1 / SAF-02-R2 (`bafafe7`):** Flujo funcional e interfaz aprobados independientemente (horarios `America/Bogota`, cobertura canónica V2, preservación de etapa/progreso en bloqueos y visor `PDF.js` local sin CDN).
- **SAF-03-R2 (`bafafe7`):** Restauración completa en red aislada verificada (74 archivos intactos, 17/17 tablas SQLite canónicas idénticas, 0 trabajos fantasma en 120 s y validación visual).
- **PREPROD-01 (`053e5d2`) y DELIVERY-01 RC2 (`6ac0d8b`):** Interruptores granulares Fail-Closed, correo agnóstico, SECOP parametrizado e instalación limpia verificada.
- **RC3 Feature Complete (`a54e035`) y SAF-04:**
  - **RBAC:** `admin`, `engineer`, `operator` con control real en backend y cero CDN externos.
  - **AGENT-03 OCR Local:** `Tesseract 5.3.0` (`spa`) + `poppler-utils`, preservación del PDF original y caché SHA-256.
  - **AGENT-02 Generación Documental:** Word (Persona Natural / Jurídica) y Excel sobre `datosContratoConsolidados` V2 con versionado inmutable.
  - **SIA Observa y Correo Institucional:** Modos separados (`solo lectura` / `DRY_RUN` / carga autorizada), protección anti escrituras ambiguas, correo `password` + `OAuth2/XOAUTH2` y borradores de respuesta aprobados.
  - **Pruebas automatizadas:** **30/30 suites · 204/204 pruebas Jest PASS**.
  - **Dictamen SAF-04:** **APTO PARA TRANSFERENCIA CON OBSERVACIONES** (`B-1`, `B-2`, `NB-1` a `NB-4`).

---

## 4. Consolidación DEPLOY FINAL (Rama `deploy`)

1. **Documentación institucional versionada en `docs/`:**
   - 12 manuales Word (`RS-DOC-01` a `RS-DOC-12`) + Formato de Informe Semanal en `docs/descargas/word/`.
   - 6 libros Excel operativos (trazabilidad, 86 variables de entorno, dependencias/licencias, backlog + RACI, registro SAF-04 y 3 checklists) en `docs/descargas/excel/`.
   - 20 diagramas de arquitectura (PNG 200 DPI + fuentes Mermaid editables `.mmd`) y Gantt en `docs/diagramas/`.
   - 6 capturas sintéticas autorizadas en `docs/assets/`.
2. **Portal documental MkDocs Material:** `mkdocs.yml`, `requirements-docs.txt` y navegación completa en español validada con `mkdocs build --strict`.
3. **GitHub Pages y portal público controlado:** Portal MkDocs Material habilitado mediante `.github/workflows/docs.yml` en `https://lejabamo.github.io/robotsia/` con los manuales, diagramas, capturas sintéticas y matrices autorizadas para publicación pública. Los documentos reservados de auditoría detallada (`RS-DOC-07` y `Registro_Incidencias_SAF04.xlsx`) permanecen fuera del repositorio público y del sitio de GitHub Pages (entregados por canal privado institucional).
4. **CI/CD y gobierno:** `.github/workflows/ci.yml`, `.github/workflows/docs.yml`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, plantillas de PR/Issues, `docs/transferencia/backlog-issues.json` y `scripts/bootstrap-github-board.mjs`.
5. **Publicación autorizada de `deploy`:** Publicada la rama `deploy` en `https://github.com/lejabamo/robotsia` por autorización expresa del propietario (sin modificar `main`, sin force push y sin cambiar la visibilidad actual). Los issues no sensibles del plan de estabilización fueron creados en GitHub y las actividades con detalles de seguridad (`B-1`, `B-2`, `SEG-01`, `NB-2`) quedan diferidas para su publicación privada una vez el propietario convierta el repositorio a privado.

---

## 5. Pendientes Asignados al Equipo de Dos Ingenieros

- **Bloqueantes obligatorios antes de escritura remota o emisión definitiva:**
  - **`B-1` (Ingeniero 1):** Exigir `carga_verificada` en backend antes de aprobar/emitir certificados y respuestas definitivas (`FIX-B1-01`).
  - **`B-2` (Ingeniero 2):** Incluir `/storage/certificados/` y `certificados_preprod.xlsx` en `scripts/backup.*` y crear `scripts/restore.*` con limpieza `-wal`/`-shm` (`FIX-B2-01`).
- **Observaciones no bloqueantes:** `NB-1`, `NB-2`, `NB-3`, `NB-4` y retiro controlado de `LEG-1`.
- **Calibración con credenciales reales:** correo piloto `infraestructura.sise@cauca.gov.co`, SECOP II (solo lectura) y SIA Observa (`DRY_RUN` → prueba controlada autorizada).
- **Seguridad y operación:** despliegue en servidor institucional Ubuntu LTS + HTTPS Nginx, credenciales no-demo, creación de usuarios nominales, respaldos automáticos, capacitación del operador y formalización de `RS-DOC-11`.
