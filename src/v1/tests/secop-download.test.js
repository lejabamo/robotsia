const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');

process.env.NODE_ENV = 'test';
process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'true';
process.env.SIMULATION_MODE = 'true';

const {
  descubrirYDescargarSeccion5,
  descargarPlanDePagos,
  esperarSeccion7Segura,
  extraerPdfsDeZip,
  extraerPdfsDeArchivoComprimido,
  validarIntegridadPdf,
  esControlSoloLectura,
  ejecutarConReintentoControlado,
  evaluarResultadoDescarga
} = require('../../playwright/secop-download');

function crearPdfValido(etiqueta = 'DOC') {
  const cuerpo = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n% ${etiqueta} ${'X'.repeat(80)}\n%%EOF\n`;
  return Buffer.from(cuerpo, 'utf8');
}

function crearMockLink({ text = '', title = '', id = '', onclick = '', href = '', visible = true, onClick = async () => {} }) {
  return {
    isVisible: jest.fn().mockResolvedValue(visible),
    innerText: jest.fn().mockResolvedValue(text),
    textContent: jest.fn().mockResolvedValue(text),
    getAttribute: jest.fn().mockImplementation(async (attr) => {
      if (attr === 'title') return title;
      if (attr === 'id') return id;
      if (attr === 'onclick') return onclick;
      if (attr === 'href') return href;
      return '';
    }),
    click: jest.fn().mockImplementation(onClick),
    scrollIntoViewIfNeeded: jest.fn().mockResolvedValue(undefined)
  };
}

function crearMockWorkPageS5({
  step5Exists = true,
  contenedorPresente = true,
  tablaPresente = true,
  enlaces = [],
  downloadQueue = []
}) {
  const queue = [...downloadQueue];
  const linksLocator = {
    count: jest.fn().mockResolvedValue(enlaces.length),
    nth: jest.fn().mockImplementation((i) => enlaces[i])
  };
  const tablaLocator = {
    count: jest.fn().mockResolvedValue(tablaPresente ? 1 : 0),
    first: jest.fn().mockReturnThis(),
    waitFor: jest.fn().mockImplementation(() =>
      tablaPresente ? Promise.resolve() : Promise.reject(new Error('Timeout esperando tabla'))
    ),
    locator: jest.fn().mockReturnValue(linksLocator)
  };
  const contenedorLocator = {
    first: jest.fn().mockReturnThis(),
    waitFor: jest.fn().mockImplementation(() =>
      contenedorPresente ? Promise.resolve() : Promise.reject(new Error('Timeout esperando contenedor'))
    )
  };
  const stepDiv5 = {
    first: jest.fn().mockReturnThis(),
    count: jest.fn().mockResolvedValue(step5Exists ? 1 : 0),
    click: jest.fn().mockResolvedValue(undefined),
    getAttribute: jest.fn().mockResolvedValue('active')
  };

  return {
    locator: jest.fn().mockImplementation((sel) => {
      if (sel === '#stepDiv_5') return stepDiv5;
      if (sel === '#stphStepsPlaceHolder_stpContractDocumentStep') return contenedorLocator;
      if (sel === '#grdContractDocument_tbl') return tablaLocator;
      return linksLocator;
    }),
    waitForResponse: jest.fn().mockResolvedValue({ status: () => 200, url: () => 'StepManagerGoToStep' }),
    waitForEvent: jest.fn().mockImplementation(async (evt) => {
      if (evt !== 'download') return null;
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next();
      return next || null;
    }),
    frames: jest.fn().mockReturnValue([]),
    mainFrame: jest.fn().mockReturnValue(null),
    content: jest.fn().mockResolvedValue('<html><body>debug s5</body></html>')
  };
}

function crearMockDownload(filename, buffer) {
  return {
    suggestedFilename: () => filename,
    saveAs: async (dest) => {
      fs.writeFileSync(dest, buffer);
    }
  };
}

describe('secop-download.js - Corrección integrada S5, Plan de Pagos e integridad', () => {
  let tmpDir;
  let silentLogger;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secop-dl-test-'));
    silentLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('1. Tabla S5 vacía registra cobertura no verificada y no marca éxito', async () => {
    const workPage = crearMockWorkPageS5({
      contenedorPresente: true,
      tablaPresente: true,
      enlaces: []
    });

    const resultados = [];
    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos: new Map(),
      hashesOriginales: new Map(),
      resultadosDescarga: resultados,
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      waitTimeoutMs: 50,
      delayMs: 1
    });

    expect(s5.estado).toBe('VERIFICADA_VACIA');
    expect(s5.verificada).toBe(false);
    expect(s5.motivo).toBe('S5_TABLA_VACIA');

    const final = evaluarResultadoDescarga({
      resultadosDescarga: resultados,
      documentosEncontrados: s5.encontrados,
      documentosDescargados: s5.descargados,
      documentosFallidos: s5.fallidos,
      seccionesNoVerificadas: [{ seccion: 'SECCION_5', estado: s5.estado, motivo: s5.motivo }],
      seccion5: s5
    });
    expect(final.exito).toBe(false);
    expect(final.coberturaNoVerificada).toBe(true);
    expect(final.seccion5NoVerificada).toBe(true);
  });

  test('1b. Ausencia de tabla/contenedor S5 no lanza timeout fatal y registra cobertura no verificada', async () => {
    const workPage = crearMockWorkPageS5({
      contenedorPresente: false,
      tablaPresente: false,
      enlaces: []
    });

    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos: new Map(),
      hashesOriginales: new Map(),
      resultadosDescarga: [],
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      waitTimeoutMs: 50,
      delayMs: 1
    });

    expect(s5.estado).toBe('NO_VERIFICADA');
    expect(s5.verificada).toBe(false);
    expect(s5.motivo).toBe('S5_ESTRUCTURA_NO_DETECTADA');
  });

  test('2. Tabla S5 con documentos descarga solo lectura, conserva originales y evita duplicados SHA-256', async () => {
    const pdfClausulado = crearPdfValido('CLAUSULADO_UNICO');
    const pdfDuplicado = Buffer.from(pdfClausulado);

    const enlaces = [
      crearMockLink({ text: 'Eliminar', id: 'btnDelete_0', onclick: 'deleteDoc(0)' }),
      crearMockLink({ text: 'Clausulado_Contrato.pdf', id: 'lnkS5_0', onclick: 'DownloadDoc(0)' }),
      crearMockLink({ text: 'Copia_Clausulado.pdf', id: 'lnkS5_1', onclick: 'DownloadDoc(1)' })
    ];

    const workPage = crearMockWorkPageS5({
      enlaces,
      downloadQueue: [
        crearMockDownload('Clausulado_Contrato.pdf', pdfClausulado),
        crearMockDownload('Copia_Clausulado.pdf', pdfDuplicado)
      ]
    });

    const resultados = [];
    const originales = [];
    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos: new Map(),
      hashesOriginales: new Map(),
      resultadosDescarga: resultados,
      archivosOriginales: originales,
      screenshotsDir: tmpDir,
      logger: silentLogger,
      delayMs: 1
    });

    expect(esControlSoloLectura({ text: 'Eliminar', id: 'btnDelete_0', onclick: 'deleteDoc(0)' })).toBe(false);
    expect(enlaces[0].click).not.toHaveBeenCalled();
    expect(s5.estado).toBe('VERIFICADA_CON_DOCUMENTOS');
    expect(s5.verificada).toBe(true);
    expect(s5.encontrados).toBe(2);
    expect(s5.descargados).toBe(1);
    expect(s5.duplicados).toBe(1);
    expect(s5.fallidos).toBe(0);
    expect(originales.length).toBe(1);

    const pdfsEnDisco = fs.readdirSync(tmpDir).filter(f => f.endsWith('.pdf'));
    expect(pdfsEnDisco.length).toBe(1);

    const final = evaluarResultadoDescarga({
      resultadosDescarga: resultados,
      documentosEncontrados: s5.encontrados,
      documentosDescargados: s5.descargados,
      documentosFallidos: s5.fallidos,
      documentosDuplicados: s5.duplicados,
      seccionesNoVerificadas: [],
      seccion5: s5,
      archivosOriginales: originales
    });
    expect(final.exito).toBe(true);
    expect(final.descargaParcial).toBe(false);
  });

  test('3. Documento con nombre desconocido en S5 se descubre, descarga y etiqueta como SIN_CLASIFICAR', async () => {
    const pdfDesconocido = crearPdfValido('ANEXO_TECNICO_SIN_NOMBRE_CONOCIDO');
    const enlaces = [
      crearMockLink({ text: 'Anexo_Especial_2026', id: 'lnkDocRow_0', onclick: 'openFile(99)' })
    ];

    const workPage = crearMockWorkPageS5({
      enlaces,
      downloadQueue: [crearMockDownload('archivo_generico_99.pdf', pdfDesconocido)]
    });

    const resultados = [];
    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos: new Map(),
      hashesOriginales: new Map(),
      resultadosDescarga: resultados,
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      delayMs: 1
    });

    expect(s5.encontrados).toBe(1);
    expect(s5.descargados).toBe(1);
    expect(s5.fallidos).toBe(0);
    expect(resultados[0].indice).toBe('S5-SIN_CLASIFICAR');
    expect(resultados[0].nombre).toContain('_S5_SIN_CLASIFICAR_');
  });

  test('4. ZIP y RAR con varios PDF extraen todos los válidos, conservan el original y deduplican por SHA-256', async () => {
    const pdf1 = crearPdfValido('CDP_CONTENIDO');
    const pdf2 = crearPdfValido('OTRO_DOC_DESCONOCIDO');

    const zip = new PizZip();
    zip.file('CDP_2026.pdf', pdf1);
    zip.file('subcarpeta/Anexo_Sin_Categoria.pdf', pdf2);
    zip.file('Copia_Exacta_CDP.pdf', pdf1);
    const zipBuf = zip.generate({ type: 'nodebuffer' });

    const enlaces = [
      crearMockLink({ text: 'Documentos contractuales.zip', id: 'lnkZip_0', onclick: 'DownloadZip(1)' })
    ];
    const workPage = crearMockWorkPageS5({
      enlaces,
      downloadQueue: [crearMockDownload('Documentos_Contractuales.zip', zipBuf)]
    });

    const hashesVistos = new Map();
    const originales = [];
    const resultados = [];

    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos,
      hashesOriginales: new Map(),
      resultadosDescarga: resultados,
      archivosOriginales: originales,
      screenshotsDir: tmpDir,
      logger: silentLogger,
      delayMs: 1
    });

    expect(s5.descargados).toBe(2);
    expect(s5.duplicados).toBe(1);
    expect(s5.fallidos).toBe(0);
    expect(originales.length).toBe(1);
    expect(fs.existsSync(originales[0].ruta)).toBe(true);
    expect(originales[0].nombre).toContain('_S5_ORIGINAL_');

    const fakeRarPath = path.join(tmpDir, 'paquete.rar');
    fs.writeFileSync(fakeRarPath, Buffer.from('Rar!fake'));
    const pdf3 = crearPdfValido('IDONEIDAD_DESDE_RAR');

    const rarRes = extraerPdfsDeArchivoComprimido(fakeRarPath, tmpDir, '4968-2026', {
      hashesVistos,
      execUnar: (_args, destDir) => {
        fs.writeFileSync(path.join(destDir, 'Idoneidad.pdf'), pdf3);
        fs.writeFileSync(path.join(destDir, 'CDP_Repetido.pdf'), pdf1);
      }
    });

    expect(rarRes.extraidos.length).toBe(1);
    expect(rarRes.extraidos[0].clave).toBe('IDONEIDAD');
    expect(rarRes.duplicados.length).toBe(1);
    expect(fs.existsSync(fakeRarPath)).toBe(true);
  });

  test('5. Descarga HTTP 403 en Plan de Pagos se contabiliza como fallo y no reintenta indefinidamente', async () => {
    const getMock = jest.fn().mockResolvedValue({
      status: () => 403,
      ok: () => false,
      headers: () => ({ 'content-type': 'text/html' }),
      body: async () => Buffer.from('Forbidden')
    });
    const postMock = jest.fn().mockResolvedValue({
      status: () => 403,
      ok: () => false,
      headers: () => ({ 'content-type': 'text/html' }),
      body: async () => Buffer.from('Forbidden')
    });

    const btnPago = {
      evaluate: jest.fn().mockResolvedValue({
        tag: 'A',
        id: 'lnkDownload_0',
        txt: 'Descargar',
        title: 'Descargar',
        href: '',
        onclick: "window.open('/Download/InvoiceDoc?id=1')",
        visible: true
      }),
      scrollIntoViewIfNeeded: jest.fn().mockResolvedValue(undefined),
      click: jest.fn().mockResolvedValue(undefined)
    };

    const dlBtns = {
      first: jest.fn().mockReturnValue({ waitFor: jest.fn().mockResolvedValue(undefined) }),
      count: jest.fn().mockResolvedValue(1),
      nth: jest.fn().mockReturnValue(btnPago)
    };
    const invFrame = {
      locator: jest.fn().mockImplementation((sel) => {
        if (sel.startsWith('#spnSupplierDocumentNameValue_')) {
          return { innerText: jest.fn().mockResolvedValue('Cuenta_Cobro_1.pdf') };
        }
        return dlBtns;
      })
    };

    const workPage = {
      url: () => 'https://community.secop.gov.co/Contract/1',
      frames: () => [],
      context: () => ({ request: { get: getMock, post: postMock } }),
      frameLocator: () => invFrame,
      locator: jest.fn().mockImplementation((sel) => {
        if (sel === '[id^="lnkInvoiceDetailLinkGen_"]') return { count: jest.fn().mockResolvedValue(1) };
        if (sel === '#lnkInvoiceDetailLinkGen_0') return { first: () => ({ count: jest.fn().mockResolvedValue(1), click: jest.fn().mockResolvedValue(undefined) }) };
        if (sel === '#ContractInvoiceId_iframe') return { first: () => ({ waitFor: jest.fn().mockResolvedValue(undefined) }) };
        return { first: () => ({ count: jest.fn().mockResolvedValue(0) }) };
      }),
      keyboard: { press: jest.fn().mockResolvedValue(undefined) }
    };

    const resultados = [];
    const pagos = await descargarPlanDePagos({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4968-2026',
      hashesVistos: new Map(),
      resultadosDescarga: resultados,
      archivosDescargados: [],
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      maxIntentos: 3,
      delayMs: 1
    });

    expect(pagos.encontrados).toBe(1);
    expect(pagos.descargados).toBe(0);
    expect(pagos.fallidos).toBe(1);
    expect(resultados[0].exito).toBe(false);
    expect(resultados[0].codigoError).toBe('HTTP_403');
    expect(resultados[0].intentos).toBe(1);
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  test('6. Archivo corrupto (sin cabecera %PDF-) es rechazado y contabilizado como fallido', () => {
    const htmlFalso = Buffer.from('<html><body>Error 500 interno de SECOP II</body></html>', 'utf8');
    const val = validarIntegridadPdf(htmlFalso);
    expect(val.valido).toBe(false);
    expect(val.codigo).toBe('ARCHIVO_CORRUPTO');

    const zip = new PizZip();
    zip.file('Falso.pdf', htmlFalso);
    const zipPath = path.join(tmpDir, 'corrupto.zip');
    fs.writeFileSync(zipPath, zip.generate({ type: 'nodebuffer' }));

    const resZip = extraerPdfsDeZip(zipPath, tmpDir, '4968-2026', { hashesVistos: new Map() });
    expect(resZip.extraidos.length).toBe(0);
    expect(resZip.corruptos.length).toBe(1);
    expect(resZip.corruptos[0].codigo).toBe('ARCHIVO_CORRUPTO');
  });

  test('7. Descarga parcial (PDF truncado sin %%EOF o menor a Content-Length) no se considera completa', () => {
    const pdfTruncado = Buffer.from('%PDF-1.4\n1 0 obj\n' + 'A'.repeat(120), 'utf8');
    const valTrunc = validarIntegridadPdf(pdfTruncado);
    expect(valTrunc.valido).toBe(false);
    expect(valTrunc.codigo).toBe('DESCARGA_PARCIAL');

    const pdfOk = crearPdfValido('COMPLETO');
    const valLen = validarIntegridadPdf(pdfOk, { expectedContentLength: pdfOk.length + 500 });
    expect(valLen.valido).toBe(false);
    expect(valLen.codigo).toBe('DESCARGA_PARCIAL');

    const resumen = evaluarResultadoDescarga({
      resultadosDescarga: [
        { indice: 'S5-CDP', nombre: 'cdp.pdf', exito: true },
        { indice: 'PAGO-1-0', nombre: 'pago.pdf', exito: false, error: 'DESCARGA_PARCIAL' }
      ],
      documentosEncontrados: 2,
      documentosDescargados: 1,
      documentosFallidos: 1,
      seccionesNoVerificadas: [],
      seccion5: { verificada: true }
    });
    expect(resumen.exito).toBe(false);
    expect(resumen.descargaParcial).toBe(true);
  });

  test('8. Reintento controlado recupera fallos transitorios y respeta el límite de intentos', async () => {
    let llamadas = 0;
    const retries = [];

    const recuperado = await ejecutarConReintentoControlado(async () => {
      llamadas++;
      if (llamadas === 1) {
        throw new Error('Timeout de red transitorio');
      }
      return 'PDF_OK';
    }, {
      maxIntentos: 3,
      delayMs: 1,
      esperarFn: async () => {},
      onRetry: (n) => retries.push(n)
    });

    expect(recuperado.ok).toBe(true);
    expect(recuperado.valor).toBe('PDF_OK');
    expect(recuperado.intentos).toBe(2);
    expect(retries).toEqual([1]);

    let llamadasPersistentes = 0;
    const fallido = await ejecutarConReintentoControlado(async () => {
      llamadasPersistentes++;
      throw new Error('ECONNRESET');
    }, {
      maxIntentos: 2,
      delayMs: 1,
      esperarFn: async () => {}
    });

    expect(fallido.ok).toBe(false);
    expect(fallido.intentos).toBe(2);
    expect(llamadasPersistentes).toBe(2);
  });

  test('9. Documento S5 con suggestedFilename genérico "download" conserva nombre del enlace, extensión .pdf y clasificación', async () => {
    const pdfOtrosi = crearPdfValido('OTROSI_01_4276');
    const enlaces = [
      crearMockLink({
        text: '4. OTROSÍ No. 01 AL CONTRATO ELECTRÓNICO No. 4276-2026 DANIEL F.pdf',
        id: 'lnkS5_Otrosi',
        onclick: 'DownloadDoc(4)'
      })
    ];
    const workPage = crearMockWorkPageS5({
      enlaces,
      downloadQueue: [crearMockDownload('download', pdfOtrosi)]
    });

    const resultados = [];
    const s5 = await descubrirYDescargarSeccion5({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4276-2026',
      hashesVistos: new Map(),
      hashesOriginales: new Map(),
      resultadosDescarga: resultados,
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      delayMs: 1
    });

    expect(s5.descargados).toBe(1);
    expect(s5.fallidos).toBe(0);
    expect(resultados[0].indice).toBe('S5-OTROSI_MODIFICACION');
    expect(resultados[0].nombre.endsWith('.pdf')).toBe(true);
    expect(resultados[0].nombre).toContain('OTROSÍ');
  });

  test('10. Plan de Pagos usa timeout corto para nombre de fila y sincroniza cambio de iframe entre Pago #1 y Pago #2', async () => {
    const pdfPago1 = crearPdfValido('PAGO_1_CONTENT');
    const pdfPago2 = crearPdfValido('PAGO_2_CONTENT');

    let pagoActivo = 0;
    const innerTextSpy = jest.fn().mockRejectedValue(new Error('not found'));
    const getMock = jest.fn().mockImplementation(async (url) => ({
      status: () => 200,
      ok: () => true,
      headers: () => ({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="Pago_${pagoActivo}.pdf"` }),
      body: async () => (pagoActivo === 1 ? pdfPago1 : pdfPago2)
    }));

    const btnFactory = () => ({
      evaluate: jest.fn().mockImplementation(async () => ({
        tag: 'A',
        id: 'lnkBuyerDocumentDownloadFile_0',
        txt: 'Descargar',
        title: 'Descargar',
        href: '',
        onclick: `getAction('/DownloadFile?fileId=${pagoActivo === 1 ? '111' : '222'}',true)`,
        visible: true
      })),
      getAttribute: jest.fn().mockImplementation(async () => `getAction('/DownloadFile?fileId=${pagoActivo === 1 ? '111' : '222'}',true)`),
      scrollIntoViewIfNeeded: jest.fn().mockResolvedValue(undefined),
      click: jest.fn().mockResolvedValue(undefined)
    });

    const dlBtns = {
      first: jest.fn().mockImplementation(() => ({
        waitFor: jest.fn().mockResolvedValue(undefined),
        getAttribute: jest.fn().mockImplementation(async () => `getAction('/DownloadFile?fileId=${pagoActivo === 1 ? '111' : '222'}',true)`)
      })),
      count: jest.fn().mockResolvedValue(1),
      nth: jest.fn().mockImplementation(() => btnFactory())
    };
    const invFrame = {
      locator: jest.fn().mockImplementation((sel) => {
        if (sel.startsWith('#spnSupplierDocumentNameValue_')) return { innerText: innerTextSpy };
        if (sel.includes('btnClose')) return { first: () => ({ count: jest.fn().mockResolvedValue(0) }) };
        return dlBtns;
      })
    };

    const workPage = {
      url: () => 'https://www.secop.gov.co/Contract/1',
      frames: () => [{ name: () => 'ContractInvoiceId_iframe', url: () => `https://www.secop.gov.co/Invoice?id=${pagoActivo}` }],
      context: () => ({ request: { get: getMock, post: getMock } }),
      frameLocator: () => invFrame,
      waitForTimeout: jest.fn().mockResolvedValue(undefined),
      locator: jest.fn().mockImplementation((sel) => {
        if (sel === '[id^="lnkInvoiceDetailLinkGen_"]') return { count: jest.fn().mockResolvedValue(2) };
        if (sel === '#lnkInvoiceDetailLinkGen_0') return { first: () => ({ count: jest.fn().mockResolvedValue(1), click: jest.fn().mockImplementation(async () => { pagoActivo = 1; }) }) };
        if (sel === '#lnkInvoiceDetailLinkGen_1') return { first: () => ({ count: jest.fn().mockResolvedValue(1), click: jest.fn().mockImplementation(async () => { pagoActivo = 2; }) }) };
        if (sel === '#ContractInvoiceId_iframe') return { first: () => ({ waitFor: jest.fn().mockResolvedValue(undefined) }) };
        return { first: () => ({ count: jest.fn().mockResolvedValue(0) }) };
      }),
      keyboard: { press: jest.fn().mockResolvedValue(undefined) }
    };

    const resultados = [];
    const pagos = await descargarPlanDePagos({
      workPage,
      outputDir: tmpDir,
      codigoContrato: '4276-2026',
      hashesVistos: new Map(),
      resultadosDescarga: resultados,
      archivosDescargados: [],
      archivosOriginales: [],
      screenshotsDir: tmpDir,
      logger: silentLogger,
      maxIntentos: 1,
      delayMs: 1
    });

    expect(pagos.encontrados).toBe(2);
    expect(pagos.descargados).toBe(2);
    expect(pagos.duplicados).toBe(0);
    expect(pagos.fallidos).toBe(0);
    expect(innerTextSpy).toHaveBeenCalledWith({ timeout: 1500 });
  });

  test('11. esperarSeccion7Segura reintenta clic en #stepDiv_7 cuando el primer intento no carga la Sección 7', async () => {
    let intento = 0;
    const stepDiv7 = {
      first: jest.fn().mockReturnThis(),
      count: jest.fn().mockResolvedValue(1),
      click: jest.fn().mockImplementation(async () => { intento++; }),
      getAttribute: jest.fn().mockImplementation(async () => (intento >= 2 ? 'LeftMenuButtonOn Black' : 'LeftMenuButton'))
    };
    const workPage = {
      locator: jest.fn().mockImplementation((sel) => {
        if (sel === '#stepDiv_7') return stepDiv7;
        if (sel === '[id^="lnkDownloadExecutionDocument_"]') {
          return { count: jest.fn().mockImplementation(async () => (intento >= 2 ? 3 : 0)) };
        }
        if (sel === '[id^="lnkInvoiceDetailLinkGen_"]') {
          return { count: jest.fn().mockImplementation(async () => (intento >= 2 ? 1 : 0)) };
        }
        return {
          first: () => ({ waitFor: jest.fn().mockResolvedValue(intento >= 2) })
        };
      }),
      waitForResponse: jest.fn().mockImplementation(async () => (intento >= 2 ? { status: () => 200 } : null)),
      waitForTimeout: jest.fn().mockResolvedValue(undefined)
    };

    const res = await esperarSeccion7Segura(workPage, { waitTimeoutMs: 50, maxIntentos: 2, logger: silentLogger });
    expect(res.disponible).toBe(true);
    expect(res.ejecucionPresente).toBe(true);
    expect(res.pagosPresentes).toBe(true);
    expect(res.intentos).toBe(2);
    expect(stepDiv7.click).toHaveBeenCalledTimes(2);
  });

  test('12. Si Sección 7 no carga, evaluarResultadoDescarga marca coberturaNoVerificada y exito=false', async () => {
    const stepDiv7 = {
      first: jest.fn().mockReturnThis(),
      count: jest.fn().mockResolvedValue(1),
      click: jest.fn().mockResolvedValue(undefined),
      getAttribute: jest.fn().mockResolvedValue('LeftMenuButton')
    };
    const workPage = {
      locator: jest.fn().mockImplementation((sel) => {
        if (sel === '#stepDiv_7') return stepDiv7;
        if (sel === '[id^="lnkDownloadExecutionDocument_"]' || sel === '[id^="lnkInvoiceDetailLinkGen_"]') {
          return { count: jest.fn().mockResolvedValue(0) };
        }
        return { first: () => ({ waitFor: jest.fn().mockResolvedValue(false) }) };
      }),
      waitForResponse: jest.fn().mockResolvedValue(null),
      waitForTimeout: jest.fn().mockResolvedValue(undefined)
    };

    const cargaS7 = await esperarSeccion7Segura(workPage, { waitTimeoutMs: 50, maxIntentos: 2, logger: silentLogger });
    expect(cargaS7.disponible).toBe(false);
    expect(cargaS7.motivo).toBe('S7_NO_CARGADA');

    const resumen = evaluarResultadoDescarga({
      resultadosDescarga: [{ indice: 'S5-CDP', nombre: 'cdp.pdf', exito: true }],
      documentosEncontrados: 1,
      documentosDescargados: 1,
      documentosFallidos: 0,
      seccionesNoVerificadas: [{ seccion: 'SECCION_7', estado: 'NO_VERIFICADA', motivo: cargaS7.motivo }],
      seccion5: { verificada: true }
    });
    expect(resumen.exito).toBe(false);
    expect(resumen.coberturaNoVerificada).toBe(true);
  });
});
