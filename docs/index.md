# RobotSIA 2.1 RC3 — Portal de Documentación Institucional

**Entidad:** Gobernación del Cauca — Secretaría de Educación y Cultura  
**Área:** Servicios Informáticos del Sector Educativo (SISE)  
**Rama oficial de transferencia:** `deploy` (baseline funcional `a54e035` · tag `delivery/v2.1-rc3-feature-complete`)  
**Dictamen de auditoría SAF-04:** **APTO PARA TRANSFERENCIA CON OBSERVACIONES**

RobotSIA es una plataforma de automatización asistida con supervisión humana obligatoria para gestionar el trámite documental de cuentas de cobro y cargue en **SIA Observa**, integrando consulta en **SECOP II**, análisis documental **White-Box (AGENT-01)**, **OCR local en español (AGENT-03)**, generación de certificados Word/Excel **(AGENT-02)** y respuesta controlada por correo institucional.

!!! warning "Compuerta obligatoria previa a producción (Hallazgos SAF-04 B-1 y B-2)"
    Esta rama entrega el producto funcional completo al equipo de **dos ingenieros de estabilización y despliegue**. Antes de habilitar operaciones externas de escritura en producción o emisión definitiva de certificados/respuestas, es obligatorio cerrar y verificar:

    - **B-1:** Exigir confirmación de carga SIA (`carga_verificada`) en backend antes de aprobar/emitir certificados y respuestas definitivas.
    - **B-2:** Incluir `/storage/certificados/` y `certificados_preprod.xlsx` en los scripts de respaldo y crear script de restauración con limpieza WAL/SHM de SQLite.

## Navegación rápida por perfil

| Perfil | Punto de partida recomendado | Documentos clave |
|---|---|---|
| **Dirección Técnica** | [Qué es RobotSIA](usuario/que-es-robotsia.md) · [Plan de estabilización](transferencia/plan-estabilizacion.md) | `RS-DOC-12`, `RS-DOC-09`, `RS-DOC-11` |
| **Ingeniero 1 (Backend e Integraciones)** | [Manual técnico](tecnico/manual-tecnico.md) · [Integraciones](integraciones/index.md) · [Pruebas](pruebas/index.md) | `RS-DOC-02`, `RS-DOC-03`, `RS-DOC-05`, `RS-DOC-06` |
| **Ingeniero 2 (Infraestructura y Seguridad)** | [Instalación Linux](instalacion/linux.md) · [Seguridad](seguridad/index.md) · [Respaldo y restauración](mantenimiento/respaldo-restauracion.md) | `RS-DOC-04`, `RS-DOC-07`, `RS-DOC-08`, `RS-DOC-10` |
| **Operador SIA Observa** | [Flujo bot-humano](usuario/flujo-bot-humano.md) · [Manual del operador](usuario/manual-operador.md) | `RS-DOC-01` y Checklist de aceptación |

## Arquitectura de alto nivel

![Diagrama de Contexto C4](diagramas/png/01_C4_Contexto.png)

## Descargas directas

Todos los manuales editables en Microsoft Word (`.docx`) y matrices operativas en Microsoft Excel (`.xlsx`) están disponibles en la sección [Descargas Word y Excel](descargas/index.md).
