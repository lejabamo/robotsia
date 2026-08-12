# TG-1B.5 — Reparación Controlada de Dependencias V1

## 1. HEAD Inicial
`f63fcb6 fix(v1): adjust IMAP TLS and query syntax for Mailpit compatibility` (con `349e0e2` intacto en el historial).

## 2. Dependencia Faltante y Evidencia Estática
Se determinó que el entorno V1 colapsaba en tiempo de ejecución por carecer de las librerías antibot. La evidencia se extrajo de `src/playwright/secop-download.js`:
```javascript
const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);
```

## 3. Cambios en `package.json` y `package-lock.json`
Se ejecutó `npm install playwright-extra puppeteer-extra-plugin-stealth --save` a nivel de workspace para delegar en npm la resolución de un árbol coherente y compatible con el `playwright` existente.
- **`package.json`**: Se añadieron `playwright-extra: ^4.3.6` y `puppeteer-extra-plugin-stealth: ^2.11.2` al bloque `dependencies`.
- **`package-lock.json`**: Se regeneró sincronizadamente incorporando las firmas y resoluciones transitivas correspondientes a estos dos módulos.

## 4. Resultado `npm ls`
La validación local de módulos demostró una resolución perfecta y sin duplicados en el árbol principal:
- `playwright-extra@4.3.6`
- `puppeteer-extra-plugin-stealth@2.11.2`
- `playwright@1.61.1` (deduped/compatible)

## 5. Resultado Tests V2
Tras la instalación de las dependencias de infraestructura, se ejecutó `npm run test:v2 -- --runInBand`.
- **Resultado:** PASS (12 suites, 48 tests, 0 FAIL). La incorporación de módulos externos no provocó interferencias ni rompió la lógica aislada del dominio certificado.

## 6. Resultado Docker Build y Estado de Contenedores
Se ejecutó exitosamente el rebuild destructivo (`docker compose up -d --build sia-app sia-workers`).
- **`sia-app`**: Recreado y en estado `Up (healthy)`.
- **`sia-workers`**: Recreado y en estado `Up`. La ausencia de Crash Loops demuestra que el punto de fallo previo (resolución de `playwright-extra` durante la lectura de módulos) fue solventado estructuralmente.

## 7. Prueba `SECOP_BROWSER_DEPS_OK`
Ejecutada internamente sobre el contenedor:
`docker exec sia-workers node -e "require('playwright-extra'); require('puppeteer-extra-plugin-stealth'); console.log('SECOP_BROWSER_DEPS_OK')"`
- **Salida obtenida:** `SECOP_BROWSER_DEPS_OK`. El runtime de Node resolvió nativamente las rutas hacia el `node_modules` instalado productivamente.

## 8. Restricciones Cumplidas
- **Golden Case:** No fue orquestado. No se inyectó ningún correo ni solicitud real.
- **Integridad V2:** Los dominios `Solicitud` y `ExpedienteSIA` en `src/v2/core/` permanecen inmutables (`git diff` arrojó vacío absoluto).

## 9. Riesgos Pendientes
El entorno V1 ahora es *reproducible*. Sin embargo, las librerías recién instaladas introducen nuevas versiones de Chromium embebidas por Playwright. Aunque esto estabiliza el inicio del worker, no podremos asegurar que la estructura DOM de SECOP II interactúe de idéntica forma hasta que ejecutemos el Golden Case en la siguiente fase.

---

# VEREDICTO
**A — Runtime V1 estabilizado.**
Los contenedores han sido reconciliados con el working tree, instalando las dependencias que el código invoca empíricamente. Todo está predispuesto, a nivel puramente infraestructural, para recibir tráfico.
