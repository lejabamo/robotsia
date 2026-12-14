# Respaldo, Restauración y Contingencia

Documento completo: [RS-DOC-08 — Manual de Respaldo, Restauración y Contingencia](../descargas/word/RS-DOC-08_Respaldo_Restauracion_Contingencia.docx).

![Flujo de Respaldo y Restauración](../diagramas/png/18_Respaldo_Restauracion.png)

!!! danger "Hallazgo bloqueante SAF-04 B-2 (Asignado al Ingeniero 2)"
    En el baseline RC3 (`a54e035`), `scripts/backup.ps1` y `scripts/backup.sh` respaldan SQLite y PDFs, pero **omiten `/storage/certificados/` y `certificados_preprod.xlsx`**, y no incluyen un script `restore` automatizado que elimine archivos `-wal` / `-shm` residuales antes de levantar la base restaurada. Corregir `B-2` y validar `FIX-B2-01` es obligatorio antes de producción.

## Activos críticos que debe cubrir cada respaldo

1. Base de datos SQLite (`sia_preprod.db`, capturada de forma consistente tras detener workers o mediante `.backup`).
2. Repositorio de documentos PDF originales y derivados OCR (`/storage/documentos/`).
3. Certificados Word generados y libro Excel de control (`/storage/certificados/` y `certificados_preprod.xlsx`).
4. Plantillas institucionales personalizadas (`/templates/`) y manifiesto `SHA256SUMS`.
5. Configuración `.env.preprod` respaldada por separado en bóveda cifrada (nunca junto a copias sin cifrar ni en Git).
