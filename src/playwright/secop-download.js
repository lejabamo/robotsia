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

// EXTRAER_DOC_CONTRACTUALES_ZIP_V1
const PizZip = require('pizzip');

const FILTROS_DOC_CONTRACTUALES_ZIP = [
  { clave: 'CDP', regex: /\bCDP\b|DISPONIBILIDAD\s+PRESUPUESTAL/i },
  { clave: 'CONSTANCIA_ESTUDIOS', regex: /(?:CONSTANCIA|CERTIFICADO)\s+(?:DE\s+)?ESTUDIOS?|DIPLOMA|ACTA\s+DE\s+GRADO|TITULO\s+PROFESIONAL/i },
  { clave: 'EXPERIENCIA_LABORAL', regex: /EXPERIENCIA\s+LABORAL|HOJA\s+DE\s+VIDA|CERTIFICACION(?:ES)?\s+LABORAL/i },
  { clave: 'CERTIFICADO_INEXISTENCIA', regex: /^(?!.*SOLICITUD).*INEXISTENCIA/i },
  { clave: 'ESTUDIOS_PREVIOS', regex: /ESTUDIOS?\s+PREVIOS?/i },
  { clave: 'IDONEIDAD', regex: /IDONEIDAD/i },
  { clave: 'OTROSI_MODIFICACION', regex: /OTRO\s*S[IÍ]|MODIFICACION|ADICION|PRORROGA/i },
  { clave: 'REGISTRO_PRESUPUESTAL', regex: /\bRP\b|REGISTRO\s+PRESUPUESTAL/i },
  { clave: 'CERTIFICADO_ARL', regex: /\bARL\b|RIESGOS\s+LABORALES/i },
  { clave: 'DESIGNACION_SUPERVISION', regex: /DESIGNACION.*SUPERVIS/i },
  { clave: 'CLAUSULADO', regex: /CLAUSULADO/i },
  { clave: 'COMPROBANTE_EGRESO', regex: /COMPROBANTE\s+DE\s+EGRESO|ORDEN\s+DE\s+PAGO/i }
];

function guardarUnicoPath(outputDir, nombreArchivo) {
  let destino = path.join(outputDir, nombreArchivo);
  let counter = 1;
  while (fs.existsSync(destino)) {
    const ext = path.extname(nombreArchivo);
    const base = path.basename(nombreArchivo, ext);
    destino = path.join(outputDir, `${base}_v${counter}${ext}`);
    counter++;
  }
  return destino;
}

const { execFileSync } = require('child_process');
const os = require('os');

function extraerPdfsDeArchivoComprimido(archivePath, outputDir, codigoContrato) {
  const extraidos = [];
  const tmpExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secop_rar_'));
  try {
    try {
      execFileSync('unar', ['-q', '-f', '-o', tmpExtractDir, archivePath], { timeout: 120000 });
    } catch (unarErr) {
      // unar puede salir con error si 1-2 archivos internos del RAR fallan, pero igual deja extraídos los demás PDFs válidos
    }
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__MACOSX') walk(full);
          continue;
        }
        if (entry.name.startsWith('._') || !entry.name.toLowerCase().endsWith('.pdf')) continue;
        const norm = entry.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
        const match = FILTROS_DOC_CONTRACTUALES_ZIP.find(f => f.regex.test(norm));
        if (!match) continue;
        const clave = match.clave;
        const destino = guardarUnicoPath(outputDir, `${codigoContrato}_S5_${clave}_${entry.name}`);
        const hdr = Buffer.alloc(5);
        const fdH = fs.openSync(full, 'r');
        try { fs.readSync(fdH, hdr, 0, 5, 0); } finally { fs.closeSync(fdH); }
        if (hdr.toString() !== '%PDF-') continue;
        fs.copyFileSync(full, destino);
        extraidos.push({ clave, nombre: path.basename(destino), tamano_bytes: fs.statSync(destino).size });
      }
    };
    walk(tmpExtractDir);
  } finally {
    try { fs.rmSync(tmpExtractDir, { recursive: true, force: true }); } catch (_e) {}
  }
  return extraidos;
}

function extraerPdfsRequeridosDeZip(zipPath, outputDir, codigoContrato) {
  const extraidos = [];
  const zip = new PizZip(fs.readFileSync(zipPath));
  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const baseName = path.basename(entryName);
    if (!baseName || baseName.startsWith('._') || entryName.includes('__MACOSX/')) continue;
    if (!baseName.toLowerCase().endsWith('.pdf')) continue;

    const normalizado = baseName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    const match = FILTROS_DOC_CONTRACTUALES_ZIP.find(f => f.regex.test(normalizado));
    if (!match) continue;
    const claveZip = match.clave;

    const destino = guardarUnicoPath(outputDir, `${codigoContrato}_S5_${claveZip}_${baseName}`);
    const buffer = entry.asNodeBuffer();
    fs.writeFileSync(destino, buffer);
    extraidos.push({
      clave: claveZip,
      nombre: path.basename(destino),
      tamano_bytes: buffer.length
    });
  }
  return extraidos;
}

require('dotenv').config();

const { conReintentos, esperar } = require('../utils/helpers');
const { evaluateSecopAccess, isRestrictedEnvironment } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('WF-02');
const SCREENSHOTS_DIR = path.join(__dirname, '../../screenshots');

async function detectarBloqueoAutenticacionSecop(page) {
  const resultado = await page.evaluate(() => {
    const visible = el => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0;
    };

    const texto = Array.from(
      document.querySelectorAll("div, span, p, label, h1, h2, h3")
    )
      .filter(visible)
      .map(el => (el.innerText || "").trim())
      .filter(t => t.length > 0 && t.length < 250)
      .join(" ")
      .toLowerCase();

    const desafio = Array.from(
      document.querySelectorAll(
        "iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], .g-recaptcha, .h-captcha, .cf-turnstile"
      )
    ).some(visible);

    const mfa = /introduzca el c[oó]digo de verificaci[oó]n|ingrese el c[oó]digo de verificaci[oó]n|c[oó]digo de autenticaci[oó]n|verificaci[oó]n en dos pasos|autenticaci[oó]n de dos factores/i.test(texto);

    const captcha = /resuelva el captcha|complete el captcha|verifique que es humano|marque la casilla no soy un robot/i.test(texto);

    const authFailed = /usuario o contrase[nñ]a incorrect|credenciales inv[aá]lidas|cuenta bloqueada|invalid username or password/i.test(texto);

    return { desafio, mfa, captcha, authFailed };
  });

  if (resultado.mfa || resultado.captcha) {
    return {
      tipo: "SECOP_MFA_OR_CAPTCHA_REQUIRED",
      detalle: "SECOP II requiere verificacion humana. No se intenta evadir el control."
    };
  }

  if (resultado.authFailed) {
    return {
      tipo: "SECOP_AUTH_FAILED",
      detalle: "SECOP II rechazo las credenciales o bloqueo la cuenta."
    };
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

  const archivosDescargados = [];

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
      const loginResponse = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
     const loginStatus = loginResponse ? loginResponse.status() : 0;

     if (loginStatus === 403) {
       throw new Error("SECOP_HTTP_403: SECOP II rechazo el acceso HTTP. Verificar autorizacion del servicio.");
     }

     if (loginStatus >= 400) {
       throw new Error(`SECOP_HTTP_ERROR: HTTP ${loginStatus} al acceder al formulario SECOP II`);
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

            const entrarBtn = page.locator('#btnButton1, #btnIngresar, input[value="Entrar"], input[title="Entrar"], button:has-text("Entrar"), a:has-text("Entrar")').first();
            if (await entrarBtn.count() > 0) {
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
      maxRetries: 1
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
      // ============================
      // Paso 3A: Descargar Documentos del contrato (Sección 5: Clausulado + ZIP filtrado)
      // ============================
      try {
        log.info("Navegando a la sección 5 'Documentos del contrato' (modo solo lectura)...");
        const stepDiv5 = workPage.locator('#stepDiv_5').first();
        if (await stepDiv5.count() > 0) {
          const resp5 = workPage.waitForResponse(r => r.url().includes('StepManagerGoToStep') && r.status() === 200, { timeout: 20000 }).catch(() => null);
          await stepDiv5.click({ force: true });
          const r5 = await resp5;
          await workPage.waitForTimeout(3000);
          const s5Class = await workPage.locator('#stepDiv_5').getAttribute('class').catch(() => '');
          log.info(`Sección 5 'Documentos del contrato' abierta (ajax=${Boolean(r5)}, class="${s5Class}").`);

          const framesS5 = [workPage, ...workPage.frames().filter(f => f !== workPage.mainFrame())];
          let descargadosS5 = 0;
          const vistosS5 = new Set();

          for (const frameS5 of framesS5) {
            const linksS5 = frameS5.locator('a, span[onclick], [id*="Download"], [onclick*="Download"], [onclick*="download"]');
            const totalLinksS5 = await linksS5.count().catch(() => 0);
            for (let i = 0; i < totalLinksS5; i++) {
              const link = linksS5.nth(i);
              const rawText = (
                (await link.innerText().catch(() => '')) ||
                (await link.textContent().catch(() => '')) ||
                (await link.getAttribute('title').catch(() => '')) ||
                ''
              ).replace(/\s+/g, ' ').trim();
              if (!rawText || /^\(?detalle\)?$/i.test(rawText)) continue;
              const normText = rawText.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
              const elIdS5 = (await link.getAttribute('id').catch(() => '')) || '';
              if (elIdS5.startsWith('lnkDownloadExecutionDocument_')) continue;
              if (/^(?:detalle|ver|eliminar|borrar|agregar|cargar|subir|volver|cancelar|cerrar|imprimir|guardar|buscar|siguiente|anterior)$/i.test(normText)) continue;
              const esZipContractual = /documentos?\s+(?:contractuales|del\s+proceso|precontractuales)|\.zip$/i.test(normText);
              const filtroS5 = FILTROS_DOC_CONTRACTUALES_ZIP.find(f => f.regex.test(normText));
              const esClausulado = /clausulado/i.test(normText);
              const esArchivoS5 = /\.(?:pdf|zip|rar|7z)$/i.test(normText);
              if (!esZipContractual && !esClausulado && !filtroS5 && !esArchivoS5) continue;
              if (!(await link.isVisible().catch(() => false))) continue;
              if (vistosS5.has(normText.toUpperCase())) continue;
              vistosS5.add(normText.toUpperCase());
              descargadosS5++;

            documentosEncontrados++;
            log.info(`Sección 5: descargando "${rawText}"...`);
            try {
              const dlPromise = workPage.waitForEvent('download', { timeout: 60000 });
              await link.click({ force: true });
              const dl = await dlPromise;
              const suggested = dl.suggestedFilename() || rawText;

              if (/\.(?:rar|7z)$/i.test(suggested) || /\.(?:rar|7z)$/i.test(normText)) {
                const tmpArch = guardarUnicoPath(outputDir, `_tmp_${codigoContrato}_${suggested}`);
                await dl.saveAs(tmpArch);
                try {
                  const extraidos = extraerPdfsDeArchivoComprimido(tmpArch, outputDir, codigoContrato);
                  log.info(`Sección 5 RAR/7z "${suggested}": ${extraidos.length} PDF(s) extraídos.`);
                  for (const item of extraidos) {
                    documentosDescargados++;
                    resultadosDescarga.push({ indice: `S5-${item.clave}`, nombre: item.nombre, tamano_bytes: item.tamano_bytes, exito: true, error: null });
                  }
                } finally {
                  try { fs.unlinkSync(tmpArch); } catch (_e) {}
                }
              } else if (suggested.toLowerCase().endsWith('.zip') || esZipContractual) {
                const tmpZip = guardarUnicoPath(outputDir, `_tmp_${codigoContrato}_${suggested}`);
                await dl.saveAs(tmpZip);
                try {
                  const extraidos = extraerPdfsRequeridosDeZip(tmpZip, outputDir, codigoContrato);
                  log.info(`Sección 5 ZIP "${suggested}": ${extraidos.length} PDF(s) requeridos extraídos.`);
                  for (const item of extraidos) {
                    documentosDescargados++;
                    resultadosDescarga.push({
                      indice: `S5-${item.clave}`,
                      nombre: item.nombre,
                      tamano_bytes: item.tamano_bytes,
                      exito: true,
                      error: null
                    });
                  }
                } finally {
                  try { fs.unlinkSync(tmpZip); } catch (_e) {}
                }
              } else {
                const claveS5 = filtroS5 ? filtroS5.clave : 'CLAUSULADO';
                const destPath = guardarUnicoPath(outputDir, `${codigoContrato}_S5_${claveS5}_${suggested}`);
                await dl.saveAs(destPath);
                const size = fs.statSync(destPath).size;
                documentosDescargados++;
                log.info(`Sección 5 Clausulado descargado: ${path.basename(destPath)} (${size} bytes)`);
                resultadosDescarga.push({
                  indice: 'S5-CLAUSULADO',
                  nombre: path.basename(destPath),
                  tamano_bytes: size,
                  exito: true,
                  error: null
                });
              }
            } catch (e5) {
              log.error(`Error descargando "${rawText}" en Sección 5: ${e5.message}`);
              documentosFallidos++;
              resultadosDescarga.push({
                indice: `S5-${i}`,
                nombre: rawText,
                tamano_bytes: 0,
                exito: false,
                error: e5.message
              });
            }
          }
          }
          if (descargadosS5 === 0) {
            log.warn("Sección 5 abierta pero no se hallaron enlaces de Clausulado/ZIP; guardando secop_s5_debug.html");
            try { fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'secop_s5_debug.html'), await workPage.content()); } catch (_e) {}
            const hits = await workPage.evaluate(() =>
              [...document.querySelectorAll('*')]
                .filter(el => el.children.length === 0 && /clausulado|contractuales|\.zip/i.test((el.textContent || '')))
                .slice(0, 10)
                .map(el => ({ tag: el.tagName, id: el.id, onclick: (el.getAttribute('onclick') || '').slice(0, 80), parentTag: el.parentElement?.tagName, parentId: el.parentElement?.id, text: (el.textContent || '').trim().slice(0, 80) }))
            ).catch(() => []);
            log.info("Diagnóstico DOM Sección 5: " + JSON.stringify(hits));
          }
        } else {
          log.warn("No se encontró #stepDiv_5 ('Documentos del contrato'). Continuando con Ejecución...");
        }
      } catch (err5) {
        log.warn("Advertencia en Sección 5 (Documentos del contrato): " + err5.message);
      }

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

      // ============================
      // PASO_3C_PLAN_DE_PAGOS: Descargar TODOS los documentos adjuntos en Detalle de Pago (Sección 7, sin depender del nombre)
      // ============================
      try {
        const invoiceLinks = workPage.locator('[id^="lnkInvoiceDetailLinkGen_"]');
        const totalPagos = await invoiceLinks.count().catch(() => 0);
        if (totalPagos > 0) {
          log.info(`Sección 7 Plan de Pagos: ${totalPagos} pago(s) encontrados. Inspeccionando Detalle del pago...`);
          const maxPagos = Math.min(totalPagos, 3);

          for (let pIdx = 0; pIdx < maxPagos; pIdx++) {
            const detLink = workPage.locator(`#lnkInvoiceDetailLinkGen_${pIdx}`).first();
            if (await detLink.count() === 0) continue;

            log.info(`Plan de Pagos: abriendo Detalle de Pago #${pIdx + 1}...`);
            await detLink.click({ force: true }).catch(() => {});

            // Esperar a que cargue el iframe #ContractInvoiceId_iframe y aparezca al menos un enlace "Descargar"
            const iframeLoc = workPage.locator('#ContractInvoiceId_iframe').first();
            await iframeLoc.waitFor({ state: 'visible', timeout: 15000 }).catch(() => null);
            await workPage.waitForTimeout(2500);

            const invFrame = workPage.frameLocator('#ContractInvoiceId_iframe');
            const dlBtns = invFrame.locator('a:has-text("Descargar"), a[title*="Descargar"], button:has-text("Descargar"), input[value*="Descargar"]');
            await dlBtns.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => null);

            const cnt = await dlBtns.count().catch(() => 0);
            log.info(`Plan de Pagos (Pago #${pIdx + 1}): ${cnt} enlace(s) "Descargar" encontrados en #ContractInvoiceId_iframe.`);

            let descargadosPago = 0;
            for (let j = 0; j < cnt; j++) {
              const btn = dlBtns.nth(j);
              const meta = await btn.evaluate(el => ({
                tag: el.tagName,
                id: el.id || '',
                txt: (el.innerText || el.value || '').trim().slice(0, 60),
                href: el.getAttribute('href') || '',
                onclick: (el.getAttribute('onclick') || '').slice(0, 260),
                visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
              })).catch(() => ({}));
              log.info(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}]: ${JSON.stringify(meta)}`);
              if (!meta.visible) continue;

              try {
                await btn.scrollIntoViewIfNeeded().catch(() => {});

                let savedPath = null;
                const rawFrameNow = workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /ContractInvoiceEdit/i.test(f.url()));
                const frameBaseUrl = rawFrameNow ? rawFrameNow.url() : workPage.url();
                const rowDocName = await invFrame.locator(`#spnSupplierDocumentNameValue_${j}`).innerText().catch(() => '');

                // Vía 0: resolver URL real en onclick uniendo ' + ' y descargar usando host/Referer del iframe (GET -> POST -> fetch interno)
                const cleanOnclick = (meta.onclick || '').replace(/'\s*\+\s*'/g, '').replace(/"\s*\+\s*"/g, '');
                const urlMatch0 = (cleanOnclick + ' ' + (meta.href || '')).match(/(?:https?:\/\/[^'"\s),]+|\/[A-Za-z0-9_\/-]*Download[^'"\s),]*)/i);
                if (urlMatch0) {
                  const targetUrl0 = urlMatch0[0].startsWith('http') ? urlMatch0[0] : new URL(urlMatch0[0], frameBaseUrl).toString();
                  log.info(`Plan de Pagos (Pago #${pIdx + 1}) descarga autenticada: ${targetUrl0.slice(0, 160)}`);
                  const reqHeaders = { Referer: frameBaseUrl, 'X-Requested-With': 'XMLHttpRequest' };

                  for (const method of ['get', 'post']) {
                    if (savedPath) break;
                    const resp0 = await workPage.context().request[method](targetUrl0, { headers: reqHeaders }).catch(() => null);
                    if (resp0) {
                      const st = resp0.status();
                      const ct = (resp0.headers()['content-type'] || '').toLowerCase();
                      const buf0 = await resp0.body().catch(() => Buffer.alloc(0));
                      log.info(`Plan de Pagos (Pago #${pIdx + 1}) ${method.toUpperCase()} status=${st} ct="${ct}" bytes=${buf0.length}`);
                      if (resp0.ok() && buf0.length > 500 && (ct.includes('pdf') || ct.includes('octet-stream') || buf0.slice(0, 4).toString() === '%PDF')) {
                        const cd0 = resp0.headers()['content-disposition'] || '';
                        const mFn0 = cd0.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                        const fallbackName = (rowDocName || '').trim() || `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`;
                        const orig0 = (mFn0 ? decodeURIComponent(mFn0[1].replace(/"/g, '')) : fallbackName).replace(/[<>:"/\\|?*]/g, '_');
                        const dest0 = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig0}`);
                        fs.writeFileSync(dest0, buf0);
                        savedPath = dest0;
                      }
                    }
                  }

                  // Ejecutar fetch dentro del propio iframe (y si SECOP II devuelve un HTML/script puente de ~198 bytes, seguir automáticamente la URL real del PDF)
                  if (!savedPath && rawFrameNow) {
                    const b64 = await rawFrameNow.evaluate(async (u) => {
                      const toB64 = (bytes) => {
                        let bin = '';
                        const chunk = 0x8000;
                        for (let k = 0; k < bytes.length; k += chunk) {
                          bin += String.fromCharCode.apply(null, bytes.subarray(k, k + chunk));
                        }
                        return btoa(bin);
                      };
                      try {
                        let r = await fetch(u, { credentials: 'include' });
                        let ab = await r.arrayBuffer();
                        let bytes = new Uint8Array(ab);
                        let ct = r.headers.get('content-type') || '';
                        let cd = r.headers.get('content-disposition') || '';
                        let snippet = '';
                        let nextUrl = '';

                        // Si devolvió HTML/JS pequeño (puente de descarga de SECOP II), extraer la URL real y descargarla
                        if (bytes.length > 0 && bytes.length < 4096 && !/pdf|octet-stream/i.test(ct)) {
                          snippet = new TextDecoder('utf-8').decode(bytes).replace(/\s+/g, ' ').trim();
                          const mUrl = snippet.match(/(?:https?:\/\/[^'"\s<>()]+|\/[A-Za-z0-9_\/-]+\?[^'"\s<>()]+)/i);
                          if (mUrl) {
                            nextUrl = mUrl[0].replace(/&amp;/g, '&');
                            const absNext = nextUrl.startsWith('http') ? nextUrl : new URL(nextUrl, window.location.href).toString();
                            r = await fetch(absNext, { credentials: 'include' });
                            ab = await r.arrayBuffer();
                            bytes = new Uint8Array(ab);
                            ct = r.headers.get('content-type') || '';
                            cd = r.headers.get('content-disposition') || '';
                          }
                        }

                        return {
                          status: r.status,
                          ct,
                          cd,
                          len: bytes.length,
                          snippet: snippet.slice(0, 350),
                          nextUrl: nextUrl.slice(0, 200),
                          b64: bytes.length > 500 ? toB64(bytes) : ''
                        };
                      } catch (e) {
                        return { error: e.message };
                      }
                    }, targetUrl0).catch(() => null);

                    if (b64 && !b64.error) {
                      log.info(`Plan de Pagos (Pago #${pIdx + 1}) iframe-fetch status=${b64.status} ct="${b64.ct}" bytes=${b64.len} next="${b64.nextUrl}" snippet="${b64.snippet}"`);
                      if (b64.len > 500 && b64.b64) {
                        const bufF = Buffer.from(b64.b64, 'base64');
                        if (bufF.slice(0, 4).toString() === '%PDF' || /pdf|octet-stream/i.test(b64.ct)) {
                          const mFnF = (b64.cd || '').match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                          const fallbackName = (rowDocName || '').trim() || `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`;
                          const origF = (mFnF ? decodeURIComponent(mFnF[1].replace(/"/g, '')) : fallbackName).replace(/[<>:"/\\|?*]/g, '_');
                          const destF = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${origF}`);
                          fs.writeFileSync(destF, bufF);
                          savedPath = destF;
                        }
                      }
                    }
                  }
                }

                // Vía 1 y 2 (fallback si no trajo URL directa en onclick): click + download/popup/response
                const dlPromise = savedPath ? Promise.resolve(null) : workPage.waitForEvent('download', { timeout: 15000 }).catch(() => null);
                const popupPromise = savedPath ? Promise.resolve(null) : workPage.context().waitForEvent('page', { timeout: 15000 }).catch(() => null);
                const pdfRespPromise = savedPath ? Promise.resolve(null) : workPage.waitForResponse(r => {
                  const ct = (r.headers()['content-type'] || '').toLowerCase();
                  const cd = (r.headers()['content-disposition'] || '').toLowerCase();
                  return r.status() === 200 && (ct.includes('pdf') || ct.includes('octet-stream') || cd.includes('attachment') || cd.includes('.pdf'));
                }, { timeout: 15000 }).catch(() => null);

                if (!savedPath) await btn.click({ timeout: 10000 });

                const race = savedPath ? null : await Promise.race([
                  dlPromise.then(v => v ? { kind: 'download', val: v } : null),
                  popupPromise.then(v => v ? { kind: 'popup', val: v } : null),
                  pdfRespPromise.then(v => v ? { kind: 'response', val: v } : null)
                ]);

                if (!savedPath && race && race.kind === 'download') {
                  const dl = race.val;
                  const orig = (dl.suggestedFilename() || `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`).replace(/[<>:"/\\|?*]/g, '_');
                  const dest = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig}`);
                  await dl.saveAs(dest);
                  savedPath = dest;
                } else if (race && race.kind === 'popup') {
                  const pop = race.val;
                  const popDl = await pop.waitForEvent('download', { timeout: 12000 }).catch(() => null);
                  if (popDl) {
                    const orig = (popDl.suggestedFilename() || `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`).replace(/[<>:"/\\|?*]/g, '_');
                    const dest = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig}`);
                    await popDl.saveAs(dest);
                    savedPath = dest;
                  } else {
                    await pop.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => null);
                    const popUrl = pop.url();
                    if (popUrl && !popUrl.startsWith('about:')) {
                      const resp = await workPage.context().request.get(popUrl).catch(() => null);
                      if (resp && resp.ok()) {
                        const buf = await resp.body();
                        if (buf.length > 500) {
                          const cd = resp.headers()['content-disposition'] || '';
                          const mFn = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                          const orig = (mFn ? decodeURIComponent(mFn[1].replace(/"/g, '')) : `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`).replace(/[<>:"/\\|?*]/g, '_');
                          const dest = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig}`);
                          fs.writeFileSync(dest, buf);
                          savedPath = dest;
                        }
                      }
                    }
                  }
                  await pop.close().catch(() => {});
                } else if (race && race.kind === 'response') {
                  const resp = race.val;
                  const buf = await resp.body().catch(() => null);
                  if (buf && buf.length > 500) {
                    const cd = resp.headers()['content-disposition'] || '';
                    const mFn = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                    const orig = (mFn ? decodeURIComponent(mFn[1].replace(/"/g, '')) : `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`).replace(/[<>:"/\\|?*]/g, '_');
                    const dest = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig}`);
                    fs.writeFileSync(dest, buf);
                    savedPath = dest;
                  }
                }

                // Vía 3 (respaldo): si onclick/href trae una URL de descarga directa, bajarla con las cookies de sesión
                if (!savedPath) {
                  const urlMatch = (meta.onclick + ' ' + meta.href).match(/(?:https?:\/\/[^'"\s)]+|\/[A-Za-z0-9_\/-]*Download[^'"\s)]*)/i);
                  if (urlMatch) {
                    const targetUrl = urlMatch[0].startsWith('http') ? urlMatch[0] : new URL(urlMatch[0], workPage.url()).toString();
                    log.info(`Plan de Pagos (Pago #${pIdx + 1}) respaldo HTTP directo: ${targetUrl.slice(0, 140)}`);
                    const resp = await workPage.context().request.get(targetUrl).catch(() => null);
                    if (resp && resp.ok()) {
                      const buf = await resp.body();
                      if (buf.length > 500 && buf.slice(0, 4).toString() === '%PDF') {
                        const cd = resp.headers()['content-disposition'] || '';
                        const mFn = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                        const orig = (mFn ? decodeURIComponent(mFn[1].replace(/"/g, '')) : `Pago_${pIdx + 1}_Doc_${j + 1}.pdf`).replace(/[<>:"/\\|?*]/g, '_');
                        const dest = guardarUnicoPath(outputDir, `${codigoContrato}_PAGO${pIdx + 1}_${orig}`);
                        fs.writeFileSync(dest, buf);
                        savedPath = dest;
                      }
                    }
                  }
                }

                if (savedPath && fs.existsSync(savedPath)) {
                  const sz = fs.statSync(savedPath).size;
                  if (sz > 500) {
                    const pdfHeader = fs.readFileSync(savedPath).subarray(0, 5).toString();

                    if (pdfHeader === "%PDF-") {
                      archivosDescargados.push({
                        nombre: path.basename(savedPath),
                        ruta: savedPath,
                        tamano: sz,
                        seccion: "PLAN_DE_PAGOS"
                      });
                      descargadosPago++;
                      documentosDescargados++;
                    log.info(`Plan de Pagos (Pago #${pIdx + 1}) descargado: ${path.basename(savedPath)} (${sz} bytes)`);
                    } else {
                      log.warn("Plan de Pagos: archivo sin firma PDF valida");
                    }
                    
                  }
                } else {
                  log.warn(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] no produjo PDF tras 3 vías.`);
                }
              } catch (dlErr) {
                log.warn(`Plan de Pagos (Pago #${pIdx + 1}) enlace[${j}] error: ${dlErr.message}`);
              }
            }

            // Si no descargó nada en este pago, guardar el HTML del iframe para diagnóstico inmediato
            if (descargadosPago === 0) {
              const rawFrame = workPage.frames().find(f => f.name() === 'ContractInvoiceId_iframe' || /Invoice/i.test(f.url()));
              if (rawFrame) {
                const fHtml = await rawFrame.content().catch(() => '');
                if (fHtml) {
                  fs.writeFileSync(path.join(process.env.SCREENSHOTS_PATH || '/app/screenshots', 'secop_pago_iframe.html'), fHtml);
                  log.warn(`Plan de Pagos: guardado diagnóstico en /app/screenshots/secop_pago_iframe.html (${fHtml.length} bytes).`);
                }
              }
            }

            // Cerrar modal de detalle de pago
            const closeBtn = workPage.locator('#ContractInvoiceId_close, .ui-dialog-titlebar-close, button[title="Close"], button[title="Cerrar"]').first();
            if (await closeBtn.count().catch(() => 0) > 0) {
              await closeBtn.click({ force: true }).catch(() => {});
            } else {
              await workPage.keyboard.press('Escape').catch(() => {});
            }
            await workPage.waitForTimeout(1000);
          }
        }
      } catch (pagoErr) {
        log.warn(`Advertencia en Plan de Pagos (Sección 7): ${pagoErr.message}`);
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
