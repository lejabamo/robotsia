# Arquitectura de Software (Modelo C4 y UML)

RobotSIA adopta una arquitectura modular por capas con separación entre dominio documental V2 (`src/v2/`), runtime operacional V1 (`src/v1/`), API/Dashboard (`sia-app`), procesamiento asíncrono (`sia-workers`) y broker de colas (`sia-redis`), desplegados sobre redes Docker aisladas.

- **Documento completo editable:** [RS-DOC-03 — Documento de Arquitectura](../descargas/word/RS-DOC-03_Arquitectura_RobotSIA.docx)
- **Fuentes editables Mermaid (20 diagramas):** carpeta `docs/diagramas/mermaid/` en el repositorio.

## 1. Contenedores y Despliegue

![Diagrama de Contenedores C4](../diagramas/png/02_C4_Contenedores.png)

![Diagrama de Redes Docker](../diagramas/png/05_Redes_Docker.png)

## 2. Agentes Internos (AGENT-01, AGENT-02 y AGENT-03)

![Arquitectura AGENT-01](../diagramas/png/06_Arquitectura_AGENT01.png)

![Arquitectura AGENT-02](../diagramas/png/07_Arquitectura_AGENT02.png)

![Arquitectura AGENT-03](../diagramas/png/08_Arquitectura_AGENT03.png)

## 3. Modelo Entidad-Relación (SQLite — 23 tablas)

![Diagrama Entidad Relación SQLite](../diagramas/png/17_Entidad_Relacion_SQLite.png)

## Catálogo completo de los 20 diagramas incluidos

| # | Diagrama | Imagen PNG | Fuente Mermaid |
|---|---|---|---|
| 01 | Contexto C4 | [Ver PNG](../diagramas/png/01_C4_Contexto.png) | `docs/diagramas/mermaid/01_C4_Contexto.mmd` |
| 02 | Contenedores C4 | [Ver PNG](../diagramas/png/02_C4_Contenedores.png) | `docs/diagramas/mermaid/02_C4_Contenedores.mmd` |
| 03 | Componentes C4 | [Ver PNG](../diagramas/png/03_C4_Componentes.png) | `docs/diagramas/mermaid/03_C4_Componentes.mmd` |
| 04 | Despliegue Institucional | [Ver PNG](../diagramas/png/04_Despliegue_Institucional.png) | `docs/diagramas/mermaid/04_Despliegue_Institucional.mmd` |
| 05 | Redes Docker | [Ver PNG](../diagramas/png/05_Redes_Docker.png) | `docs/diagramas/mermaid/05_Redes_Docker.mmd` |
| 06 | Arquitectura AGENT-01 | [Ver PNG](../diagramas/png/06_Arquitectura_AGENT01.png) | `docs/diagramas/mermaid/06_Arquitectura_AGENT01.mmd` |
| 07 | Arquitectura AGENT-02 | [Ver PNG](../diagramas/png/07_Arquitectura_AGENT02.png) | `docs/diagramas/mermaid/07_Arquitectura_AGENT02.mmd` |
| 08 | Arquitectura AGENT-03 | [Ver PNG](../diagramas/png/08_Arquitectura_AGENT03.png) | `docs/diagramas/mermaid/08_Arquitectura_AGENT03.mmd` |
| 09 | Flujo Documental | [Ver PNG](../diagramas/png/09_Flujo_Documental.png) | `docs/diagramas/mermaid/09_Flujo_Documental.mmd` |
| 10 | Secuencia — Correo Institucional | [Ver PNG](../diagramas/png/10_Secuencia_Recepcion_Correo.png) | `docs/diagramas/mermaid/10_Secuencia_Recepcion_Correo.mmd` |
| 11 | Secuencia — Descarga SECOP II | [Ver PNG](../diagramas/png/11_Secuencia_Descarga_SECOP.png) | `docs/diagramas/mermaid/11_Secuencia_Descarga_SECOP.mmd` |
| 12 | Secuencia — Análisis y OCR | [Ver PNG](../diagramas/png/12_Secuencia_Analisis_OCR.png) | `docs/diagramas/mermaid/12_Secuencia_Analisis_OCR.mmd` |
| 13 | Secuencia — Carga SIA Observa | [Ver PNG](../diagramas/png/13_Secuencia_Carga_SIA.png) | `docs/diagramas/mermaid/13_Secuencia_Carga_SIA.mmd` |
| 14 | Secuencia — Certificados Word/Excel | [Ver PNG](../diagramas/png/14_Secuencia_Generacion_Certificados.png) | `docs/diagramas/mermaid/14_Secuencia_Generacion_Certificados.mmd` |
| 15 | Secuencia — Aprobación y Envío | [Ver PNG](../diagramas/png/15_Secuencia_Aprobacion_Envio_Respuesta.png) | `docs/diagramas/mermaid/15_Secuencia_Aprobacion_Envio_Respuesta.mmd` |
| 16 | Estados de Solicitud | [Ver PNG](../diagramas/png/16_Estados_Solicitud.png) | `docs/diagramas/mermaid/16_Estados_Solicitud.mmd` |
| 17 | Entidad-Relación SQLite | [Ver PNG](../diagramas/png/17_Entidad_Relacion_SQLite.png) | `docs/diagramas/mermaid/17_Entidad_Relacion_SQLite.mmd` |
| 18 | Respaldo y Restauración | [Ver PNG](../diagramas/png/18_Respaldo_Restauracion.png) | `docs/diagramas/mermaid/18_Respaldo_Restauracion.mmd` |
| 19 | Seguridad y Fronteras de Confianza | [Ver PNG](../diagramas/png/19_Seguridad_Fronteras_Confianza.png) | `docs/diagramas/mermaid/19_Seguridad_Fronteras_Confianza.mmd` |
| 20 | Proceso Integral de Negocio | [Ver PNG](../diagramas/png/20_Proceso_Integral_Negocio.png) | `docs/diagramas/mermaid/20_Proceso_Integral_Negocio.mmd` |
