# Plan de Estabilización y Transferencia (10 Días)

Documentos editables: [RS-DOC-09 — Plan de Estabilización](../descargas/word/RS-DOC-09_Plan_Estabilizacion_Ingenieros.docx) · [Backlog_Estabilizacion_y_RACI.xlsx](../descargas/excel/Backlog_Estabilizacion_y_RACI.xlsx) · [RS-DOC-11 — Acta de Transferencia](../descargas/word/RS-DOC-11_Acta_Transferencia_Aceptacion.docx). *(El registro detallado de incidencias de seguridad se entrega por canal privado hasta que el repositorio sea privado).*

![Cronograma Gantt de Estabilización 10 Días](../diagramas/png/Cronograma_Gantt_Estabilizacion_10Dias.png)

## División de responsabilidades

| Rol | Etiqueta sugerida | Alcance asignado |
|---|---|---|
| **Ingeniero 1 — Desarrollo e Integraciones** | `ingeniero-1-integraciones` | SECOP II, SIA Observa, correo institucional (`infraestructura.sise@cauca.gov.co`), OAuth2, calibración Playwright, **`B-1`**, **`NB-1`**, validación funcional, certificados y plantillas. |
| **Ingeniero 2 — Infraestructura y Seguridad** | `ingeniero-2-infraestructura` | Servidor, Docker, redes, DNS, HTTPS/Nginx, seguridad, usuarios y secretos, **`B-2`**, **`NB-2`**, **`NB-3`**, respaldo/restauración, monitoreo y rendimiento. |
| **Responsabilidad conjunta** | `responsabilidad-conjunta` | Pruebas integrales, **`NB-4`**, corrección de incidencias del piloto, actualización documental, capacitación y entrega al operador SIA Observa. |

## Backlog oficial de estabilización (trazable a SAF-04)

| ID | Título | Rol | Prioridad | Dependencias | Criterio de aceptación |
|---|---|---|---|---|---|
| `B-1` | Compuerta de confirmación SIA antes de aprobación y envío definitivo | `ingeniero-1-integraciones` | Bloqueante (Alta) | — | Backend retorna `409 Conflict` si el trámite requiere carga SIA y `carga_verificada != true`; caso `FIX-B1-01` PASS. |
| `B-2` | Respaldo completo de certificados y restauración consistente SQLite | `ingeniero-2-infraestructura` | Bloqueante (Alta) | — | `backup.*` incluye `/storage/certificados/` y `certificados_preprod.xlsx`; `restore.*` limpia `-wal/-shm`; `FIX-B2-01` PASS. |
| `NB-1` | Extracción estructurada de representante legal y contratos de suministro | `ingeniero-1-integraciones` | Media | — | Certificado Persona Jurídica diligencia cédula y lugar de expedición del representante legal; pruebas unitarias PASS. |
| `NB-2` | Corrección de mapeo visual en diagnóstico técnico (`public/app.js`) | `ingeniero-2-infraestructura` | Media | — | Panel de diagnóstico refleja `configuracionNoSensible` real del backend sin falsos negativos. |
| `NB-3` | Consistencia de comandos CLI (`test-imap`/`test-smtp`), versión RC3 y UTF-8 PS5.1 | `ingeniero-2-infraestructura` | Baja | — | Documentación y scripts alineados sin referencias RC2 ni errores de codificación. |
| `NB-4` | Ajuste visual de tabla para razones sociales largas y limpieza de fixture sintético | `responsabilidad-conjunta` | Baja | — | Tabla sin desbordamiento horizontal; cadenas sintéticas estandarizadas en pruebas. |
| `INF-01` | Aprovisionamiento servidor institucional Linux + Docker + HTTPS Nginx | `ingeniero-2-infraestructura` | Alta | — | `INST-01` e `INST-02` PASS; acceso HTTPS operativo; integraciones bloqueadas. |
| `SEG-01` | Hardening de red, secretos no-demo, RBAC nominal y checklist RS-DOC-07 | `ingeniero-2-infraestructura` | Alta | `INF-01` | 100 % de controles obligatorios de `Checklist_Seguridad` en estado `Cumple`. |
| `INT-01` | Calibración correo institucional `infraestructura.sise@cauca.gov.co` (IMAP/SMTP/OAuth2) | `ingeniero-1-integraciones` | Alta | `INF-01` | `MAIL-01`, `MAIL-02` y `MAIL-03` aprobados en modo solo lectura y lista blanca. |
| `INT-02` | Calibración SECOP II (solo lectura) con credenciales institucionales | `ingeniero-1-integraciones` | Alta | `INF-01` | `SECOP-01` y `DOC-01` aprobados sobre contrato piloto autorizado. |
| `INT-03` | Calibración Playwright SIA Observa en modo `DRY_RUN` | `ingeniero-1-integraciones` | Alta | `INF-01`, `B-1` | `SIA-01` PASS sin escritura remota; selectores y prevención de duplicados validados. |
| `PIL-01` | Piloto integral end-to-end y validación controlada `SIA-02` | `responsabilidad-conjunta` | Alta | `B-1`, `B-2`, `SEG-01`, `INT-01..03` | Trámite completo auditado con autorización formal `requiere-aprobacion`. |
| `ENT-01` | Capacitación del operador SIA Observa, cierre de incidencias y firma de `RS-DOC-11` | `responsabilidad-conjunta` | Alta | `PIL-01` | `Checklist_Aceptacion_Operador` aprobado y acta formalizada. |

## Estructura del tablero GitHub Project (`RobotSIA — Estabilización y puesta en producción`)

- **Columnas de estado:** `Backlog` → `Asignado` → `En ejecución` → `En revisión` → `En pruebas` → `Aprobado`.
- **Campos personalizados:** `Responsable`, `Prioridad`, `Componente`, `Fecha objetivo`, `Severidad`, `Estado`, `Criterio de aceptación`.
- **Etiquetas:** `ingeniero-1-integraciones`, `ingeniero-2-infraestructura`, `responsabilidad-conjunta`, `requiere-aprobacion`.

Consulte también [CONTRIBUTING.md](https://github.com/lejabamo/robotsia/blob/deploy/CONTRIBUTING.md) para el procedimiento de incorporación de colaboradores y protección de la rama `deploy`.
