# Configuración y Variables de Entorno

RobotSIA RC3 se configura exclusivamente mediante variables externas definidas en `.env.preprod` (plantilla versionada: `.env.preprod.example`, con **86 variables**). No se requiere modificar código fuente para configurar credenciales, entidad SECOP, buzón institucional, OCR o puertos.

Catálogo completo descargable: [Matriz_Variables_Entorno.xlsx](../descargas/excel/Matriz_Variables_Entorno.xlsx).

## Interruptores de control operacional (Fail-Closed)

| Variable | Valor por defecto | Precedencia / Efecto |
|---|---|---|
| `BLOCK_EXTERNAL_INTEGRATIONS` | `true` | **Interruptor maestro de emergencia.** Cuando es `true`, bloquea toda operación externa aunque los interruptores individuales estén activos. |
| `ENABLE_EMAIL_IMAP` | `false` | Habilita lectura controlada del buzón institucional. |
| `ENABLE_EMAIL_SMTP` | `false` | Habilita envío de respuestas aprobadas (restringido por `ALLOWED_EMAIL_RECIPIENTS` en preproducción). |
| `ENABLE_SECOP_INTEGRATION` | `false` | Habilita descarga de solo lectura desde SECOP II. |
| `ENABLE_SIA_INTEGRATION` | `false` | Habilita navegación/calibración contra SIA Observa. |
| `ENABLE_SIA_UPLOAD` | `false` | Habilita escritura/carga real en SIA Observa (requiere además `SIA_DRY_RUN=false` y autorización humana). |
| `SIA_DRY_RUN` | `true` | Mantiene SIA Observa en simulación segura sin escritura remota. |
| `OCR_ENABLED` | `true` | Habilita el motor local Tesseract (`spa`) dentro del contenedor `sia-workers`. |
| `LLM_ENABLED` | `false` | Debe permanecer en `false` para garantizar operación 100 % White-Box local. |

## Reglas obligatorias de configuración

1. Nunca reutilice la base de datos ni los volúmenes entre entornos de pruebas y operación.
2. Nunca almacene `.env.preprod` ni secretos en Git ni en copias compartidas sin cifrar.
3. Active una sola integración a la vez siguiendo la secuencia del [Plan de Estabilización](../transferencia/plan-estabilizacion.md).
