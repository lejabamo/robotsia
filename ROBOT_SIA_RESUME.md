# RobotSIA 2.1 RC1 — Documento de Continuidad Operacional (`ROBOT_SIA_RESUME.md`)

> **Fecha de cierre de jornada:** 3 de diciembre de 2026  
> **Estado de ejecución:** Entorno Docker aislado `robotsia-release-isolated` detenido de forma segura (contenedores y volúmenes intactos).  
> **Próxima actividad autorizada:** Evaluación funcional independiente **SAF-02-R1** mediante Codex sobre la solicitud `#5` (no iniciar nuevas implementaciones antes de completar SAF-02-R1).

---

## 1. Estado Funcional Actual

- **Versión candidata:** RobotSIA **2.1 RC1** con gestión documental interactiva V1–V2 en el Dashboard institucional (Gobernación del Cauca · GOV.CO), carga múltiple de PDFs aislada por solicitud/contrato/cuenta, análisis documental V2 real vía BullMQ, comparación lado a lado de conflictos de versiones, resolución humana justificada y autorización SIA Fail-Closed.
- **Pruebas automatizadas:** **25/25 suites · 177/177 pruebas Jest en verde** (`npm test`), preservando 0 regresiones respecto al baseline estable.
- **Corrección aplicada y pendiente de validación independiente:** **RC1-BUG-001** (`9d18e6d`) validada internamente sobre la solicitud `#5`, pendiente de certificación independiente en **SAF-02-R1**.

---

## 2. Ramas, Commits y Tag de Recuperación

| Referencia | Hash | Rol / Estado |
|---|---|---|
| `release/v2.0-mvp` | `a35db43` | Baseline estable 2.0 (intacto, sin merge) |
| `feature/agent-01-document-brain` | `b5962d6` | Cierre técnico aprobado de AGENT-01 (intacto) |
| `feature/robotsia-2.1-functional` *(código)* | `9d18e6d` | RobotSIA 2.1 RC1 + corrección RC1-BUG-001 |
| **Tag local de recuperación** | **`checkpoint/robotsia-2026-12-03`** → **`9d18e6d`** | Apunta estrictamente al commit de código funcional `9d18e6d` |

*(Cualquier commit posterior en `feature/robotsia-2.1-functional` corresponde exclusivamente a documentación de continuidad y no modifica el código ni el tag `checkpoint/robotsia-2026-12-03`.)*

---

## 3. Imágenes Docker Preservadas

| Imagen y etiqueta | ID exacto (SHA-256) | Tamaño | Procedencia verificada |
|---|---|---:|---|
| `robotsia-release-app:2.1-rc1-9d18e6d` | `sha256:bce1f4aea07830b3bb880614ff737b03b51545f68ea6d1d6e1cac6601bea3d70` | 556 MB | Construida desde `feature/robotsia-2.1-functional` (`9d18e6d`) |
| `robotsia-release-workers:2.1-rc1-9d18e6d` | `sha256:069260e396f202d41a704e50998cb2a7ae928d5a5f5d2b291fce3d469193f0b2` | 2.14 GB | Construida desde `feature/robotsia-2.1-functional` (`9d18e6d`) |

> **Advertencia de trazabilidad de etiquetas:** Las etiquetas `robotsia-release-app:v2.0-mvp` y `robotsia-release-workers:v2.0-mvp` en el daemon local apuntan actualmente a los mismos IDs de imagen de RC1 (`9d18e6d`) porque `docker-compose.isolated.yml` usa esos nombres de imagen. **No deben declararse como imágenes del baseline estable `a35db43`** sin reconstruir explícitamente desde `release/v2.0-mvp`.

---

## 4. Comandos Exactos de Arranque y Parada

Todos los comandos operan exclusivamente sobre el stack aislado `robotsia-release-isolated` desde la raíz `C:\Users\jefes\OneDrive\Desktop\Automatizacion-SIA-release`:

```powershell
# Reanudar entorno aislado (sin reconstruir ni borrar volúmenes ni datos)
cd "C:\Users\jefes\OneDrive\Desktop\Automatizacion-SIA-release"
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated start

# Verificar salud del servidor y estado de contenedores
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated ps
curl http://localhost:3100/api/health

# Detener entorno de forma segura (conserva contenedores y volúmenes intactos)
docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated stop
```

- **URL del Dashboard:** `http://localhost:3100`
- **Mailpit aislado (local):** `http://127.0.0.1:8125`
- **Prohibido en operación rutinaria:** ejecutar `docker compose down -v` (borraría los volúmenes nombrados).

---

## 5. Ubicación de Respaldos (Fuera de Git)

Respaldo consistente generado con `0` trabajos activos/en espera en BullMQ, `PRAGMA wal_checkpoint(TRUNCATE)`, `VACUUM INTO` (`PRAGMA integrity_check = ok`) y `REDIS SAVE`:

- **Directorio de respaldo:** `C:\Users\jefes\.gemini\antigravity\brain\28ba27a1-445b-4644-8645-c1b103676877\scratch\backups\robotsia-2026-12-03_9d18e6d\`
  - `sqlite\auditoria_isolated.db` (761,856 bytes · SHA-256 `d5d46dd28d92785277e5af7366121aa9c09748a814241db81982cb1e70c83b34`)
  - `storage\` (copia completa de `/storage`)
  - `downloads\` (61 archivos, incluyendo los 7 PDFs de `sol_5_9827-2026_c2`)
  - `redis\` (4 archivos de persistencia Redis)
- **Volúmenes Docker preservados:** `robotsia-release-isolated_iso_app_storage`, `robotsia-release-isolated_iso_redis_data`, `robotsia-release-isolated_iso_worker_downloads`, `robotsia-release-isolated_iso_worker_screenshots`.

---

## 6. Corrección RC1-BUG-001 y Causa Raíz (`9d18e6d`)

- **Defecto reportado en SAF-02:** Ambos informes del supervisor de la solicitud `#5` fueron clasificados erróneamente como `INDETERMINADO_SIN_TEXTO / NEEDS_OCR`, pese a tener capa de texto nativo extraíble.
- **Causas raíz identificadas en runtime:**
  1. `pdf-parse@1.1.1` (`pdf.js@1.10.100`) fallaba de forma no determinista con `FormatError: bad XRef entry` en PDFs `< 4 KB` asignados dentro del *Buffer pool* compartido de 8 KB de Node.js (`byteOffset > 0`).
  2. `DocumentBrainBridge.js` capturaba silenciosamente errores de extracción devolviendo texto vacío (`text: ''`), enmascarando errores técnicos como `NEEDS_OCR`.
  3. `RuleBasedDocumentClassifier.js` carecía de reglas genéricas para encabezados `INFORME DEL SUPERVISOR` / `INFORME DEL CONTRATISTA` independientes de `GC-F05`/`GC-F04`, y sus patrones de exclusión no estaban anclados a encabezados de línea.
- **Corrección genérica aplicada:** aislamiento a `Uint8Array` exacto (`byteOffset = 0`) en `extractPagesFromPdfBuffer`, separación explícita entre `EXTRACTION_ERROR`, `NEEDS_OCR`, evidencia insuficiente/ambigua y documento desconocido con texto nativo, reglas genéricas de encabezados ancladas a inicio de línea y prueba de regresión focalizada (Test 05 en `src/v1/tests/robotsia-2.1-functional.test.js`).

---

## 7. Estado Preservado de la Solicitud `#5` (Lista para SAF-02-R1)

Conservada exactamente tras reanálisis por UI, sin resolver el conflicto ni alterar estados manualmente:

- **Contrato sintético:** `9827-2026` · **Cuenta:** `2`
- **Expediente:** `EXP:5:9827-2026:C2` · **Versión:** `v4` · **Estado:** `requiere_correccion_documentos` (`⚠️ Bloqueo Documental`)
- **Cobertura por tipo:** `100 %` (`0` faltantes)
- **Inventario:** 7 PDFs únicos clasificados en `SUCCESS` (`0` `NEEDS_OCR`, `0` `EXTRACTION_ERROR`), con `03_informe_supervisor_v1.pdf` y `06_informe_supervisor_v2_conflicto.pdf` reconocidos como `INFORME_SUPERVISOR`
- **Pertinencia contractual:** `07_egreso_contrato_ajeno.pdf` (`7642-2026`) excluido como `MISMATCH`
- **Conflicto abierto:** `VERSION_CONFLICT_REQUIRES_REVIEW:INFORME_SUPERVISOR::CUENTA_2`
- **Decisiones humanas:** `0` · **Autorización SIA:** deshabilitada (`autorizadoParaSia: false`, `aptoTecnicoParaCarga: false`).

---

## 8. Evidencias de Evaluación Independiente

- **Paquete original SAF-02 (intacto):** `C:\Users\jefes\Documents\Codex\2026-12-03\referenced-chatgpt-conversation-this-is-an\outputs\RobotSIA_SAF02_prueba_y_evidencias.zip`
- **Capturas de verificación post-corrección RC1-BUG-001:**
  - `C:\Users\jefes\.gemini\antigravity\brain\28ba27a1-445b-4644-8645-c1b103676877\rc1_bug001_sol5_conflicto.png`
  - `C:\Users\jefes\.gemini\antigravity\brain\28ba27a1-445b-4644-8645-c1b103676877\rc1_bug001_sol5_inventario.png`

---

## 9. Funcionalidades Pendientes y Limitaciones Conocidas

1. **Evaluación independiente de resolución de conflictos** (SAF-02-R1 sobre la solicitud `#5`).
2. **Autorización documental (carga SIA)** verificada de extremo a extremo tras resolver el conflicto en SAF-02-R1.
3. **Bloqueo operacional de integraciones externas** verificado en tiempo real al ejecutar/reanudar carga SIA tras autorización (confirmando transición limpia a `integracion_deshabilitada` sin reintentos automáticos).
4. **Visualización PDF en navegadores sin visor nativo** (navegadores headless muestran el `<iframe>` gris aunque el endpoint entrega `application/pdf` válido y botón *Abrir en pestaña*; pendiente visor JS embebido tipo PDF.js si se requiere en headless).
5. **Indicador de cobertura V2 en listado general** (actualmente muestra `- (vX)` en la tabla principal, aunque el detalle del expediente sí muestra `100 %`).
6. **OCR real** para documentos escaneados genuinamente sin capa de texto (`PENDING_OCR`).
7. **Integraciones SECOP II, SIA Observa y correo institucional** (calibración controlada en preproducción).
8. **Generación de certificados (`AGENT-02`)** conectada estrictamente a `datosContratoConsolidados` V2 y soporte completo a Persona Jurídica.
9. **Configuración de autenticación y gestión de usuarios para despliegue institucional** (las credenciales de prueba del entorno aislado ya están bloqueadas automáticamente en `NODE_ENV=production`).

---

## 10. Restricciones de Seguridad Vigentes

- `BLOCK_EXTERNAL_INTEGRATIONS=true` y `DISABLE_EMAIL_POLLING=true` verificados en `robotsia-iso-app` y `robotsia-iso-workers`.
- Red `iso-backend` marcada `internal: true` y `extra_hosts` bloqueando dominios de SECOP II, SIA Observa, Gmail y OpenAI hacia `127.0.0.1`.
- Autorización por rol (`requiereRol('admin', 'supervisor')`) en todas las operaciones mutadoras; aislamiento físico de carpetas por solicitud/contrato/cuenta; validación `%PDF-` y anti path-traversal.
- Credenciales de prueba prohibidas en `NODE_ENV=production` y omitidas de este documento.

---

## 11. Próxima Actividad Inmediata (`SAF-02-R1`) y Roadmap hacia Despliegue Institucional

### Próxima sesión (obligatorio iniciar aquí)
1. Ejecutar `docker compose -f docker-compose.isolated.yml -p robotsia-release-isolated start` y confirmar `http://localhost:3100/api/health`.
2. Ejecutar evaluación funcional independiente **SAF-02-R1** mediante Codex sobre la solicitud `#5` (comparación de versiones, resolución humana justificada, reanálisis, autorización SIA y comprobación de bloqueo limpio de carga externa sin reintentos).

### Roadmap posterior a la aprobación de SAF-02-R1
1. Corregir hallazgos menores priorizados (cobertura `%` en tabla general, visor PDF JS si aplica).
2. Aprobar estrategia de merge controlado hacia `release/v2.0-mvp` y etiquetado de imágenes de release.
3. Ejecutar **AGENT-02** (generación certificada DOCX/Excel sobre `datosContratoConsolidados` V2 + Holdout Set con Persona Jurídica).
4. Integrar adaptador OCR local para documentos escaneados y módulo de administración de usuarios institucionales.
5. Ventana controlada de preproducción para calibración real de SECOP II, SIA Observa y correo institucional.
