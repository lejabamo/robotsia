/**
 * ============================================
 * WF-04: Carga Automatizada en SIA Observa
 * ============================================
 * Script Playwright que realiza:
 * 1. Login en SIA Observa
 * 2. Búsqueda del contrato
 * 3. Carga de los 4 documentos en "Documentos de Legalidad Anexados"
 * 4. Captura de evidencia (screenshots)
 *
 * USO: node sia-upload.js --contrato "2025-OPS-015" --archivos "./downloads"
 */

const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const { conReintentos, esperar } = require('../utils/helpers');
const { evaluateSiaAccess } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('WF-04');
const SCREENSHOTS_DIR = path.join(__dirname, '../../screenshots');

// Mapeo de documentos SIA Observa y selectores configurables para calibración institucional
const DEFAULT_SIA_SELECTORS = Object.freeze({
  userInput: 'input[type="text"], input[name*="user"], input[name*="User"], #UserName, #usuario',
  passInput: 'input[type="password"], input[name*="pass"], input[name*="Pass"], #Password, #clave',
  loginBtn: 'button[type="submit"], input[type="submit"], .btn-login, #btnIngresar',
  menuContratos: 'a:has-text("Buscar"), a:has-text("Contratos"), #menuContratos',
  inputContrato: 'input[name="codigoContrato"], input[placeholder*="contrato"], #txtContrato',
  btnConsultar: 'button:has-text("Consultar"), input[value*="Consultar"], #btnConsultar',
  lupa: '.lupa, .btn-detalle, a[title*="Ver"], img[alt*="Ver"]',
  seccionDocumentos: 'a:has-text("Documentos de Legalidad"), a:has-text("Anexar"), #tabDocumentos',
  tablaAnexos: 'table tbody tr, .grid-anexos tr',
  btnAnexar: 'button:has-text("Anexar"), a:has-text("Anexar documentos"), #btnAnexar',
  selectEtapa: 'select[name="etapa"], #selectEtapa',
  selectFase: 'select[name="fase"], #selectFase',
  selectDocumento: 'select[name="tipoDocumento"], #selectDocumento',
  inputArchivo: 'input[type="file"], #fileInput',
  btnInsertar: 'button:has-text("Insertar"), input[value*="Insertar"], #btnInsertar'
});

function getSiaSelectors() {
  if (!process.env.SIA_SELECTORS_OVERRIDE) return DEFAULT_SIA_SELECTORS;
  try {
    const custom = JSON.parse(process.env.SIA_SELECTORS_OVERRIDE);
    return { ...DEFAULT_SIA_SELECTORS, ...custom };
  } catch (_) {
    return DEFAULT_SIA_SELECTORS;
  }
}

async function leerAnexosExistentesSia(page, selectors) {
  try {
    const rows = await page.$$eval(selectors.tablaAnexos, trs =>
      trs.map(tr => (tr.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    );
    return rows;
  } catch (_) {
    return [];
  }
}

const DOCUMENTOS_SIA = [
  {
    nombre: 'informe_supervisor',
    tipoSIA: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR)',
    descripcion: 'Informe de supervisión'
  },
  {
    nombre: 'informe_contratista',
    tipoSIA: 'INFORMES POR PARTE DEL CONTRATISTA',
    descripcion: 'Informe del contratista'
  },
  {
    nombre: 'comprobante_egreso',
    tipoSIA: 'PAGOS REALIZADOS (AGR)',
    descripcion: 'Comprobante de egreso'
  },
  {
    nombre: 'factura',
    tipoSIA: 'FACTURAS O CUENTAS DE COBRO(AGR)',
    descripcion: 'Informe del contratista (factura)'
  }
];

/**
 * Carga documentos en SIA Observa para un contrato dado.
 *
 * @param {string} codigoContrato - Código del contrato
 * @param {Object} archivos - Objeto con rutas de los archivos a cargar
 * @param {Object} options - Opciones adicionales
 * @returns {Promise<Object>} Resultado de la carga
 */
async function cargarDocumentosSIA(codigoContrato, archivos, options = {}) {
  const dryRunRequested = options.dryRun === true || process.env.SIA_DRY_RUN !== 'false';
  const siaAccess = evaluateSiaAccess({ requireRealUpload: !dryRunRequested });

  if (!siaAccess.allowed || process.env.SIMULATION_MODE === 'true') {
    const code = !siaAccess.allowed ? siaAccess.code : 'SIMULATION_MODE';
    log.warn(`🚫 Acceso a SIA Observa bloqueado (${code}) para contrato ${codigoContrato}`);
    throw new Error(`Integración SIA Observa bloqueada (${code})`);
  }

  // Doble guardia Fail-Closed: JAMÁS ejecutar carga remota si SIA_DRY_RUN está activo
  const navigationOnly = options.mode === 'navigation_only';
  const effectiveDryRun = navigationOnly || dryRunRequested || siaAccess.dryRun !== false;
  const SIA_URL = process.env.SIA_URL || 'https://www.siaobserva.auditoria.gov.co/';
  const SIA_USER = process.env.SIA_USER || '';
  const SIA_PASSWORD = process.env.SIA_PASSWORD || '';
  const SIA_ENTITY_NAME = (process.env.SIA_ENTITY_NAME || '').trim();
  const selectors = getSiaSelectors();
  if (!SIA_USER || !SIA_PASSWORD) {
    throw new Error('SIA_CREDENTIALS_MISSING: Configure SIA_USER y SIA_PASSWORD en el entorno');
  }

  const { headless = true, timeout = 60000 } = options;

  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const modoOperacion = navigationOnly
    ? 'navigation_only'
    : (effectiveDryRun ? 'DRY_RUN' : 'authorized_real_upload');
  log.info(`Iniciando flujo SIA Observa (${modoOperacion}) para contrato: ${codigoContrato}`, { contrato: codigoContrato, modoOperacion });

  let escrituraRemotaIniciada = false;

  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 }
  });

  const page = await context.newPage();
  page.setDefaultTimeout(timeout);

  const resultados = {};

  try {
    // ============================
    // Paso 1: Login en SIA Observa
    // ============================
    await conReintentos(async () => {
      log.info('Paso 1: Navegando a SIA Observa...');
      await page.goto(SIA_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

      // Buscar formulario de login (Selectores comunes SIA)
      const userInputLocator = await page.waitForSelector('input[type="text"], input[name*="user"], input[name*="User"], #UserName, #usuario', { timeout: 15000 });
      await userInputLocator.fill(SIA_USER);

      const passInputLocator = await page.$('input[type="password"], input[name*="pass"], input[name*="Pass"], #Password, #clave');
      if (passInputLocator) await passInputLocator.fill(SIA_PASSWORD);

      // Enviar formulario
      const loginBtn = await page.$('button[type="submit"], input[type="submit"], .btn-login, #btnIngresar');
      if (loginBtn) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => log.warn("Timeout waiting for nav after login")),
          loginBtn.click()
        ]);
      } else {
        await passInputLocator.press('Enter');
      }

      // No esperar waitForNavigation de nuevo acá, ya se esperó en Promise.all o es SPA
      log.info('Login exitoso en SIA Observa');
    }, {
      operacion: 'Login SIA Observa',
      maxRetries: 3
    });

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `sia_login_${codigoContrato}.png`)
    });

    // ============================
    // Paso 2: Buscar contrato
    // ============================
    await conReintentos(async () => {
      log.info(`Paso 2: Buscando contrato ${codigoContrato}...`);

      // Navegar a la sección "Buscar - Contratos"
      // NOTA: Ajustar selectores según interfaz real
      const menuContratos = await page.waitForSelector(
        'a:has-text("Buscar"), a:has-text("Contratos"), #menuContratos',
        { timeout: 15000 }
      );
      await menuContratos.click();
      await esperar(2000);

      // Ingresar código de contrato
      const inputContrato = await page.waitForSelector(
        'input[name="codigoContrato"], input[placeholder*="contrato"], #txtContrato',
        { timeout: 10000 }
      );
      await inputContrato.fill(codigoContrato);

      // Botón "Consultar contratos que cumplan parámetros"
      const btnConsultar = await page.waitForSelector(
        'button:has-text("Consultar"), input[value*="Consultar"], #btnConsultar',
        { timeout: 10000 }
      );
      await btnConsultar.click();
      await esperar(3000);

      // Hacer clic en la lupa del resultado
      const lupa = await page.waitForSelector(
        '.lupa, .btn-detalle, a[title*="Ver"], img[alt*="Ver"]',
        { timeout: 10000 }
      );
      await lupa.click();
      await esperar(2000);

      // Aceptar mensaje emergente (si existe)
      try {
        const dialogHandler = page.on('dialog', async dialog => {
          await dialog.accept();
        });
        await page.waitForTimeout(1000);
      } catch (e) {
        // No hay diálogo, continuar
      }

      log.info('Contrato encontrado y abierto');
    }, {
      operacion: 'Buscar contrato SIA Observa',
      maxRetries: 3
    });

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `sia_contrato_${codigoContrato}.png`),
      fullPage: true
    });

    // ============================
    // Paso 3: Navegar a "Documentos de Legalidad Anexados"
    // ============================
    log.info('Paso 3: Navegando a Documentos de Legalidad Anexados...');

    const seccionDocumentos = await page.waitForSelector(
      'a:has-text("Documentos de Legalidad"), a:has-text("Anexar"), #tabDocumentos',
      { timeout: 15000 }
    );
    await seccionDocumentos.click();
    await esperar(2000);

    // ============================
    // Paso 3b: Selección de contexto autorizado (si SIA_ENTITY_NAME está configurado)
    //          y verificación previa del destino (prevención de duplicados remotos)
    // ============================
    if (SIA_ENTITY_NAME) {
      try {
        const entityEl = await page.$(`a:has-text("${SIA_ENTITY_NAME}"), option:has-text("${SIA_ENTITY_NAME}"), button:has-text("${SIA_ENTITY_NAME}")`);
        if (entityEl) {
          await entityEl.click().catch(() => {});
          await esperar(1000);
        }
      } catch (_) {
        // Si el perfil ya está en la entidad correcta, continuar sin fallo
      }
    }

    const anexosPrevios = await leerAnexosExistentesSia(page, selectors);
    log.info(`Verificación previa en SIA Observa: ${anexosPrevios.length} anexo(s) ya visibles en el destino.`);

    // ============================
    // Paso 4: Cargar cada documento (PROHIBIDO en SIA_DRY_RUN=true o navigation_only)
    // ============================
    if (effectiveDryRun) {
      log.warn(`🛡️ Modo ${modoOperacion} activo: navegación y verificación previa completadas para ${codigoContrato}; se omiten TODAS las operaciones de carga/modificación remota.`);
      const dryShot = `sia_dry_run_${codigoContrato}.png`;
      await page.screenshot({
        path: path.join(SCREENSHOTS_DIR, dryShot),
        fullPage: true
      });
      const evidenciaFile = path.join(SCREENSHOTS_DIR, `sia_evidencia_${codigoContrato}_${Date.now()}.json`);
      fs.writeFileSync(evidenciaFile, JSON.stringify({
        modoOperacion,
        codigoContrato,
        numeroCuenta: options.numeroCuenta ?? null,
        anexosPreviosCount: anexosPrevios.length,
        screenshots: [dryShot],
        fecha: new Date().toISOString()
      }, null, 2));
      return {
        exito: false,
        dryRun: true,
        navegacionSoloLectura: navigationOnly,
        navegacionExitosa: true,
        anexosPreviosCount: anexosPrevios.length,
        documentosCargados: 0,
        totalDocumentos: DOCUMENTOS_SIA.length,
        detalle: {},
        screenshots: [dryShot],
        evidenciaPath: evidenciaFile
      };
    }

    const uploadGate = evaluateSiaAccess({ requireRealUpload: true });
    if (!uploadGate.allowed) {
      throw new Error(`SIA_REAL_UPLOAD_BLOCKED:${uploadGate.code}`);
    }

    for (const docConfig of DOCUMENTOS_SIA) {
      log.info(`Paso 4: Preparando carga de ${docConfig.descripcion}...`);

      const archivoKey = docConfig.nombre;
      const rutaArchivo = archivos[archivoKey];

      if (!rutaArchivo || !fs.existsSync(rutaArchivo)) {
        log.warn(`Archivo no encontrado para ${docConfig.descripcion}: ${rutaArchivo}`);
        resultados[docConfig.nombre] = { exito: false, error: 'Archivo no encontrado' };
        continue;
      }

      const nombreBaseArchivo = path.basename(rutaArchivo);
      const yaExisteEnDestino = anexosPrevios.some(rowText =>
        rowText.toUpperCase().includes(nombreBaseArchivo.toUpperCase())
      );
      if (yaExisteEnDestino) {
        log.warn(`⚠️ Prevención de duplicado remoto: "${nombreBaseArchivo}" ya figura en anexos de SIA Observa.`);
        resultados[docConfig.nombre] = {
          exito: true,
          omitidoDuplicadoRemoto: true,
          tipo: docConfig.tipoSIA,
          archivo: nombreBaseArchivo
        };
        continue;
      }

      try {
        // Preparar formulario antes de disparar escritura (sin reintentar el click mutante)
        const btnAnexar = await page.waitForSelector(selectors.btnAnexar, { timeout: 10000 });
        await btnAnexar.click();
        await esperar(1500);

        const selectEtapa = await page.waitForSelector(selectors.selectEtapa, { timeout: 10000 });
        await selectEtapa.selectOption({ label: 'Contractual' });
        await esperar(500);

        const selectFase = await page.waitForSelector(selectors.selectFase, { timeout: 10000 });
        await selectFase.selectOption({ label: 'En ejecución' });
        await esperar(500);

        const selectDocumento = await page.waitForSelector(selectors.selectDocumento, { timeout: 10000 });
        await selectDocumento.selectOption({ label: docConfig.tipoSIA });
        await esperar(500);

        const inputArchivo = await page.waitForSelector(selectors.inputArchivo, { timeout: 10000 });
        await inputArchivo.setInputFiles(rutaArchivo);
        await esperar(1000);

        const btnInsertar = await page.waitForSelector(selectors.btnInsertar, { timeout: 10000 });
        // Punto de no-retorno: a partir de aquí jamás reintentar ciegamente
        escrituraRemotaIniciada = true;
        await btnInsertar.click();
        await esperar(3000);

        const shotName = `sia_carga_${codigoContrato}_${docConfig.nombre}.png`;
        await page.screenshot({
          path: path.join(SCREENSHOTS_DIR, shotName),
          fullPage: true
        });

        resultados[docConfig.nombre] = {
          exito: true,
          tipo: docConfig.tipoSIA,
          archivo: nombreBaseArchivo,
          screenshot: shotName
        };
        log.info(`${docConfig.descripcion} cargado exitosamente`);
      } catch (error) {
        log.error(`Error cargando ${docConfig.descripcion}: ${error.message}`);
        await page.screenshot({
          path: path.join(SCREENSHOTS_DIR, `sia_error_${codigoContrato}_${docConfig.nombre}.png`),
          fullPage: true
        }).catch(() => {});

        if (escrituraRemotaIniciada) {
          const ambErr = new Error(`SIA_UPLOAD_OUTCOME_AMBIGUOUS: fallo durante escritura de ${docConfig.descripcion}: ${error.message}`);
          ambErr.outcomeAmbiguous = true;
          ambErr.code = 'SIA_UPLOAD_OUTCOME_AMBIGUOUS';
          throw ambErr;
        }
        resultados[docConfig.nombre] = { exito: false, error: error.message };
      }
    }

    // ============================
    // Paso 5: Verificación posterior y registro de evidencias
    // ============================
    const anexosPosteriores = await leerAnexosExistentesSia(page, selectors);
    const verificacionPosteriorOk = anexosPosteriores.length >= anexosPrevios.length;
    const exitosos = Object.values(resultados).filter(r => r.exito).length;
    log.info(`Carga completada: ${exitosos}/${DOCUMENTOS_SIA.length} documentos exitosos (anexos previos=${anexosPrevios.length}, posteriores=${anexosPosteriores.length})`);

    const finalShot = `sia_final_${codigoContrato}.png`;
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, finalShot),
      fullPage: true
    });

    const evidenciaFile = path.join(SCREENSHOTS_DIR, `sia_evidencia_${codigoContrato}_${Date.now()}.json`);
    fs.writeFileSync(evidenciaFile, JSON.stringify({
      modoOperacion,
      codigoContrato,
      numeroCuenta: options.numeroCuenta ?? null,
      anexosPreviosCount: anexosPrevios.length,
      anexosPosterioresCount: anexosPosteriores.length,
      verificacionPosteriorOk,
      documentosCargados: exitosos,
      totalDocumentos: DOCUMENTOS_SIA.length,
      detalle: resultados,
      fecha: new Date().toISOString()
    }, null, 2));

    return {
      exito: exitosos === DOCUMENTOS_SIA.length,
      documentosCargados: exitosos,
      totalDocumentos: DOCUMENTOS_SIA.length,
      verificacionPosteriorOk,
      anexosPreviosCount: anexosPrevios.length,
      anexosPosterioresCount: anexosPosteriores.length,
      detalle: resultados,
      evidenciaPath: evidenciaFile,
      screenshots: [
        ...Object.values(resultados).filter(r => r.screenshot).map(r => r.screenshot),
        finalShot
      ]
    };

  } catch (error) {
    log.error(`Error fatal en carga SIA Observa: ${error.message}`);

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `sia_error_fatal_${codigoContrato}_${Date.now()}.png`),
      fullPage: true
    }).catch(() => {});

    if (escrituraRemotaIniciada && !error.outcomeAmbiguous) {
      error.outcomeAmbiguous = true;
      error.code = error.code || 'SIA_UPLOAD_OUTCOME_AMBIGUOUS';
    }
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
  const archivosIdx = args.indexOf('--archivos');

  if (contratoIdx === -1) {
    console.error('Uso: node sia-upload.js --contrato "CODIGO" --archivos "./downloads"');
    process.exit(1);
  }

  const contrato = args[contratoIdx + 1];
  const dir = archivosIdx !== -1 ? args[archivosIdx + 1] : './downloads';

  // Construir objeto de archivos
  const archivos = {
    informe_supervisor: path.join(dir, `${contrato}_Supervisor.pdf`),
    informe_contratista: path.join(dir, `${contrato}_Contratista.pdf`),
    comprobante_egreso: path.join(dir, `${contrato}_Pago.pdf`),
    factura: path.join(dir, `${contrato}_Contratista.pdf`) // Mismo archivo
  };

  cargarDocumentosSIA(contrato, archivos, { headless: true })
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

module.exports = { cargarDocumentosSIA };
