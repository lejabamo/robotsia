# Plantilla de Reporte de Incidencias — RobotSIA 2.1 RC2 (PREPROD)

Copie y diligencie esta ficha por cada incidencia encontrada durante las pruebas de despliegue e integración. **No incluya contraseñas, tokens ni datos personales sensibles.**

---

- **Fecha y hora (America/Bogota):** `AAAA-MM-DD HH:MM`
- **Responsable / Ingeniero:** `<Nombre>`
- **Versión instalada (de `VERSION.json` o `/api/health`):** `2.1.0-rc2-preprod` · Commit: `<hash>`
- **Sistema operativo / Docker:** `<Linux/Windows · docker version>`
- **Caso de prueba asociado:** `DEPLOY-01 | SECOP-01 | DOC-01 | MAIL-01 | MAIL-02 | MAIL-03 | SIA-01`
- **Severidad:** `Bloqueante | Alta | Media | Baja`

## 1. Estado de integraciones al ocurrir el fallo
*(Pegar salida de `diagnostico` — bloque `integraciones`, sin credenciales)*

## 2. Pasos para reproducir
1. ...
2. ...
3. ...

## 3. Resultado esperado vs. Resultado obtenido
- **Esperado:** ...
- **Obtenido:** ...

## 4. Código de error / Evidencia técnica (anonimizada)
- **Código o mensaje exacto:** `...`
- **Extracto de logs (`preprod-app` / `preprod-workers`):**
  ```text
  (pegar únicamente líneas relevantes, sin contraseñas ni tokens)
  ```
- **Capturas adjuntas (si aplica):** `...`

## 5. Observaciones de portal externo (si aplica a SECOP-01 / MAIL-01 / SIA-01)
- ¿Solicitó MFA / CAPTCHA / OAuth2? `Sí / No`
- ¿Cambió algún selector o pantalla intermedia? `Describir brevemente`
