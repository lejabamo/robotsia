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
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const pdfParse = require('pdf-parse');
require('dotenv').config();

const execFileAsync = promisify(execFile);

const { conReintentos, esperar } = require('../utils/helpers');
const { evaluateSiaAccess } = require('../config/integration-controls');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('WF-04');
const SCREENSHOTS_DIR = path.join(__dirname, '../../screenshots');

// Mapeo de documentos SIA Observa y selectores configurables para calibración institucional
const DEFAULT_SIA_SELECTORS = Object.freeze({
  userInput: '#ctl00_contentMain_txtEmailLogin, input[name="ctl00$contentMain$txtEmailLogin"]',
  passInput: '#ctl00_contentMain_txtPass, input[name="ctl00$contentMain$txtPass"]',
  loginBtn: '#ctl00_contentMain_btnLogin, input[name="ctl00$contentMain$btnLogin"]',
  btnContinuarModal: 'button:has-text("Continuar")',
  logoutLink: 'a[href="logout.aspx"]',
  urlConsultarContratos: 'cto_base_buscar.aspx',
  inputContrato: '#ctl00_contentMain_txtCodigoContrato, input[name="ctl00$contentMain$txtCodigoContrato"]',
  btnConsultar: '#ctl00_contentMain_btnConsultarSel, input[name="ctl00$contentMain$btnConsultarSel"]',
  tablaResultadosFilas: '#tblResultadosBusqueda > tbody > tr',
  lupa: 'button[onclick*="cto_resumen.aspx"], a[href*="cto_resumen.aspx"]',
  resumenObjeto: '#ctl00_contentMain_spanObjetoCto',
  resumenValor: '#ctl00_contentMain_spanValorCto',
  resumenCodigo: '#ctl00_contentMain_spanCodigoCto',
  resumenModalidad: '#ctl00_contentMain_spanModalidad',
  resumenProcedimiento: '#ctl00_contentMain_spanProcedimiento',
  resumenTipoContrato: '#ctl00_contentMain_spanTipoCto',
  resumenFechaSuscripcion: '#ctl00_contentMain_spanFechaSuscripcionCto',
  resumenFechaInicio: '#ctl00_contentMain_spanFechaInicioCto',
  resumenFechaFinalizacion: '#ctl00_contentMain_spanFechaFinalizacionCto',
  resumenFechaFinalizacionAmpliada: '#ctl00_contentMain_txtFechaTerminoCtoAmplia',
  resumenPlazo: '#ctl00_contentMain_spanPlazoCto',
  resumenAnioSuscripcion: '#ctl00_contentMain_spanVigencia',
  resumenDiasSuspension: '#ctl00_contentMain_spanDiasSUS',
  resumenAnticipo: '#ctl00_contentMain_spanAnticipo',
  resumenEstado: '#ctl00_contentMain_badgeREN',
  seccionDocumentos: 'a:has-text("Documentos de Legalidad"), a:has-text("Anexar"), #tabDocumentos',
  btnAnexarDocumentosResumen: '#ctl00_contentMain_btnControlL, input[name="ctl00$contentMain$btnControlL"], input[value*="Anexar Documentos"], button:has-text("Anexar Documentos")',
  tablaAnexos: 'table tbody tr, .grid-anexos tr',
  btnAnexar: '#ctl00_contentMain_btnControlL, button:has-text("Anexar"), a:has-text("Anexar documentos"), #btnAnexar',
  selectEtapa: '#ctl00_contentMain_cmbProcesoFase, select[name="ctl00$contentMain$cmbProcesoFase"]',
  selectFase: '#ctl00_contentMain_cmbNovedades, select[name="ctl00$contentMain$cmbNovedades"]',
  selectDocumento: '#ctl00_contentMain_cmbDocumentosCtlLegal, select[name="ctl00$contentMain$cmbDocumentosCtlLegal"]',
  inputArchivo: '#ctl00_contentMain_txtUploadFileR, input[name="ctl00$contentMain$txtUploadFileR"], input[type="file"]',
  btnInsertar: '#ctl00_contentMain_btnUploadFileR, input[name="ctl00$contentMain$btnUploadFileR"], input[value*="Insertar Anexo"]',
  modalOkBtn: 'button:has-text("OK"), input[value="OK"], button:has-text("Aceptar"), .swal2-confirm, .bootbox-accept'
});

function normalizarCodigoContratoSia(codigo) {
  return String(codigo || '').replace(/\s+/g, ' ').trim().toUpperCase();
}

function parsearValorNumericoSia(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return null;
  const cleaned = txt.replace(/[^\d.-]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parsearMonedaColombiana(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return null;
  let cleaned = txt.replace(/[$\s]/g, '').replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    const parts = cleaned.split(',');
    if (parts[parts.length - 1].length <= 2) {
      cleaned = cleaned.replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '');
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parsearValorResumenSia(rawValor) {
  const textoOriginal = String(rawValor || '').replace(/\s+/g, ' ').trim();
  const mInit = textoOriginal.match(/Valor\s+Inicial:\s*([^\s+]+(?:\s*[^\s+]+)?)(?=\s*\+|$)/i);
  const mAdic = textoOriginal.match(/Adiciones:\s*([^\s=]+)(?=\s*=|$)/i);
  const mVig = textoOriginal.match(/Valor\s+Vigente:\s*([^\s]+)$/i);

  const valorInicialTexto = mInit ? mInit[1].trim() : null;
  const adicionesTexto = mAdic ? mAdic[1].trim() : null;
  const valorVigenteTexto = mVig ? mVig[1].trim() : null;

  return {
    textoOriginal,
    valorInicialTexto,
    valorInicialNumerico: parsearMonedaColombiana(valorInicialTexto),
    adicionesTexto,
    adicionesNumerico: parsearMonedaColombiana(adicionesTexto),
    valorVigenteTexto,
    valorVigenteNumerico: parsearMonedaColombiana(valorVigenteTexto)
  };
}

function normalizarFechaSia(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return null;
  let m = txt.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (m) {
    const [, y, mo, d] = m;
    return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  m = txt.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (m) {
    const [, d, mo, y] = m;
    return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return null;
}

async function extraerInformacionBasicaResumenSia(page, selectors = DEFAULT_SIA_SELECTORS) {
  await page.locator(`${selectors.resumenCodigo || '#ctl00_contentMain_spanCodigoCto'}, ${selectors.resumenObjeto || '#ctl00_contentMain_spanObjetoCto'}`).first().waitFor({ state: 'visible', timeout: 15000 });

  const raw = await page.evaluate((sel) => {
    const getText = (selector) => {
      if (!selector) return '';
      const el = document.querySelector(selector);
      return el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
    };
    return {
      objeto: getText(sel.resumenObjeto),
      valorRaw: getText(sel.resumenValor),
      nombreOCodigo: getText(sel.resumenCodigo),
      modalidadSeleccion: getText(sel.resumenModalidad),
      procedimientoCausal: getText(sel.resumenProcedimiento),
      tipoContrato: getText(sel.resumenTipoContrato),
      fechaSuscripcion: getText(sel.resumenFechaSuscripcion),
      fechaActaInicio: getText(sel.resumenFechaInicio),
      fechaFinalizacion: getText(sel.resumenFechaFinalizacion),
      fechaFinalizacionAmpliada: getText(sel.resumenFechaFinalizacionAmpliada),
      plazoEjecucion: getText(sel.resumenPlazo),
      anioSuscripcion: getText(sel.resumenAnioSuscripcion),
      diasSuspension: getText(sel.resumenDiasSuspension),
      anticipo: getText(sel.resumenAnticipo),
      estadoContrato: getText(sel.resumenEstado)
    };
  }, selectors);

  return {
    objeto: raw.objeto,
    valor: parsearValorResumenSia(raw.valorRaw),
    nombreOCodigo: raw.nombreOCodigo,
    fechaSuscripcion: raw.fechaSuscripcion,
    fechaSuscripcionIso: normalizarFechaSia(raw.fechaSuscripcion),
    fechaFinalizacion: raw.fechaFinalizacion,
    fechaFinalizacionIso: normalizarFechaSia(raw.fechaFinalizacion),
    fechaFinalizacionAmpliada: raw.fechaFinalizacionAmpliada || null,
    fechaFinalizacionAmpliadaIso: normalizarFechaSia(raw.fechaFinalizacionAmpliada),
    fechaActaInicio: raw.fechaActaInicio,
    fechaActaInicioIso: normalizarFechaSia(raw.fechaActaInicio),
    anioSuscripcion: raw.anioSuscripcion,
    plazoEjecucion: raw.plazoEjecucion,
    modalidadSeleccion: raw.modalidadSeleccion,
    procedimientoCausal: raw.procedimientoCausal,
    tipoContrato: raw.tipoContrato,
    diasSuspension: raw.diasSuspension,
    anticipo: raw.anticipo,
    estadoContrato: raw.estadoContrato
  };
}

function parsearFilaResultadoSia(rowData = {}) {
  const celdas = Array.isArray(rowData.celdas) ? rowData.celdas : [];
  const detalleRaw = `${rowData.detalleOnclick || ''} ${rowData.detalleHref || ''}`.trim();
  const idcMatch = detalleRaw.match(/cto_resumen\.aspx\?idc=(\d+)/i);
  const siaIdc = idcMatch ? idcMatch[1] : null;
  const baseUrl = rowData.baseUrl || 'https://siaobserva.auditoria.gov.co/';
  let detalleUrl = null;
  if (siaIdc) {
    try {
      detalleUrl = new URL(`cto_resumen.aspx?idc=${siaIdc}`, baseUrl).toString();
    } catch (_) {
      detalleUrl = `https://siaobserva.auditoria.gov.co/cto_resumen.aspx?idc=${siaIdc}`;
    }
  }

  return {
    codigoContrato: (celdas[0] || '').trim(),
    objeto: (celdas[1] || '').trim(),
    valorInicial: (celdas[2] || '').trim(),
    valorInicialNumerico: parsearValorNumericoSia(celdas[3]),
    tiempoEjecucion: (celdas[4] || '').trim(),
    identificacionContratista: (rowData.contratistaId || '').trim() || null,
    contratista: (rowData.contratistaNombre || celdas[5] || '').trim(),
    modalidadSeleccion: (celdas[6] || '').trim(),
    procedimientoCausal: (celdas[7] || '').trim(),
    fechaRegistro: (celdas[8] || '').trim(),
    fechaActaInicio: (celdas[9] || '').trim(),
    siaIdc,
    detalleUrl
  };
}

function evaluarResultadosBusquedaSia(codigoBuscado, filasRaw = []) {
  const objetivo = normalizarCodigoContratoSia(codigoBuscado);
  const emptyRegex = /ning[uú]n\s+registro\s+encontrado|no\s+se\s+encontraron|no\s+data\s+available/i;

  const filasValidas = (Array.isArray(filasRaw) ? filasRaw : []).filter(row => {
    const celdas = Array.isArray(row?.celdas) ? row.celdas : [];
    const texto = celdas.join(' ').trim();
    if (!texto || emptyRegex.test(texto)) return false;
    return celdas.length >= 6;
  });

  const registros = filasValidas.map(parsearFilaResultadoSia);
  const exactMatch = objetivo
    ? registros.find(r => normalizarCodigoContratoSia(r.codigoContrato) === objetivo) || null
    : null;

  return {
    existe: Boolean(exactMatch),
    coincidenciaExacta: Boolean(exactMatch),
    codigoBuscado: String(codigoBuscado || '').trim(),
    totalEncontrados: registros.length,
    contrato: exactMatch,
    registros
  };
}

async function iniciarSesionSia(page, { siaUrl, siaUser, siaPassword, selectors }) {
  log.info('Paso 1: Navegando a SIA Observa...');
  await page.goto(siaUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

  const userInputLocator = page.locator(selectors.userInput).first();
  await userInputLocator.waitFor({ state: 'visible', timeout: 15000 });
  await userInputLocator.fill(siaUser);

  const passInputLocator = page.locator(selectors.passInput).first();
  await passInputLocator.waitFor({ state: 'visible', timeout: 10000 });
  await passInputLocator.fill(siaPassword);

  const loginBtn = page.locator(selectors.loginBtn).first();
  if ((await loginBtn.count().catch(() => 0)) > 0) {
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => log.warn('Timeout waiting for nav after login')),
      loginBtn.click()
    ]);
  } else {
    await passInputLocator.press('Enter');
  }

  await page.waitForTimeout(1500);
  const logoutVisible = await page.locator(selectors.logoutLink || 'a[href="logout.aspx"]').count().catch(() => 0);
  if (logoutVisible === 0 && /Login\.aspx/i.test(page.url())) {
    throw new Error('SIA_LOGIN_FAILED: No se pudo autenticar en SIA Observa (permanece en Login.aspx)');
  }

  const btnContinuar = page.locator(selectors.btnContinuarModal || 'button:has-text("Continuar")').first();
  try {
    await btnContinuar.waitFor({ state: 'visible', timeout: 2500 });
    await btnContinuar.click().catch(() => {});
    await esperar(500);
  } catch (_) {
    // Modal de Información Importante no visible
  }

  log.info('Login exitoso en SIA Observa');
}

async function navegarAConsultarContratosSia(page, selectors) {
  try {
    const linkContratacion = page.locator('a').filter({ hasText: /^\s*Contrataci[oó]n\s*$/i }).first();
    await linkContratacion.waitFor({ state: 'visible', timeout: 10000 });
    await linkContratacion.click();
    await esperar(400);

    const linkRegistro = page.locator('a').filter({ hasText: /^\s*Registro\s+Contrato\s*$/i }).first();
    await linkRegistro.waitFor({ state: 'visible', timeout: 8000 });
    await linkRegistro.click();
    await esperar(400);

    const linkConsultar = page.locator('a').filter({ hasText: /^\s*Consultar\s+Contratos\s*$/i }).first();
    if ((await linkConsultar.count().catch(() => 0)) > 0) {
      await linkConsultar.click();
    } else {
      await page.locator('a[href*="cto_base_buscar.aspx"]').first().click();
    }

    await page.locator(selectors.inputContrato).first().waitFor({ state: 'visible', timeout: 10000 });
  } catch (err) {
    log.warn(`Navegación por menú lateral falló (${err.message}); usando URL directa ${selectors.urlConsultarContratos || 'cto_base_buscar.aspx'}`);
    const targetUrl = new URL(selectors.urlConsultarContratos || 'cto_base_buscar.aspx', page.url()).toString();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator(selectors.inputContrato).first().waitFor({ state: 'visible', timeout: 10000 });
  }
}

async function buscarContratoEnTablaSia(page, codigoContrato, selectors) {
  const inputContrato = page.locator(selectors.inputContrato).first();
  await inputContrato.waitFor({ state: 'visible', timeout: 10000 });
  await inputContrato.fill(String(codigoContrato || '').trim());

  const btnConsultar = page.locator(selectors.btnConsultar).first();
  await btnConsultar.waitFor({ state: 'visible', timeout: 10000 });
  await btnConsultar.click();

  await page.waitForFunction(() => {
    const proc = document.querySelector('#tblResultadosBusqueda_processing');
    if (proc && window.getComputedStyle(proc).display !== 'none') return false;
    const rows = document.querySelectorAll('#tblResultadosBusqueda > tbody > tr');
    if (!rows || rows.length === 0) return false;
    return Array.from(rows).some(tr => (tr.innerText || '').trim().length > 0);
  }, { timeout: 15000 });
  await esperar(500);

  const filasRaw = await page.$$eval(selectors.tablaResultadosFilas || '#tblResultadosBusqueda > tbody > tr', trs => {
    const baseUrl = `${window.location.origin}/`;
    return trs.map(tr => {
      const directTds = Array.from(tr.children).filter(el => el.tagName === 'TD');
      const celdas = directTds.map(td => (td.innerText || '').replace(/\s+/g, ' ').trim());

      let contratistaId = '';
      let contratistaNombre = '';
      if (directTds[5]) {
        const innerTds = directTds[5].querySelectorAll('table tr td');
        if (innerTds.length >= 2) {
          contratistaId = (innerTds[0].innerText || '').replace(/\s+/g, ' ').trim();
          contratistaNombre = (innerTds[1].innerText || '').replace(/\s+/g, ' ').trim();
        } else if (innerTds.length === 1) {
          contratistaNombre = (innerTds[0].innerText || '').replace(/\s+/g, ' ').trim();
        }
      }

      const detalleEl = tr.querySelector('button[onclick*="cto_resumen.aspx"], a[href*="cto_resumen.aspx"]');
      return {
        celdas,
        contratistaId,
        contratistaNombre,
        detalleOnclick: detalleEl ? (detalleEl.getAttribute('onclick') || '') : '',
        detalleHref: detalleEl ? (detalleEl.getAttribute('href') || '') : '',
        baseUrl
      };
    });
  });

  return evaluarResultadosBusquedaSia(codigoContrato, filasRaw);
}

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
    matchPattern: /INFORMES\s+DE\s+SUPERVISI[ÓO]N/i,
    descripcion: 'Informe de supervisión'
  },
  {
    nombre: 'informe_contratista',
    tipoSIA: 'INFORMES POR PARTE DEL CONTRATISTA',
    matchPattern: /INFORMES\s+POR\s+PARTE\s+DEL\s+CONTRATISTA/i,
    descripcion: 'Informe del contratista'
  },
  {
    nombre: 'comprobante_egreso',
    tipoSIA: 'PAGOS REALIZADOS (AGR)',
    matchPattern: /PAGOS\s+REALIZADOS/i,
    descripcion: 'Comprobante de egreso',
    opcionalSiPrimeraCuenta: true
  },
  {
    nombre: 'factura',
    tipoSIA: 'FACTURAS O CUENTAS DE COBRO(AGR)',
    matchPattern: /FACTURAS\s+O\s+CUENTAS\s+DE\s+COBRO/i,
    descripcion: 'Cuenta de cobro / Informe del contratista',
    fallbackKey: 'informe_contratista'
  }
];

function normalizarTextoSelectSia(txt) {
  return String(txt || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolverOpcionSelectSia(optionsList = [], patternOrLabel) {
  const list = Array.isArray(optionsList) ? optionsList : [];
  for (const opt of list) {
    const value = String(opt?.value ?? '').trim();
    const text = String(opt?.text ?? '').trim();
    if (!value && !text) continue;
    if (/^--\s*seleccione/i.test(text)) continue;

    let matched = false;
    if (patternOrLabel instanceof RegExp) {
      matched = patternOrLabel.test(text) || patternOrLabel.test(normalizarTextoSelectSia(text));
    } else {
      const target = normalizarTextoSelectSia(patternOrLabel).toUpperCase();
      matched = normalizarTextoSelectSia(text).toUpperCase().includes(target);
    }

    if (matched) {
      return {
        value,
        text,
        yaCargado: /-->\s*CARGADO/i.test(text)
      };
    }
  }
  return null;
}

async function leerOpcionesSelectSia(page, selector) {
  return page.$eval(selector, el =>
    Array.from(el.options).map(o => ({
      value: String(o.value || ''),
      text: (o.textContent || '').replace(/\s+/g, ' ').trim(),
      selected: Boolean(o.selected)
    }))
  );
}

async function abrirAnexarDocumentosSia(page, siaIdc, selectors) {
  const btn = page.locator(selectors.btnAnexarDocumentosResumen || selectors.btnAnexar).first();
  if ((await btn.count().catch(() => 0)) > 0) {
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
      btn.click()
    ]);
  } else if (siaIdc) {
    const targetUrl = new URL(`cto_controll.aspx?idc=${siaIdc}`, page.url()).toString();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else {
    throw new Error('SIA_ANEXAR_BTN_NOT_FOUND: No se encontró el botón Anexar Documentos ni siaIdc');
  }

  await page.locator(selectors.selectEtapa).first().waitFor({ state: 'visible', timeout: 15000 });
}

async function seleccionarEtapaYFaseEjecucionSia(page, selectors) {
  const etapaOpts = await leerOpcionesSelectSia(page, selectors.selectEtapa);
  const etapaActual = etapaOpts.find(o => o.selected);
  if (!etapaActual || !/^Contractual$/i.test(etapaActual.text)) {
    const optContractual = resolverOpcionSelectSia(etapaOpts, /^Contractual$/i);
    if (!optContractual) {
      throw new Error('SIA_ETAPA_CONTRACTUAL_NOT_FOUND');
    }
    await page.selectOption(selectors.selectEtapa, optContractual.value);
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      return Array.from(el.options).some(o => /En\s+Ejecuci/i.test(o.textContent || ''));
    }, selectors.selectFase, { timeout: 15000 });
  }

  const faseOpts = await leerOpcionesSelectSia(page, selectors.selectFase);
  const faseActual = faseOpts.find(o => o.selected);
  if (!faseActual || !/En\s+Ejecuci[oó]n/i.test(faseActual.text)) {
    const optEjecucion = resolverOpcionSelectSia(faseOpts, /En\s+Ejecuci[oó]n/i);
    if (!optEjecucion) {
      throw new Error('SIA_FASE_EJECUCION_NOT_FOUND');
    }
    await page.selectOption(selectors.selectFase, optEjecucion.value);
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      return el.options.length > 1;
    }, selectors.selectDocumento, { timeout: 15000 });
  }

  return leerOpcionesSelectSia(page, selectors.selectDocumento);
}

async function confirmarModalOkSia(page, selectors) {
  const okLoc = page.locator(selectors.modalOkBtn || 'button:has-text("OK"), input[value="OK"]').first();
  try {
    await okLoc.waitFor({ state: 'visible', timeout: 8000 });
    await okLoc.click().catch(() => {});
    await esperar(800);
    return true;
  } catch (_) {
    return false;
  }
}

async function extraerDocumentosLegalidadAnexadosSia(page, options = {}) {
  const descargarContenidoEjecucion = Boolean(options.descargarContenidoEjecucion);

  const filas = await page.evaluate(() => {
    const tables = Array.from(document.querySelectorAll('table'));
    const target = tables.find(t => {
      const ths = Array.from(t.querySelectorAll('th')).map(x => (x.innerText || '').trim().toUpperCase());
      return ths.some(x => x.includes('ETAPA')) && ths.some(x => x.includes('ARCHIVOS'));
    });
    if (!target) return [];

    const origin = window.location.origin;
    return Array.from(target.querySelectorAll('tbody tr')).map(tr => {
      const tds = Array.from(tr.children).filter(el => el.tagName === 'TD');
      if (tds.length < 3) return null;

      const etapaFase = (tds[0]?.innerText || '').replace(/\s+/g, ' ').trim();
      const descripcion = (tds[1]?.innerText || '').replace(/\s+/g, ' ').trim();
      const archivosTxt = (tds[2]?.innerText || '').replace(/\s+/g, ' ').trim();
      const requisito = (tds[3]?.innerText || '').replace(/\s+/g, ' ').trim();

      const links = Array.from(tr.querySelectorAll('ul.dropdown-menu li a, .dropdown-menu a')).map(a => {
        const rawText = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim();
        const parts = rawText.split('-->').map(p => p.trim());
        const href = a.getAttribute('href') || '';
        let urlCompleta = null;
        if (href && !/^javascript:/i.test(href)) {
          try {
            urlCompleta = new URL(href, origin).toString();
          } catch (_) {
            urlCompleta = null;
          }
        }
        return {
          nombreArchivo: parts[0] || rawText,
          fechaCarga: parts[1] || null,
          textoOriginal: rawText,
          href,
          urlCompleta
        };
      });

      const qtyMatch = archivosTxt.match(/\d+/);
      return {
        etapaFase,
        descripcion,
        cantidadArchivos: qtyMatch ? parseInt(qtyMatch[0], 10) : links.length,
        requisito,
        archivos: links
      };
    }).filter(Boolean);
  });

  if (descargarContenidoEjecucion && page.request) {
    const ejecRegex = /En\s+Ejecuci[oó]n|INFORMES?\s+DE\s+SUPERVISI|INFORMES?\s+POR\s+PARTE\s+DEL\s+CONTRATISTA|PAGOS\s+REALIZADOS|FACTURAS?\s+O\s+CUENTAS/i;
    const siaDownloadsDir = options.siaDownloadsDir ? String(options.siaDownloadsDir) : null;
    if (siaDownloadsDir) {
      fs.mkdirSync(siaDownloadsDir, { recursive: true });
    }

    for (const fila of filas) {
      if (!ejecRegex.test(`${fila.etapaFase} ${fila.descripcion}`)) continue;
      for (const arch of fila.archivos) {
        if (!arch.urlCompleta) {
          arch.estadoDescarga = 'ERROR_DESCARGA';
          arch.metodoLectura = 'SIN_URL_DESCARGA';
          continue;
        }
        try {
          const resp = await page.request.get(arch.urlCompleta, { timeout: 20000 });
          if (!resp.ok()) {
            arch.estadoDescarga = 'ERROR_DESCARGA';
            arch.metodoLectura = `HTTP_${resp.status()}`;
            continue;
          }
          const buf = await resp.body();
          if (!buf || buf.length === 0) {
            arch.estadoDescarga = 'ERROR_DESCARGA';
            arch.metodoLectura = 'ARCHIVO_VACIO';
            continue;
          }
          if (buf.length > 15 * 1024 * 1024) {
            arch.estadoDescarga = 'ERROR_DESCARGA';
            arch.metodoLectura = 'ARCHIVO_MUY_GRANDE';
            continue;
          }
          if (buf.slice(0, 4).toString('utf8') !== '%PDF') {
            arch.estadoDescarga = 'ERROR_DESCARGA';
            arch.metodoLectura = 'NO_ES_PDF_VALIDO';
            continue;
          }

          arch.estadoDescarga = 'OK';
          arch.tamanoBytes = buf.length;
          arch.sha256 = crypto.createHash('sha256').update(buf).digest('hex');

          if (siaDownloadsDir) {
            const safeName = String(arch.nombreArchivo || `sia_${arch.sha256.slice(0, 10)}.pdf`).replace(/[^a-zA-Z0-9._-]/g, '_');
            const localPath = path.join(siaDownloadsDir, `${arch.sha256.slice(0, 8)}_${safeName}`);
            fs.writeFileSync(localPath, buf);
            arch.rutaLocalSia = localPath;
          }

          let txt = '';
          try {
            const parsed = await pdfParse(buf);
            txt = String(parsed?.text || '').replace(/\s+/g, ' ').trim();
          } catch (_) {
            txt = '';
          }

          const alphaCount = (txt.match(/[a-zA-Z0-9]/g) || []).length;
          if (alphaCount >= 40) {
            arch.textoExtraido = txt.slice(0, 15000);
            arch.metodoLectura = 'SIA_PDF_TEXT';
          } else {
            // Fallback OCR local para PDFs escaneados en SIA Observa
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sia-exec-ocr-'));
            try {
              const pdfTmp = path.join(tmpDir, 'doc.pdf');
              fs.writeFileSync(pdfTmp, buf);
              await execFileAsync('pdftoppm', ['-png', '-r', '160', '-f', '1', '-l', '3', pdfTmp, path.join(tmpDir, 'p')], { timeout: 25000 });
              const pngs = fs.readdirSync(tmpDir).filter(f => f.endsWith('.png')).sort();
              let ocrTxt = '';
              for (const png of pngs) {
                const { stdout } = await execFileAsync('tesseract', [path.join(tmpDir, png), 'stdout', '-l', 'spa'], { timeout: 25000 });
                if (stdout) ocrTxt += ` ${stdout}`;
              }
              ocrTxt = ocrTxt.replace(/\s+/g, ' ').trim();
              if ((ocrTxt.match(/[a-zA-Z0-9]/g) || []).length >= 30) {
                arch.textoExtraido = ocrTxt.slice(0, 15000);
                arch.metodoLectura = 'SIA_OCR_LOCAL';
              } else {
                arch.textoExtraido = txt;
                arch.metodoLectura = 'SIA_SIN_TEXTO';
              }
            } catch (_) {
              arch.textoExtraido = txt;
              arch.metodoLectura = 'SIA_SIN_TEXTO';
            } finally {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            }
          }
        } catch (err) {
          arch.estadoDescarga = 'ERROR_DESCARGA';
          arch.metodoLectura = `ERROR_LECTURA:${err.message}`;
        }
      }
    }
  }

  return filas;
}

/**
 * Consulta en modo estrictamente solo lectura si un contrato existe en SIA Observa.
 *
 * @param {string} codigoContrato - Código del contrato (ej. "4940-2026")
 * @param {Object} options - Opciones adicionales ({ headless, timeout })
 * @returns {Promise<Object>} Resultado estructurado de la consulta
 */
async function consultarContratoEnSia(codigoContrato, options = {}) {
  const siaAccess = evaluateSiaAccess({ requireRealUpload: false });

  if (!siaAccess.allowed || process.env.SIMULATION_MODE === 'true') {
    const code = !siaAccess.allowed ? siaAccess.code : 'SIMULATION_MODE';
    log.warn(`🚫 Consulta a SIA Observa bloqueada (${code}) para contrato ${codigoContrato}`);
    throw new Error(`Integración SIA Observa bloqueada (${code})`);
  }

  const codigoLimpio = String(codigoContrato || '').trim();
  if (!codigoLimpio) {
    throw new Error('SIA_CONTRACT_CODE_MISSING: Debe indicar el código del contrato a consultar');
  }

  const SIA_URL = process.env.SIA_URL || 'https://siaobserva.auditoria.gov.co/Login.aspx';
  const SIA_USER = process.env.SIA_USER || '';
  const SIA_PASSWORD = process.env.SIA_PASSWORD || '';
  const selectors = getSiaSelectors();

  if (!SIA_USER || !SIA_PASSWORD) {
    throw new Error('SIA_CREDENTIALS_MISSING: Configure SIA_USER y SIA_PASSWORD en el entorno');
  }

  const { headless = true, timeout = 60000, incluirInformacionBasica = true } = options;
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  log.info(`Consultando existencia en SIA Observa (solo lectura) para contrato: ${codigoLimpio}`);

  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 }
  });

  const page = await context.newPage();
  page.setDefaultTimeout(timeout);

  try {
    await conReintentos(async () => {
      await iniciarSesionSia(page, {
        siaUrl: SIA_URL,
        siaUser: SIA_USER,
        siaPassword: SIA_PASSWORD,
        selectors
      });
    }, {
      operacion: 'Login SIA Observa (consulta)',
      maxRetries: 2
    });

    await navegarAConsultarContratosSia(page, selectors);
    const resultadoBusqueda = await buscarContratoEnTablaSia(page, codigoLimpio, selectors);

    const safeCode = codigoLimpio.replace(/[^a-zA-Z0-9_-]/g, '_');
    const screenshot = `sia_consulta_${safeCode}.png`;
    const screenshotPath = path.join(SCREENSHOTS_DIR, screenshot);
    await page.screenshot({ path: screenshotPath, fullPage: true });

    let informacionBasica = null;
    let documentosLegalidadAnexados = [];
    let resumenUrl = null;
    let screenshotResumen = null;
    let screenshotResumenPath = null;

    if (incluirInformacionBasica && resultadoBusqueda.existe && resultadoBusqueda.contrato) {
      const idc = resultadoBusqueda.contrato.siaIdc;
      const lupaLocator = idc
        ? page.locator(`button[onclick*="cto_resumen.aspx?idc=${idc}"], a[href*="cto_resumen.aspx?idc=${idc}"]`).first()
        : page.locator(selectors.lupa).first();

      if ((await lupaLocator.count().catch(() => 0)) > 0) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
          lupaLocator.click()
        ]);
      } else if (resultadoBusqueda.contrato.detalleUrl) {
        await page.goto(resultadoBusqueda.contrato.detalleUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      }

      informacionBasica = await extraerInformacionBasicaResumenSia(page, selectors);
      documentosLegalidadAnexados = await extraerDocumentosLegalidadAnexadosSia(page, {
        descargarContenidoEjecucion: Boolean(options.descargarContenidoEjecucion),
        siaDownloadsDir: options.siaDownloadsDir || null
      });
      resumenUrl = page.url();
      screenshotResumen = `sia_resumen_${safeCode}.png`;
      screenshotResumenPath = path.join(SCREENSHOTS_DIR, screenshotResumen);
      await page.screenshot({ path: screenshotResumenPath, fullPage: true });
    }

    log.info(
      `Consulta SIA Observa completada para ${codigoLimpio}: existe=${resultadoBusqueda.existe}, totalEncontrados=${resultadoBusqueda.totalEncontrados}, anexados=${documentosLegalidadAnexados.length}`
    );

    return {
      exito: true,
      modoSoloLectura: true,
      ...resultadoBusqueda,
      informacionBasica,
      documentosLegalidadAnexados,
      resumenUrl,
      screenshot,
      screenshotPath,
      screenshotResumen,
      screenshotResumenPath,
      urlActual: page.url(),
      fechaConsulta: new Date().toISOString()
    };
  } finally {
    await browser.close();
    log.info('Navegador cerrado');
  }
}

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
  const SIA_URL = process.env.SIA_URL || 'https://siaobserva.auditoria.gov.co/Login.aspx';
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
      await iniciarSesionSia(page, {
        siaUrl: SIA_URL,
        siaUser: SIA_USER,
        siaPassword: SIA_PASSWORD,
        selectors
      });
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
    let busquedaResultado = null;
    await conReintentos(async () => {
      log.info(`Paso 2: Buscando contrato ${codigoContrato}...`);

      await navegarAConsultarContratosSia(page, selectors);
      const busqueda = await buscarContratoEnTablaSia(page, codigoContrato, selectors);

      if (!busqueda.existe || !busqueda.contrato) {
        throw new Error(`SIA_CONTRACT_NOT_FOUND: El contrato ${codigoContrato} no existe en SIA Observa`);
      }
      busquedaResultado = busqueda;

      if (busqueda.contrato.siaIdc) {
        const lupaEspecifica = page.locator(
          `button[onclick*="cto_resumen.aspx?idc=${busqueda.contrato.siaIdc}"], a[href*="cto_resumen.aspx?idc=${busqueda.contrato.siaIdc}"]`
        ).first();
        if ((await lupaEspecifica.count().catch(() => 0)) > 0) {
          await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
            lupaEspecifica.click()
          ]);
        } else if (busqueda.contrato.detalleUrl) {
          await page.goto(busqueda.contrato.detalleUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
      } else {
        const lupa = page.locator(selectors.lupa).first();
        await lupa.waitFor({ state: 'visible', timeout: 10000 });
        await lupa.click();
      }
      await esperar(1500);

      log.info(`Contrato encontrado y abierto (idc=${busqueda.contrato.siaIdc || 'N/A'})`);
    }, {
      operacion: 'Buscar contrato SIA Observa',
      maxRetries: 3
    });

    const informacionBasica = await extraerInformacionBasicaResumenSia(page, selectors).catch(() => null);

    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, `sia_contrato_${codigoContrato}.png`),
      fullPage: true
    });

    // ============================
    // Paso 3: Navegar a "Documentos de Legalidad Anexados" -> "Anexar Documentos"
    // ============================
    log.info('Paso 3: Haciendo scroll a Documentos de Legalidad Anexados y abriendo Anexar Documentos...');
    await abrirAnexarDocumentosSia(page, busquedaResultado?.contrato?.siaIdc || null, selectors);

    // ============================
    // Paso 3b: Selección de contexto autorizado (si SIA_ENTITY_NAME está configurado)
    //          y verificación previa de Etapa, Fase y opciones de Documento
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
    const opcionesDocumento = await seleccionarEtapaYFaseEjecucionSia(page, selectors);
    const opcionesDocumentoVerificadas = DOCUMENTOS_SIA.map(docConfig => {
      const match = resolverOpcionSelectSia(opcionesDocumento, docConfig.matchPattern || docConfig.tipoSIA);
      return {
        nombre: docConfig.nombre,
        tipoSIA: docConfig.tipoSIA,
        encontrada: Boolean(match),
        opcionTexto: match?.text || null,
        opcionValor: match?.value || null,
        yaCargadoEnSia: Boolean(match?.yaCargado)
      };
    });
    const inputArchivoVisible = (await page.locator(selectors.inputArchivo).count().catch(() => 0)) > 0;
    const btnInsertarVisible = (await page.locator(selectors.btnInsertar).count().catch(() => 0)) > 0;
    log.info(`Verificación previa en SIA Observa: ${anexosPrevios.length} anexo(s) previos, ${opcionesDocumentoVerificadas.filter(o => o.encontrada).length}/${DOCUMENTOS_SIA.length} tipos resueltos en Etapa=Contractual / Fase=En Ejecución.`);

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
        siaIdc: busquedaResultado?.contrato?.siaIdc || null,
        numeroCuenta: options.numeroCuenta ?? null,
        informacionBasica,
        anexosPreviosCount: anexosPrevios.length,
        opcionesDocumentoVerificadas,
        inputArchivoVisible,
        btnInsertarVisible,
        screenshots: [dryShot],
        fecha: new Date().toISOString()
      }, null, 2));
      return {
        exito: false,
        dryRun: true,
        navegacionSoloLectura: navigationOnly,
        navegacionExitosa: true,
        siaIdc: busquedaResultado?.contrato?.siaIdc || null,
        informacionBasica,
        anexosPreviosCount: anexosPrevios.length,
        opcionesDocumentoVerificadas,
        inputArchivoVisible,
        btnInsertarVisible,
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

    // Manejar diálogos nativos de navegador si llegaran a aparecer al insertar
    page.on('dialog', async dialog => {
      await dialog.accept().catch(() => {});
    });

    for (const docConfig of DOCUMENTOS_SIA) {
      log.info(`Paso 4: Preparando carga de ${docConfig.descripcion}...`);

      const archivoKey = docConfig.nombre;
      const rutaArchivo = archivos[archivoKey] || (docConfig.fallbackKey ? archivos[docConfig.fallbackKey] : null);

      if (docConfig.opcionalSiPrimeraCuenta && !rutaArchivo && options.omitirComprobanteEgreso === true) {
        log.info(`Omitiendo ${docConfig.descripcion} por regla de primera cuenta de cobro.`);
        resultados[docConfig.nombre] = { exito: true, omitidoNoAplica: true, tipo: docConfig.tipoSIA };
        continue;
      }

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
        const opcionesActuales = await seleccionarEtapaYFaseEjecucionSia(page, selectors);
        const opcionDoc = resolverOpcionSelectSia(opcionesActuales, docConfig.matchPattern || docConfig.tipoSIA);
        if (!opcionDoc) {
          throw new Error(`SIA_DOCUMENT_OPTION_NOT_FOUND: No se encontró "${docConfig.tipoSIA}" en el selector de documentos`);
        }

        await page.selectOption(selectors.selectDocumento, opcionDoc.value);
        await esperar(500);

        const inputArchivo = page.locator(selectors.inputArchivo).first();
        await inputArchivo.waitFor({ state: 'attached', timeout: 10000 });
        await inputArchivo.setInputFiles(rutaArchivo);
        await esperar(800);

        const btnInsertar = page.locator(selectors.btnInsertar).first();
        await btnInsertar.scrollIntoViewIfNeeded().catch(() => {});
        await btnInsertar.waitFor({ state: 'visible', timeout: 10000 });

        // Punto de no-retorno: a partir de aquí jamás reintentar ciegamente
        escrituraRemotaIniciada = true;
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}),
          btnInsertar.click()
        ]);
        await esperar(1200);
        await confirmarModalOkSia(page, selectors);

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
  const consultarMode = args.includes('--consultar');
  const contratoIdx = args.indexOf('--contrato');
  const archivosIdx = args.indexOf('--archivos');

  if (contratoIdx === -1) {
    console.error('Uso: node sia-upload.js [--consultar] --contrato "CODIGO" [--archivos "./downloads"]');
    process.exit(1);
  }

  const contrato = args[contratoIdx + 1];

  if (consultarMode) {
    consultarContratoEnSia(contrato, { headless: true })
      .then(result => {
        console.log('\n=== Resultado Consulta SIA Observa ===');
        console.log(JSON.stringify(result, null, 2));
        process.exit(0);
      })
      .catch(err => {
        console.error('Error:', err.message);
        process.exit(1);
      });
  } else {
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
}

module.exports = {
  cargarDocumentosSIA,
  consultarContratoEnSia,
  DEFAULT_SIA_SELECTORS,
  DOCUMENTOS_SIA,
  normalizarCodigoContratoSia,
  parsearFilaResultadoSia,
  evaluarResultadosBusquedaSia,
  parsearMonedaColombiana,
  parsearValorResumenSia,
  normalizarFechaSia,
  extraerInformacionBasicaResumenSia,
  extraerDocumentosLegalidadAnexadosSia,
  resolverOpcionSelectSia
};
