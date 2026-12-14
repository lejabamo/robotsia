# ROJO — STATUS

## Certificado
- **Dominio Core (V2):** Componentes `Solicitud` y `ExpedienteSIA`.
- **Evidencia:** 48/48 tests PASS bajo TDD, completamente aislados.
- **Commit:** `349e0e2 test(v2): certify Expediente domain with TDD`.

## Operativo
- **Infraestructura:** Stack Docker (`sia-app`, `sia-workers`, Redis).
- **Conectividad:** Enlace IMAP probado e ingesta superando latencias. Dependencias de Playwright para SECOP reconciliadas (`playwright-extra`, `stealth`).
- **Evidencia:** Reportes de validación TG-1B.3, TG-1B.6 y el diagnóstico IMAP TG-1B.11.
- **Commit:** `f90e2f2 fix(v1): declare SECOP browser dependencies`. (Y el cambio local en `email-service.js`).

## En progreso
- **Validación del Flujo de Trabajo Productivo (V1):** Tras resolver la estabilidad en infraestructura, queda por demostrar la integración directa del worker funcional de automatización hacia SECOP II y SIA Observa.

## Bloqueado
- **Ingesta de Correos (RobotSIA V1):** La heurística rígida y no-mantenible de `esSolicitudCertificado()` descarta silenciosamente los correos productivos, deteniendo el Pipeline T2.

## Deferred / Rabbit Holes
- **Reescritura del clasificador:** No se refactorizará el código de ingesta V1.
- **Procesamiento de múltiples contratistas:** V1 leía inicialmente solo de un remitente de desarrollo anonimizado (corregido en RC2/RC3 mediante correo agnóstico).
- **Tratamiento de adjuntos de correo:** V1 impone `adjuntos: []`, no se resolverá en esta fase.
- **Agentes / Extracción LLM Avanzada:** Se mantendrá en pausa hasta cerrar el Vertical Slice estructural.
- **UX del Dashboard:** Se difiere hasta demostrar funcionalidad pura del backend/automatización.

## Riesgos
- **Riesgo Operacional Crítico:** Todos los correos reales que llegan a SIA Educación y no cumplen con la sintaxis artificial heredada (incluyendo remitente) se quedan permanentemente `UNSEEN` atrapando la gestión sin notificar falla.

## Evidencia existente
- **Histórico de Discoveries:** `TG-1A` al `TG-1B.13` consolidados en `docs/architecture/discoveries/`.
- **Artefactos Locales:** Script `simular_solicitud.ps1` que revela que el sistema contaba con un *bypass* de API para pruebas manuales, lo que permite inyectar solicitudes evadiendo el cuello de botella del clasificador de correo.

---

## Objetivo Único (ROJO)
**Demostrar un Vertical Slice controlado de RobotSIA desde la entrada (vía inyección API) hasta el primer resultado de integración funcional externa (Descarga de Documentos desde SECOP II).**

*Flujo a demostrar:* `Inyección Solicitud (Golden Case 1731-2026)` → `Encolamiento BullMQ` → `Worker SECOP (Playwright)` → `Descarga de PDFs exitosa`.

## Criterio de Cierre ROJO
La fase ROJO se considerará cerrada cuando exista evidencia de que:
1. **Ejecución:** El worker `secop-download` puede arrancar, conectarse a SECOP II con credenciales reales, buscar el contrato 1731-2026 y descargar los documentos.
2. **Resultado y Evidencia:** Los archivos PDF del expediente deben existir físicamente en los volúmenes correspondientes (`/downloads` u otros) dentro del entorno Docker.
3. **Estado Git:** El código de V1 no sufrió reestructuraciones de lógica general (excepto mínimos estabilizadores controlados para Playwright), respetando el checkpoint `f90e2f2`.
4. **Reproducibilidad:** La ejecución pueda ser replicada inyectando exactamente el mismo JSON al entorno a través de la API, sin requerir interacción manual.

---

## Reglas de Gobernanza ROJO
- **NO** modificar Solicitud certificada (V2).
- **NO** modificar Expediente certificado salvo contradicción demostrada por evidencia funcional (V2).
- **NO** abrir nuevas épicas técnicas.
- **NO** introducir infraestructura nueva sin necesidad directa.
- **NO** modificar múltiples capas simultáneamente.
- **Cada cambio debe tener:** `DISCOVERY → CONTRACT → TEST → IMPLEMENTATION → EVIDENCE → COMMIT`.

---

## Próximo paso único
**PRÓXIMO PASO ROJO:**
Ejecutar la inyección del Golden Case 1731-2026 utilizando la vía comprobada de API `/api/solicitudes` (adaptando un payload en `simular_solicitud.ps1`) para desencadenar directamente el worker de Playwright (`secop-download`) y auditar su interacción operativa con SECOP II.
