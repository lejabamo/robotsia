# Seguridad de la Información y Controles Agénticos

Referencia de controles operacionales y [Checklist de Seguridad](../descargas/excel/Checklists_Despliegue_Seguridad_Operador.xlsx).  
*Nota: el documento detallado de auditoría y matriz de riesgos internos (`RS-DOC-07`) se entrega por canal privado institucional y se excluye del portal público.*

## Fronteras de confianza

![Seguridad y Fronteras de Confianza](../diagramas/png/19_Seguridad_Fronteras_Confianza.png)

## Controles implementados en RC3

- **Control de acceso (RBAC):** roles diferenciados `admin`, `engineer` y `operator` validados en backend (`JWT` + `bcryptjs` + `express-rate-limit` + `helmet`).
- **Seguridad agéntica (White-Box First):** todo texto extraído de un PDF se trata como entrada no confiable (`DocumentTextSanitizer`), separando texto original de texto normalizado y rechazando instrucciones maliciosas (*prompt injection* directa, indirecta y ofuscada).
- **Aislamiento de red:** `sia-redis` y `sia-workers` operan exclusivamente en la red `backend` sin exposición de puertos al host; `sia-app` publica HTTP únicamente sobre `127.0.0.1` detrás de proxy TLS institucional.
- **Protección de archivos:** validación contra *path traversal*, aislamiento de carpetas por solicitud/contrato/cuenta, verificación SHA-256 antes de consumir archivos y visor PDF 100 % local sin CDN.
- **Gestión de usuarios RBAC (evidencia sintética):**

![Gestión de usuarios RBAC](../assets/04_Admin_Usuarios_y_Roles_RBAC.png)
