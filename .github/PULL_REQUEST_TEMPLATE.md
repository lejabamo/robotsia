## Resumen del cambio

<!-- Describa brevemente el propósito del cambio y el identificador del issue (ej. B-1, B-2, NB-1, INT-01). -->

- **Issue relacionado:** `#`
- **Rol responsable:** `ingeniero-1-integraciones` / `ingeniero-2-infraestructura` / `responsabilidad-conjunta`

## Tipo de cambio

- [ ] Corrección bloqueante SAF-04 (`B-1` / `B-2`)
- [ ] Corrección no bloqueante SAF-04 (`NB-1`..`NB-4`)
- [ ] Integración institucional / calibración
- [ ] Infraestructura / seguridad / respaldo
- [ ] Documentación

## Verificaciones obligatorias antes de solicitar revisión

- [ ] La rama destino es `deploy` (no se modifica `main`).
- [ ] `npm test` pasa localmente sin conexiones externas.
- [ ] Si se modificó documentación, `mkdocs build --strict` pasa sin advertencias.
- [ ] Verificado que no se incluyen secretos, `.env` activos, credenciales, PII, bases SQLite ni PDFs reales.
- [ ] Se adjunta evidencia verificable de cumplimiento del criterio de aceptación.
- [ ] Se actualizaron `CHANGELOG.md` y la documentación afectada.
