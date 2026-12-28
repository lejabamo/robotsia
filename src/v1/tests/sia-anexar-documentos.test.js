const {
  DEFAULT_SIA_SELECTORS,
  DOCUMENTOS_SIA,
  resolverOpcionSelectSia
} = require('../../playwright/sia-upload');

describe('SIA Observa - Calibración de Anexar Documentos (cto_controll.aspx)', () => {
  const opcionesReales = [
    { value: '', text: '-- Seleccione un Documento --' },
    { value: '406872:26', text: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR) --> Requerido' },
    { value: '406795:16972', text: 'INFORMES POR PARTE DEL CONTRATISTA --> Requerido' },
    { value: '425583:16491', text: 'PAGOS REALIZADOS (AGR) --> Requerido' },
    { value: '322681:22', text: 'FACTURAS O CUENTAS DE COBRO(AGR) --> Informativo' }
  ];

  test('1. resolverOpcionSelectSia resuelve los 4 documentos con sufijos --> Requerido / --> Informativo', () => {
    const resueltos = DOCUMENTOS_SIA.map(d => resolverOpcionSelectSia(opcionesReales, d.matchPattern));
    expect(resueltos.map(r => r?.value)).toEqual([
      '406872:26',
      '406795:16972',
      '425583:16491',
      '322681:22'
    ]);
    expect(resueltos.every(r => r && r.yaCargado === false)).toBe(true);
  });

  test('2. resolverOpcionSelectSia detecta estado --> CARGADO en opciones ya cargadas', () => {
    const opcionesConCargado = [
      { value: '406872:26', text: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR) --> Requerido --> CARGADO' }
    ];
    const match = resolverOpcionSelectSia(opcionesConCargado, DOCUMENTOS_SIA[0].matchPattern);
    expect(match).toEqual({
      value: '406872:26',
      text: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR) --> Requerido --> CARGADO',
      yaCargado: true
    });
  });

  test('3. DEFAULT_SIA_SELECTORS contiene todos los IDs reales verificados de cto_resumen y cto_controll', () => {
    expect(DEFAULT_SIA_SELECTORS.btnAnexarDocumentosResumen).toContain('#ctl00_contentMain_btnControlL');
    expect(DEFAULT_SIA_SELECTORS.selectEtapa).toContain('#ctl00_contentMain_cmbProcesoFase');
    expect(DEFAULT_SIA_SELECTORS.selectFase).toContain('#ctl00_contentMain_cmbNovedades');
    expect(DEFAULT_SIA_SELECTORS.selectDocumento).toContain('#ctl00_contentMain_cmbDocumentosCtlLegal');
    expect(DEFAULT_SIA_SELECTORS.inputArchivo).toContain('#ctl00_contentMain_txtUploadFileR');
    expect(DEFAULT_SIA_SELECTORS.btnInsertar).toContain('#ctl00_contentMain_btnUploadFileR');
  });

  test('4. DOCUMENTOS_SIA mantiene el orden exacto de los 4 pasos y fallback de factura a informe_contratista', () => {
    expect(DOCUMENTOS_SIA.map(d => d.nombre)).toEqual([
      'informe_supervisor',
      'informe_contratista',
      'comprobante_egreso',
      'factura'
    ]);
    expect(DOCUMENTOS_SIA[3].fallbackKey).toBe('informe_contratista');
  });
});
