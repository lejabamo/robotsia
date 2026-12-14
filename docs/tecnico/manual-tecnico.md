# Manual Técnico y de Mantenimiento

Documento maestro completo (con catálogo de 39 endpoints, diccionario de 23 tablas SQLite y 8 workers):  
[RS-DOC-02 — Manual Técnico y de Mantenimiento](../descargas/word/RS-DOC-02_Manual_Tecnico_RobotSIA.docx).

## Stack tecnológico verificado (`commit a54e035`)

- **Runtime:** Node.js 20 (`node:20-bookworm-slim`), Express `4.22.2`, Socket.IO, JWT + bcryptjs.
- **Persistencia:** SQLite embebido vía `better-sqlite3` (`11.10.0`, modo WAL) — **23 tablas** (10 operacionales V1 + 13 de agregado documental V2).
- **Colas y Workers:** Redis 7 (`redis:7-alpine`) + BullMQ (`5.80.10`) — **8 workers** orquestados desde `src/v1/workers/start-all.js`.
- **Documentos y OCR:** `pdf-parse`, `Tesseract 5.3.0` (`spa`), `poppler-utils` (`pdftoppm`), `ghostscript`, `docxtemplater` + `pizzip`, `exceljs`/`xlsx`.
- **Automatización Web:** Playwright Chromium headless (SECOP II y SIA Observa).
- **Pruebas automatizadas:** Jest (`30 suites` / `204 pruebas aprobadas` en RC3).

## Estructura del repositorio

```text
src/
  v1/                  # API Express, Dashboard (public/), workers BullMQ, automatización SECOP/SIA/Correo, OCR y generadores Word/Excel
  v2/                  # Dominio limpio AGENT-01 (TipoDocumentalCatalog, DocumentTextSanitizer, Classifier, Resolver, Extractor, Repository)
scripts/               # Instalación, arranque, parada, respaldo, diagnóstico y check-integrations.js
templates/             # Plantillas Word institucionales (Persona Natural y Persona Jurídica)
docs/                  # Portal MkDocs Material, 20 diagramas (PNG/Mermaid), manuales Word, matrices Excel y SDDs
.github/               # Workflows CI/CD, plantillas de Issues y Pull Requests
```

## Comandos esenciales de mantenimiento

```bash
# Ejecutar suite completa de pruebas (sin integraciones externas)
npm test

# Verificar estado de integraciones dentro del contenedor
docker compose -f docker-compose.preprod.yml --env-file .env.preprod exec preprod-app node scripts/check-integrations.js

# Revisar logs de app y workers
docker compose -f docker-compose.preprod.yml --env-file .env.preprod logs -f --tail=100 preprod-app preprod-workers
```

## Referencia de dependencias y licencias

Consulte el inventario completo de los **25 paquetes NPM** y **8 binarios de contenedor** en [Inventario_Dependencias_Licencias.xlsx](../descargas/excel/Inventario_Dependencias_Licencias.xlsx).
