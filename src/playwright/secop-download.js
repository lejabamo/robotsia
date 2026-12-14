/**
 * ============================================
 * WF-02: Descarga Automatizada desde SECOP II
 * ============================================
 * Script Playwright que realiza:
 * 1. Login en SECOP II
 * 2. Búsqueda del contrato por código
 * 3. Descarga de los 4 documentos requeridos
 *
 * USO: node secop-download.js --contrato "2025-OPS-015" --output "./downloads"
 */

const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const { conReintentos, esperar } = require('../utils/helpers');
const { evaluateSecopAccess, isRestrictedEnvironment } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('WF-02');
const SCREENSHOTS_DIR = path.join(__dirname, '../../screenshots');

async function detectarBloqueoAutenticacionSecop(page) {
  const bodyText = (await page.evaluate(() => document.body?.innerText || '').catch(() => '')).toLowerCase();
  const hasCaptcha = await page.locator('iframe[src*="recaptcha"], iframe[src*="turnstile"], iframe[src*="hcaptcha"], .g-recaptcha, #captcha').count().catch(() => 0);
  if (hasCaptcha > 0 || /captcha|no soy un robot|verifique que es humano|c[oó]digo de verificaci[oó]n|autenticaci[oó]n en dos pasos|doble factor|mfa|otp/i.test(bodyText)) {
    return { tipo: 'SECOP_MFA_OR_CAPTCHA_REQUIRED', detalle: 'SECOP II solicitó verificación MFA o CAPTCHA. No se intenta evadir el control.' };
  }
  if (/usuario o contrase[nñ]a incorrect|credenciales inv[aá]lidas|cuenta bloqueada|acceso denegado|invalid username or password/i.test(bodyText)) {
    return { tipo: 'SECOP_AUTH_FAILED', detalle: 'Fallo de autenticación en SECOP II (usuario/contraseña rechazados o cuenta bloqueada).' };
  }
  return null;
}

/**
 * Descarga los documentos requeridos desde SECOP II.
 *
 * @param {string} codigoContrato - Código del contrato a buscar
 * @param {string} outputDir - Directorio donde guardar los PDFs
 * @param {Object} options - Opciones adicionales
 * @param {boolean} options.headless - Ejecutar en modo headless (default: true)
 * @param {number} options.timeout - Timeout en ms para operaciones (default: 60000)
 * @returns {Promise<Object>} Rutas de los archivos descargados
 */
async function descargarDocumentosSecop(codigoContrato, outputDir, options = {}) {
  const secopAccess = evaluateSecopAccess();
  if (!secopAccess.allowed || process.env.SIMULATION_MODE === 'true') {
    const code = !secopAccess.allowed ? secopAccess.code : 'SIMULATION_MODE';
    log.warn(`🚫 Conexión externa a SECOP II bloqueada (${code}) para contrato ${codigoContrato}`);
    throw new Error(`Integración externa SECOP II bloqueada (${code})`);
  }

  const SECOP_URL = process.env.SECOP_URL || 'https://community.secop.gov.co/STS/Users/Login/Index';
  const SECOP_USER = process.env.SECOP_USER || '';
  const SECOP_PASSWORD = process.env.SECOP_PASSWORD || '';
  const SECOP_ENTITY_NAME = (process.env.SECOP_ENTITY_NAME || 'GOBERNACIÓN DEL CAUCA').trim();
  const SECOP_PROFILE_LABEL = (process.env.SECOP_PROFILE_LABEL || '').trim();
  if (!SECOP_USER || !SECOP_PASSWORD) {
    throw new Error('SECOP_CREDENTIALS_MISSING: Configure SECOP_USER y SECOP_PASSWORD en el entorno antes de conectar a SECOP II');
  }

  const defaultTimeout = parseInt(process.env.SECOP_TIMEOUT_MS || '60000', 10) || 60000;
  const defaultHeadless = process.env.SECOP_HEADLESS !== 'false';
  const { headless = defaultHeadless, timeout = defaultTimeout } = options;

  // Crear directorios si no existen
  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  log.info(`Iniciando descarga para contrato: ${codigoContrato}`, { contrato: codigoContrato });

  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 720 }
  });

  const page = await context.newPage();
  let workPage = page;
  page.on('response', response => {
    const url = response.url();
    if (response.status() >= 400 || url.includes('Search') || url.includes('Login') || url.includes('CompanySelectedIndexChanged') || url.includes('ChooseInformation')) {
      log.info(`[NETWORK] ${response.request().method()} ${url} - Status: ${response.status()}`);
    }
  });

  page.setDefaultTimeout(timeout);

  const archivosDescargados = {};

  try {
    // ============================
    // Paso 0: Preparar directorio aislado (sin reutilización por los 4 nombres legados en preprod)
    // ============================
    fs.mkdirSync(outputDir, { recursive: true });
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

    // En preproducción/producción está deshabilitada la reutilización automática por los 4 nombres legados.
    if (!isRestrictedEnvironment() && process.env.SECOP_LEGACY_CACHE === 'true') {
      const legacyFiles = ['Supervisor.pdf', 'Contratista.pdf', 'Pago.pdf', 'Contrato.pdf'];
      const faltantes = legacyFiles.filter(f => !fs.existsSync(path.join(outputDir, `${codigoContrato}_${f}`)));
      if (faltantes.length === 0) {
        log.info(`Caché legado explícito habilitado: documentos presentes para ${codigoContrato}.`);
        return {
          exito: true,
          descargasExitosas: legacyFiles.length,
          totalDocumentos: legacyFiles.length,
          rutaBase: outputDir,
          screenshots: []
        };
      }
    }

    // ============================
    // Paso 1: Login en SECOP II (solo lectura, entidad y perfil parametrizados)
    // ============================
    await conReintentos(async () => {
      log.info('Paso 1: Navegando a Login SECOP II...');
      const loginUrl = SECOP_URL.includes('Login/Index') ? SECOP_URL : 'https://community.secop.gov.co/STS/Users/Login/Index';
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

      const preBlock = await detectarBloqueoAutenticacionSecop(page);
      if (preBlock) {
        throw new Error(`${preBlock.tipo}: ${preBlock.detalle}`);
      }

      // Buscar e interactuar con el formulario de login (Selectores oficiales SECOP II)
      try {
        await page.waitForSelector('#txtUserName', { state: 'attached', timeout: 15000 });
      } catch (_selErr) {
        throw new Error('SECOP_SELECTOR_NOT_FOUND: No se encontró el selector de usuario (#txtUserName) en la pantalla de login');
      }

      const userInput = await page.$('#txtUserName');
      await userInput.fill(SECOP_USER, { force: true });

      const passInput = await page.$('#txtPassword');
      if (!passInput) {
        throw new Error('SECOP_SELECTOR_NOT_FOUND: No se encontró el selector de contraseña (#txtPassword)');
      }
      await passInput.fill(SECOP_PASSWORD, { force: true });

      // Enviar formulario
      const loginBtn = await page.$('#btnIngresar');
      if (loginBtn) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => log.warn('Timeout waiting for nav after login (might be SPA)')),
          loginBtn.click()
        ]);
      } else {
        await passInput.press('Enter');
      }

      await page.waitForTimeout(1500);
      const postBlock = await detectarBloqueoAutenticacionSecop(page);
      if (postBlock) {
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `secop_auth_blocked_${Date.now()}.png`), fullPage: true }).catch(() => null);
        throw new Error(`${postBlock.tipo}: ${postBlock.detalle}`);
      }

      // Verificar login o pantalla intermedia de selección de entidad/perfil (sin nombres personales quemados)
      const postLoginSelectors = [
        '.home-dashboard',
        '#UserNameSpan',
        ':has-text("Seleccionar la Entidad Estatal")',
        '#divEntitySelection',
        '#quickSearchGlobal'
      ];
      if (SECOP_PROFILE_LABEL) {
        postLoginSelectors.push(`:has-text("${SECOP_PROFILE_LABEL.replace(/"/g, '')}")`);
      }

      try {
        await page.waitForSelector(postLoginSelectors.join(', '), { state: 'visible', timeout: 30000 });
      } catch (err) {
        const blockCheck = await detectarBloqueoAutenticacionSecop(page);
        if (blockCheck) {
          throw new Error(`${blockCheck.tipo}: ${blockCheck.detalle}`);
        }
        log.warn('No se detectó confirmación visual de login SECOP II, guardando diagnóstico...');
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `debug_login_timeout_${Date.now()}.png`), fullPage: true }).catch(() => null);
        throw new Error(`SECOP_AUTH_OR_SELECTOR_TIMEOUT: ${err.message}`);
      }

      // Selección parametrizada de perfil/entidad (SECOP_PROFILE_LABEL opcional + SECOP_ENTITY_NAME)
      try {
        await page.waitForTimeout(1500);
        const entityNormalized = SECOP_ENTITY_NAME.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

        if (SECOP_PROFILE_LABEL) {
          const profileLocator = page.getByText(SECOP_PROFILE_LABEL, { exact: false }).first();
          if (await profileLocator.count() > 0) {
            log.info(`Perfil SECOP configurado detectado ("${SECOP_PROFILE_LABEL}"), abriendo selector de entidad...`);
            await profileLocator.click({ force: true });
            await page.waitForTimeout(1500);

            const entityLink = page.getByText(SECOP_ENTITY_NAME, { exact: false }).first();
            if (await entityLink.count() > 0) {
              log.info(`Seleccionando entidad configurada "${SECOP_ENTITY_NAME}"...`);
              await Promise.all([
                page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null),
                entityLink.click({ force: true })
              ]);
            }
          }
        }

        // Selección estándar por <select> de Entidad Estatal (cuando el perfil muestra selector desplegable)
        const entitySelects = await page.$$('select');
        let optionFound = false;
        for (const select of entitySelects) {
          const optionsList = await select.$$eval('option', opts => opts.map(o => ({ value: o.value, text: o.textContent || '' })));
          const matchOpt = optionsList.find(o => {
            const norm = o.text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
            return norm.includes(entityNormalized);
          });
          if (matchOpt) {
            await select.selectOption(matchOpt.value);
            optionFound = true;
            log.info(`Entidad "${SECOP_ENTITY_NAME}" seleccionada en <select>. Esperando actualización AJAX...`);
            await page.waitForResponse(resp => resp.url().includes('CompanySelectedIndexChanged') && resp.status() === 200, { timeout: 15000 }).catch(() => log.warn('Timeout esperando CompanySelectedIndexChanged'));
            await page.waitForTimeout(1500);

            const entrarBtn = await page.$('#btnButton1, input[value="Entrar"], input[title="Entrar"], button:has-text("Entrar")');
            if (entrarBtn) {
              await Promise.all([
                page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null),
                entrarBtn.click({ force: true })
              ]);
            }
            break;
          }
        }

        if (!optionFound) {
          log.info(`Sin selector desplegable adicional para entidad "${SECOP_ENTITY_NAME}" (cuenta ya posicionada en contexto activo).`);
        }
      } catch (err) {
        log.warn(`Advertencia durante selección de entidad SECOP II: ${err.message}`);
      }

      log.info('Login y contexto SECOP II preparados correctamente (solo lectura).');
    }, {
      operacion: 'Login SECOP II',
      maxRetries: 2
    });

    // Captura de evidencia post-login
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_login_${codigoContrato}.png`),
      fullPage: false
    });

    // ============================
    // Paso 2: Buscar contrato
    // ============================
    await conReintentos(async () => {
      try {
        log.info(`Paso 2: Buscando contrato ${codigoContrato}... URL actual: ${page.url()}`);

        // Usar la barra de búsqueda global del header
        const searchInput = await page.waitForSelector('#quickSearchGlobal', { state: 'attached', timeout: 15000 });
        await searchInput.fill(codigoContrato, { force: true });
        
        // Take screenshot before searching
        await page.screenshot({ path: require('path').join(SCREENSHOTS_DIR, `secop_search_before_${Date.now()}.png`) });
        
        await searchInput.press('Enter', { force: true });

        // Esperar la lista de resultados
        await page.waitForTimeout(5000);
        
        // Take screenshot of search results
        await page.screenshot({ path: require('path').join(SCREENSHOTS_DIR, `secop_search_results_${Date.now()}.png`) });
        require('fs').writeFileSync(require('path').join(SCREENSHOTS_DIR, `secop_search_results_${Date.now()}.html`), await page.content());

        // --- INYECCION INGENIERIA DE NAVEGACION ---
        log.info("--- INICIANDO DIAGNÓSTICO DE NAVEGACIÓN ---");
        const diagInfo = { url_antes: page.url(), title_antes: await page.title() };
        
        const detalleLink = page.locator(`tr:has-text("${codigoContrato}") a[title="Detalle"], tr:has-text("${codigoContrato}") a:has-text("Detalle")`).first();
        
        if (await detalleLink.count() === 0) {
            log.error(`SECOP_CONTRACT_NOT_FOUND: No se encontró el enlace Detalle para el contrato ${codigoContrato}`);
            throw new Error(`SECOP_CONTRACT_NOT_FOUND: No se encontró el enlace Detalle en SECOP II para el contrato ${codigoContrato}`);
        }
        
        diagInfo.href = await detalleLink.getAttribute('href');
        log.info("Enlace 'Detalle' encontrado. href: " + diagInfo.href);
        
        const popupPromise = page.waitForEvent('popup', { timeout: 15000 }).catch(() => null);
        const mainNavPromise = page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 15000}).catch(() => null);
        
        await detalleLink.click();
        log.info("Clic ejecutado. Esperando...");
        
        const results = await Promise.all([popupPromise, mainNavPromise]);
        await page.waitForTimeout(5000); 
        
        let activePage = results[0] || page;
        workPage = activePage;
        
        diagInfo.url_despues = activePage.url();
        diagInfo.title_despues = await activePage.title();
        diagInfo.tipo_nav = results[0] ? "NUEVA_PESTANA" : (results[1] !== null ? "MAIN_FRAME" : "SIN_NAVEGACION_DETECTADA");
        diagInfo.iframes_despues = activePage.frames().length;
        
        require('fs').writeFileSync(require('path').join(SCREENSHOTS_DIR, 'nav_diagnostico.json'), JSON.stringify(diagInfo, null, 2));
        await activePage.screenshot({ path: require('path').join(SCREENSHOTS_DIR, 'nav_despues.png'), fullPage: true });
        require('fs').writeFileSync(require('path').join(SCREENSHOTS_DIR, 'nav_despues.html'), await activePage.content());
        
        log.info("DIAGNOSTICO FINALIZADO: " + JSON.stringify(diagInfo, null, 2));
        
      } catch (err) {
        log.warn("Falla en Paso 2. URL actual: " + page.url() + " | Error: " + err.message); await page.screenshot({ path: require('path').join(SCREENSHOTS_DIR, 'debug_falla_paso2_url.png'), fullPage: true });
        throw err;
      }
    }, {
      operacion: 'Buscar contrato SECOP II',
      maxRetries: 3
    });

    // Captura de evidencia post-búsqueda
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_contrato_${codigoContrato}.png`),
      fullPage: true
    });

    // ============================
    // Paso 3: Descargar documentos de Ejecución
    // ============================
    const resultadosDescarga = [];
    let documentosEncontrados = 0;
    let documentosDescargados = 0;
    let documentosFallidos = 0;

    try {
      log.info("Navegando a la sección 'Ejecución del contrato' (modo solo lectura)...");
      const stepDiv7 = workPage.locator('#stepDiv_7');
      const navPromise = workPage.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null);
      
      await stepDiv7.click({ force: true });
      await navPromise;
      await workPage.waitForTimeout(5000); // Esperar que el panel y las tablas existan
      log.info("Sección de Ejecución del contrato abierta.");
      
      // Buscar únicamente enlaces de descarga de solo lectura (lnkDownloadExecutionDocument_)
      const downloadLinks = workPage.locator('[id^="lnkDownloadExecutionDocument_"]');
      const count = await downloadLinks.count();
      documentosEncontrados = count;
      log.info(`Se encontraron ${count} documentos para descargar.`);
      
      for (let i = 0; i < count; i++) {
        const link = downloadLinks.nth(i);
        const index = i;
        let nombre_archivo = null;
        let tamano = 0;
        let errorMsg = null;
        
        log.info(`Intentando descargar documento ${index}...`);
        try {
          // Promise para el evento de descarga
          const downloadPromise = workPage.waitForEvent('download', { timeout: 30000 });
          await link.click({ force: true });
          const download = await downloadPromise;
          
          if (download) {
            let suggested = download.suggestedFilename();
            if (!suggested || suggested === 'download') {
                suggested = `Documento_${index}.pdf`;
            }
            nombre_archivo = `${codigoContrato}_Doc${index}_${suggested}`;
            
            let downloadPath = require('path').join(outputDir, nombre_archivo);
            let counter = 1;
            while (require('fs').existsSync(downloadPath)) {
                const ext = require('path').extname(nombre_archivo);
                const base = require('path').basename(nombre_archivo, ext);
                downloadPath = require('path').join(outputDir, `${base}_v${counter}${ext}`);
                counter++;
            }
            nombre_archivo = require('path').basename(downloadPath);
            
            await download.saveAs(downloadPath);
            const stats = require('fs').statSync(downloadPath);
            tamano = stats.size;
            documentosDescargados++;
            log.info(`Documento ${index} descargado exitosamente: ${nombre_archivo} (${tamano} bytes)`);
          } else {
             throw new Error("No se detectó evento de descarga");
          }
        } catch (e) {
          log.error(`Error descargando documento ${index}: ${e.message}`);
          errorMsg = e.message;
          documentosFallidos++;
        }
        
        resultadosDescarga.push({
           indice: index,
           nombre: nombre_archivo || 'Desconocido',
           tamano_bytes: tamano,
           exito: errorMsg === null,
           error: errorMsg
        });
      }
    } catch (err) {
      log.warn("Falla en Paso 3: " + err.message);
      await page.screenshot({ path: require('path').join(SCREENSHOTS_DIR, `debug_falla_paso3_${Date.now()}.png`), fullPage: true });
      throw err;
    }

    // ============================
    // Paso 4: Verificación final
    // ============================
    log.info(`Descarga completada. Resumen: Encontrados: ${documentosEncontrados}, Descargados: ${documentosDescargados}, Fallidos: ${documentosFallidos}`);

    if (documentosFallidos > 0) {
      const fallidos = resultadosDescarga.filter(d => !d.exito).map(d => `Doc ${d.indice}: ${d.error}`).join('; ');
      log.warn(`Documentos con error: ${fallidos}`);
    }

    return {
      exito: documentosDescargados >= 4 || (documentosDescargados > 0 && documentosFallidos === 0),
      resultados: resultadosDescarga,
      descargasExitosas: documentosDescargados,
      totalDocumentos: documentosEncontrados,
      encontrados: documentosEncontrados,
      descargados: documentosDescargados,
      fallidos: documentosFallidos
    };

  } catch (error) {
    log.error(`Error fatal en descarga SECOP II: ${error.message}`);

    // Captura de pantalla del error
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `secop_error_${codigoContrato}_${Date.now()}.png`),
      fullPage: true
    });

    throw error;
  } finally {
    await browser.close();
    log.info('Navegador cerrado');
  }
}

// --- Ejecución directa desde CLI ---
if (require.main === module) {
  const args = process.argv.slice(2);
  const contratoIdx = args.indexOf('--contrato');
  const outputIdx = args.indexOf('--output');

  if (contratoIdx === -1) {
    console.error('Uso: node secop-download.js --contrato "CODIGO" [--output "./downloads"]');
    process.exit(1);
  }

  const contrato = args[contratoIdx + 1];
  const output = outputIdx !== -1 ? args[outputIdx + 1] : './downloads';

  descargarDocumentosSecop(contrato, output, { headless: true })
    .then(result => {
      console.log('\n=== Resultado ===');
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.exito ? 0 : 1);
    })
    .catch(err => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}

module.exports = { descargarDocumentosSecop };
