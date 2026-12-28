const {
  consultarContratoEnSia,
  parsearFilaResultadoSia,
  evaluarResultadosBusquedaSia
} = require('../../playwright/sia-upload');

describe('SIA Observa - Consulta de existencia de contrato (solo lectura)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('1. parsearFilaResultadoSia extrae campos, contratista anidado, valor numérico y siaIdc', () => {
    const parsed = parsearFilaResultadoSia({
      celdas: [
        '4940-2026',
        'PRESTAR SERVICIOS PROFESIONALES COMO INGENIERO',
        '$6.586.666,00',
        '6586666',
        '47',
        '1061814759 MENDEZ RENGIFO ESTIVEN FERNANDO',
        'CONTRATACIÓN DIRECTA',
        'PRESTACIÓN DE SERVICIOS PROFESIONALES Y APOYO',
        '24/11/2026 11:12:59 a. m.',
        '2026/11/13'
      ],
      contratistaId: '1061814759',
      contratistaNombre: 'MENDEZ RENGIFO ESTIVEN FERNANDO',
      detalleOnclick: "location.href='cto_resumen.aspx?idc=13526298';",
      detalleHref: '',
      baseUrl: 'https://siaobserva.auditoria.gov.co/'
    });

    expect(parsed).toEqual({
      codigoContrato: '4940-2026',
      objeto: 'PRESTAR SERVICIOS PROFESIONALES COMO INGENIERO',
      valorInicial: '$6.586.666,00',
      valorInicialNumerico: 6586666,
      tiempoEjecucion: '47',
      identificacionContratista: '1061814759',
      contratista: 'MENDEZ RENGIFO ESTIVEN FERNANDO',
      modalidadSeleccion: 'CONTRATACIÓN DIRECTA',
      procedimientoCausal: 'PRESTACIÓN DE SERVICIOS PROFESIONALES Y APOYO',
      fechaRegistro: '24/11/2026 11:12:59 a. m.',
      fechaActaInicio: '2026/11/13',
      siaIdc: '13526298',
      detalleUrl: 'https://siaobserva.auditoria.gov.co/cto_resumen.aspx?idc=13526298'
    });
  });

  test('2. evaluarResultadosBusquedaSia detecta tabla vacía ("Ningún registro encontrado.")', () => {
    const res = evaluarResultadosBusquedaSia('999999-2026', [
      { celdas: ['Ningún registro encontrado.'] }
    ]);

    expect(res).toEqual({
      existe: false,
      coincidenciaExacta: false,
      codigoBuscado: '999999-2026',
      totalEncontrados: 0,
      contrato: null,
      registros: []
    });
  });

  test('3. evaluarResultadosBusquedaSia selecciona coincidencia exacta cuando hay múltiples filas', () => {
    const res = evaluarResultadosBusquedaSia('4940-2026', [
      {
        celdas: ['14940-2026', 'OBJETO PARCIAL', '$1.000.000,00', '1000000', '30', '999 OTRO CONTRATISTA', 'DIRECTA', 'SERVICIOS', '01/11/2026', '2026/11/01'],
        contratistaId: '999',
        contratistaNombre: 'OTRO CONTRATISTA',
        detalleOnclick: "location.href='cto_resumen.aspx?idc=111';"
      },
      {
        celdas: ['4940-2026', 'OBJETO REAL', '$6.586.666,00', '6586666', '47', '1061814759 MENDEZ RENGIFO ESTIVEN FERNANDO', 'DIRECTA', 'SERVICIOS', '24/11/2026', '2026/11/13'],
        contratistaId: '1061814759',
        contratistaNombre: 'MENDEZ RENGIFO ESTIVEN FERNANDO',
        detalleOnclick: "location.href='cto_resumen.aspx?idc=13526298';"
      }
    ]);

    expect(res.existe).toBe(true);
    expect(res.coincidenciaExacta).toBe(true);
    expect(res.totalEncontrados).toBe(2);
    expect(res.contrato.codigoContrato).toBe('4940-2026');
    expect(res.contrato.siaIdc).toBe('13526298');
  });

  test('4. evaluarResultadosBusquedaSia retorna existe=false si solo hay coincidencia parcial diferente', () => {
    const res = evaluarResultadosBusquedaSia('4940-2026', [
      {
        celdas: ['14940-2026', 'OBJETO PARCIAL', '$1.000.000,00', '1000000', '30', '999 OTRO CONTRATISTA', 'DIRECTA', 'SERVICIOS', '01/11/2026', '2026/11/01'],
        contratistaId: '999',
        contratistaNombre: 'OTRO CONTRATISTA',
        detalleOnclick: "location.href='cto_resumen.aspx?idc=111';"
      }
    ]);

    expect(res.existe).toBe(false);
    expect(res.coincidenciaExacta).toBe(false);
    expect(res.totalEncontrados).toBe(1);
    expect(res.contrato).toBeNull();
    expect(res.registros).toHaveLength(1);
  });

  test('5. consultarContratoEnSia falla en modo Fail-Closed si BLOCK_EXTERNAL_INTEGRATIONS o SIMULATION_MODE están activos', async () => {
    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'true';
    process.env.ENABLE_SIA_INTEGRATION = 'true';
    process.env.SIMULATION_MODE = 'false';

    await expect(consultarContratoEnSia('4940-2026')).rejects.toThrow(/Integración SIA Observa bloqueada/);

    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'false';
    process.env.ENABLE_SIA_INTEGRATION = 'true';
    process.env.SIMULATION_MODE = 'true';

    await expect(consultarContratoEnSia('4940-2026')).rejects.toThrow(/Integración SIA Observa bloqueada/);
  });
});
