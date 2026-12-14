# Guía de Contribución y Gobierno del Repositorio — RobotSIA

Esta guía regula el trabajo del equipo de ingeniería asignado por la **Secretaría de Educación y Cultura de la Gobernación del Cauca** sobre el repositorio oficial de transferencia de **RobotSIA**.

## 1. Estrategia de ramas y protección de `deploy`

- **`deploy`** es la rama oficial de referencia para estabilización, pruebas y despliegue institucional.
- **`main`** y las ramas históricas (`release/*`, `feature/*`) **no deben modificarse ni eliminarse**.
- **Flujo obligatorio de trabajo:**

```text
deploy  ──▶  fix/<id-incidencia> o feature/<tema>  ──▶  Pull Request  ──▶  Revisión + CI verde  ──▶  Merge a deploy
```

### Reglas propuestas de protección para la rama `deploy` (GitHub Settings → Branches)

Configurar una regla de protección sobre `deploy` con:
1. **Require a pull request before merging** (mínimo **1 aprobación** de revisor distinto al autor).
2. **Require status checks to pass before merging:** `quality-and-tests`, `secret-scan`, `docker-validate`, `docs-build`.
3. **Dismiss stale pull request approvals when new commits are pushed.**
4. **Block force pushes** y **Restrict deletions**.
5. **Do not allow bypassing the above settings** en operación regular.

## 2. Incorporación de los dos ingenieros colaboradores

> **Requisito previo obligatorio:** Confirmar que el repositorio sea **PRIVADO** antes de incorporar colaboradores o publicar issues con hallazgos institucionales.

1. Solicitar a la Dirección Técnica los usuarios GitHub oficiales de ambos ingenieros (nunca conceder acceso público).
2. En GitHub: **Settings → Collaborators → Add people** y asignar rol **Write** (o **Maintain** si administrarán el tablero; reservar **Admin** para Dirección Técnica).
3. Etiquetar las tareas del tablero según su rol:
   - `ingeniero-1-integraciones` — SECOP II, SIA Observa, correo institucional (`infraestructura.sise@cauca.gov.co`), OAuth2, Playwright, `B-1`, `NB-1`, certificados y plantillas.
   - `ingeniero-2-infraestructura` — Docker, redes, DNS, HTTPS, seguridad, usuarios/secretos, `B-2`, `NB-2`, `NB-3`, respaldo/restauración, monitoreo y rendimiento.
   - `responsabilidad-conjunta` — Pruebas integrales, `NB-4`, incidencias piloto, documentación, capacitación y entrega al operador.
   - `requiere-aprobacion` — Actividades que requieren autorización formal de Dirección Técnica (por ejemplo, habilitación de `ENABLE_SIA_UPLOAD`).

## 3. Creación del tablero GitHub Project y carga del backlog SAF-04

Una vez el repositorio sea **privado** y la rama `deploy` esté publicada:

1. En la pestaña **Projects** del repositorio, crear un nuevo proyecto privado denominado:
   **`RobotSIA — Estabilización y puesta en producción`**
2. Configurar las columnas de estado:
   `Backlog` · `Asignado` · `En ejecución` · `En revisión` · `En pruebas` · `Aprobado`
3. Crear los campos personalizados:
   `Responsable` · `Prioridad` · `Componente` · `Fecha objetivo` · `Severidad` · `Estado` · `Criterio de aceptación`
4. Cargar las 13 actividades trazables definidas en [`docs/transferencia/backlog-issues.json`](docs/transferencia/backlog-issues.json) (manualmente o ejecutando `GITHUB_TOKEN=<pat> GITHUB_REPO=<owner>/<repo> node scripts/bootstrap-github-board.mjs --dry-run` y luego `--apply`, solo sobre repositorio privado).

## 4. Requisitos mínimos para todo Pull Request

- No incluir secretos, `.env` activos, credenciales, PII, bases SQLite, PDFs reales ni archivos ZIP.
- Ejecutar `npm test` y `mkdocs build --strict` localmente antes de abrir el PR.
- No ejecutar conexiones reales a SECOP II, SIA Observa ni correo institucional dentro de pruebas automatizadas.
- Actualizar la documentación afectada (`docs/` y `CHANGELOG.md`).
