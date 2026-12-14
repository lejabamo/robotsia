# RobotSIA — Automatización Asistida del Trámite SIA Observa

**Entidad:** Gobernación del Cauca — Secretaría de Educación y Cultura  
**Área:** Servicios Informáticos del Sector Educativo (SISE)  
**Rama oficial de transferencia:** `deploy` (baseline funcional `2.1.0-rc3-feature-complete`, commit `a54e035`)  
**Estado de auditoría SAF-04:** **APTO PARA TRANSFERENCIA CON OBSERVACIONES**

---

## 1. ¿Qué es RobotSIA y qué problema institucional resuelve?

**RobotSIA** es una plataforma web y de automatización asistida diseñada para apoyar al operador de **SIA Observa** en el trámite documental de cuentas de cobro y soportes contractuales de la Secretaría de Educación y Cultura del Cauca.

El trámite tradicional obliga a verificar manualmente decenas de archivos PDF por cada solicitud (clausulado, acta de inicio, informes de supervisión y contratista, comprobantes de egreso, RP, CDP, otrosíes y ARL), detectar escaneos ilegibles, descartar documentos de otros contratos o cuentas, resolver versiones duplicadas, cargar archivos en SIA Observa, elaborar certificados Word/Excel y responder al solicitante.

RobotSIA automatiza las tareas repetitivas con arquitectura **White-Box First** (reglas deterministas y evidencias trazables por página) y **OCR 100 % local**, preservando la **supervisión humana obligatoria** en todas las decisiones jurídicas, resoluciones de conflicto, cargas reales y aprobaciones.

---

## 2. Capacidades y flujo bot-humano

| Etapa | Ejecuta el sistema (Bot / Workers) | Valida y decide el funcionario (Humano) |
|---|---|---|
| **Recepción** | Lectura controlada del buzón institucional (`infraestructura.sise@cauca.gov.co`) o ingreso manual en Dashboard. | Aprobación inicial de la solicitud o creación manual. |
| **Adquisición documental** | Descarga en modo solo lectura desde SECOP II o almacenamiento aislado de PDFs adjuntos. | Incorporación manual de soportes faltantes cuando corresponda. |
| **OCR y análisis (`AGENT-03` / `AGENT-01`)** | OCR local en español (`Tesseract` + `Poppler`), deduplicación SHA-256, clasificación por contenido, exclusión de documentos ajenos (`MISMATCH`) y consolidación contractual. | Revisión de evidencias y visor PDF local; resolución justificada de conflictos de versión. |
| **Cargue SIA Observa** | Navegación Playwright (`solo lectura` / `DRY_RUN` / carga autorizada) con prevención de duplicados. | Autorización nominal explícita y verificación del resultado de carga. |
| **Certificados y respuesta (`AGENT-02`)** | Generación de borradores Word (Persona Natural / Jurídica), registro Excel y borrador de correo. | Revisión de datos consolidados, aprobación inmutable del certificado y autorización de envío. |

### Proceso integral de negocio

![Proceso Integral de Negocio](docs/diagramas/png/20_Proceso_Integral_Negocio.png)

---

## 3. Arquitectura y stack tecnológico

![Arquitectura de Contenedores C4](docs/diagramas/png/02_C4_Contenedores.png)

| Capa | Tecnologías principales |
|---|---|
| **Interfaz y API (`sia-app`)** | Node.js 20, Express, Socket.IO, JWT + bcryptjs, RBAC (`admin`, `engineer`, `operator`), visor `PDF.js` 100 % local (sin CDN). |
| **Procesamiento asíncrono (`sia-workers`)** | BullMQ (8 workers), `pdf-parse`, `Tesseract 5.3.0` (`spa`), `poppler-utils`, `Ghostscript`, Playwright Chromium, `docxtemplater`, `exceljs`. |
| **Persistencia y colas** | SQLite en modo WAL (`better-sqlite3`, 23 tablas V1+V2 en volumen compartido) y Redis 7 (`sia-redis`, red interna aislada). |
| **Seguridad operacional** | Política **Fail-Closed**: `BLOCK_EXTERNAL_INTEGRATIONS=true` y `SIA_DRY_RUN=true` por defecto; `LLM_ENABLED=false`. |

---

## 4. Cómo comenzar: clonación e instalación

### Clonar la rama oficial `deploy`

```bash
git clone --branch deploy --single-branch https://github.com/lejabamo/robotsia.git
cd robotsia
```

### Requisitos mínimos del servidor

- **Docker Engine 24+** y **Docker Compose v2** (`docker compose version`).
- **4 vCPU**, **8 GB RAM** mínimo (16 GB recomendados) y **50 GB** libres en disco.
- **Sistema recomendado para producción:** Ubuntu Server 22.04 LTS / 24.04 LTS detrás de proxy reverso **Nginx + HTTPS**.

### Instalación en Linux (Ubuntu Server LTS — Recomendado)

```bash
# 1. Preparar configuración sin versionar secretos
cp .env.preprod.example .env.preprod
chmod 600 .env.preprod
# Defina JWT_SECRET (>=32 chars aleatorios) y credenciales del administrador inicial en .env.preprod

# 2. Construir y levantar contenedores (integraciones externas bloqueadas por defecto)
chmod +x scripts/*.sh
./scripts/install.sh

# 3. Verificar salud del servicio
curl -fsS http://127.0.0.1:3104/api/health
./scripts/diagnose.sh
```

### Instalación en Windows (Docker Desktop)

```powershell
# 1. Preparar configuración local
Copy-Item .env.preprod.example .env.preprod
# Edite .env.preprod para definir JWT_SECRET y credenciales del administrador inicial

# 2. Construir y levantar contenedores
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1

# 3. Verificar estado y diagnóstico
powershell -ExecutionPolicy Bypass -File .\scripts\diagnose.ps1
```

Abra el Dashboard en `http://127.0.0.1:3104` (o en la URL HTTPS configurada en Nginx institucional).

---

## 5. Operación y mantenimiento básico

```bash
# Arrancar / detener conservando volúmenes SQLite y documentos
./scripts/start.sh
./scripts/stop.sh

# Ver estado de contenedores y logs
docker compose -f docker-compose.preprod.yml --env-file .env.preprod ps
docker compose -f docker-compose.preprod.yml --env-file .env.preprod logs -f --tail=100 preprod-app preprod-workers

# Verificar estado efectivo de integraciones (sin prefijo --)
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js test-imap
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js test-smtp
```

---

## 6. Documentación institucional y portal MkDocs

Toda la documentación institucional está versionada en `docs/`:

- **Presentación ejecutiva de transferencia (`.pptx`, `RS-DOC-13` con enlaces directos):** [`docs/descargas/presentacion/RS-DOC-13_Presentacion_Transferencia_RobotSIA.pptx`](docs/descargas/presentacion/RS-DOC-13_Presentacion_Transferencia_RobotSIA.pptx)
- **Manuales editables Word (`.docx`, `RS-DOC-01` a `RS-DOC-12` + Informe Semanal):** [`docs/descargas/word/`](docs/descargas/word/)
- **Matrices y checklists Excel (`.xlsx`):** [`docs/descargas/excel/`](docs/descargas/excel/)
- **20 diagramas de arquitectura (`.png` y fuentes editables `.mmd`):** [`docs/diagramas/`](docs/diagramas/)
- **Capturas sintéticas del Dashboard:** [`docs/assets/`](docs/assets/)

### Levantar el portal documental localmente (MkDocs Material)

```bash
python -m venv .venv-docs
# Linux: source .venv-docs/bin/activate | Windows: .\.venv-docs\Scripts\Activate.ps1
pip install -r requirements-docs.txt
mkdocs build --strict
mkdocs serve -a 127.0.0.1:8000
```

- **Portal documental en línea (GitHub Pages):** [https://lejabamo.github.io/robotsia/](https://lejabamo.github.io/robotsia/) *(excluye documentos reservados de seguridad; ver [`docs/instalacion/portal-institucional.md`](docs/instalacion/portal-institucional.md) para comportamiento al convertir el repositorio a privado y ejecución local).*

---

## 7. Limitaciones actuales y trabajo inmediato de los dos ingenieros

RobotSIA 2.1 RC3 se entrega en estado **apto para transferencia con observaciones** (`SAF-04`). Antes de habilitar escritura real en SIA Observa o emisión definitiva de certificados, el equipo receptor debe ejecutar el plan de 10 días ([`docs/transferencia/plan-estabilizacion.md`](docs/transferencia/plan-estabilizacion.md)):

1. **Bloqueante `B-1` (Ingeniero 1):** Exigir confirmación de carga SIA (`carga_verificada`) antes de aprobar/emitir certificados definitivos y respuestas.
2. **Bloqueante `B-2` (Ingeniero 2):** Ampliar `scripts/backup.*` para incluir `/storage/certificados/` y `certificados_preprod.xlsx`, e implementar script `restore.*` con limpieza de archivos `-wal`/`-shm` de SQLite.
3. **Observaciones no bloqueantes:** `NB-1` (campos de representante legal en Persona Jurídica), `NB-2` (mapeo visual en panel de diagnóstico), `NB-3` (comandos CLI, versión y UTF-8 PowerShell 5.1) y `NB-4` (ajuste de tabla y limpieza de fixture sintético).
4. **Calibración con credenciales institucionales reales:** correo piloto `infraestructura.sise@cauca.gov.co`, SECOP II (solo lectura) y SIA Observa (`DRY_RUN` → prueba controlada autorizada).

Consulte [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md) y [`CHANGELOG.md`](CHANGELOG.md) para el gobierno del repositorio y el flujo de Pull Requests sobre `deploy`.
