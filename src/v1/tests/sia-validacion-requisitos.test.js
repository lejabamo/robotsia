const {
  ESTADOS_VALIDACION_SIA,
  TIPOS_SOLICITUD_COBRO,
  resolverSecuenciaCobros,
  validarRequisitosSiaObserva
} = require('../../v2/application/ValidarRequisitosSiaObservaService');

describe('SIA Observa - Validación secuencial de requisitos y cobros acumulados', () => {
  const buildAnexadosCompletos = ({ contrato = '4940-2026', cuentaTexto = 'Cuenta 1', nombrePrefix = 'doc' } = {}) => ([
    {
      etapaFase: 'Contractual En Ejecución',
      descripcion: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR)',
      cantidadArchivos: 1,
      requisito: 'Requerido',
      archivos: [{ nombreArchivo: `${nombrePrefix}_sup.pdf`, textoExtraido: `Contrato ${contrato} Informe de Supervisión ${cuentaTexto}` }]
    },
    {
      etapaFase: 'Contractual En Ejecución',
      descripcion: 'INFORMES POR PARTE DEL CONTRATISTA',
      cantidadArchivos: 1,
      requisito: 'Requerido',
      archivos: [{ nombreArchivo: `${nombrePrefix}_cta.pdf`, textoExtraido: `Contrato ${contrato} Informe Contratista ${cuentaTexto}` }]
    },
    {
      etapaFase: 'Contractual En Ejecución',
      descripcion: 'PAGOS REALIZADOS (AGR)',
      cantidadArchivos: 1,
      requisito: 'Requerido',
      archivos: [{ nombreArchivo: `${nombrePrefix}_pago.pdf`, textoExtraido: `Contrato ${contrato} Comprobante de egreso ${cuentaTexto}` }]
    },
    {
      etapaFase: 'Contractual En Ejecución',
      descripcion: 'FACTURAS O CUENTAS DE COBRO(AGR)',
      cantidadArchivos: 1,
      requisito: 'Informativo',
      archivos: [{ nombreArchivo: `${nombrePrefix}_fact.pdf`, textoExtraido: `Contrato ${contrato} Cuenta de cobro ${cuentaTexto}` }]
    }
  ]);

  test('1. Primera solicitud (Cuenta 1): solo exige contrato registrado -> CUMPLE sin docs previos', () => {
    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '1',
      historialCobros: [],
      documentosLegalidadAnexados: []
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);
    expect(res.secuencia.esPrimerCobro).toBe(true);
    expect(res.secuencia.tipoSolicitud).toBe(TIPOS_SOLICITUD_COBRO.PRIMERA_INDIVIDUAL);
    expect(res.documentosExigidos).toHaveLength(0);
    expect(res.observaciones).toHaveLength(0);
  });

  test('2. Primera solicitud acumulada (Cuentas 1 y 2): CUMPLE sin exigir docs previos', () => {
    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '1 y 2',
      historialCobros: [],
      documentosLegalidadAnexados: []
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);
    expect(res.secuencia.esPrimerCobro).toBe(true);
    expect(res.secuencia.tipoSolicitud).toBe(TIPOS_SOLICITUD_COBRO.PRIMERA_ACUMULADA);
    expect(res.documentosExigidos).toHaveLength(0);
    expect(res.observaciones).toHaveLength(0);
  });

  test('3. Segunda solicitud (Cuenta 2): exige los 4 documentos de la Cuenta 1 en SIA Observa', () => {
    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '2',
      historialCobros: [{ id: 1, numero_pago: '1', estado: 'finalizado' }],
      documentosLegalidadAnexados: buildAnexadosCompletos({ cuentaTexto: 'Cuenta 1' })
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);
    expect(res.secuencia.esPrimerCobro).toBe(false);
    expect(res.secuencia.cobroAnterior.cuentas).toEqual([1]);
    expect(res.documentosVerificados).toHaveLength(4);
    expect(res.documentosVerificados.every(d => d.estado === 'VERIFICADO')).toBe(true);
  });

  test('4. Segunda solicitud (Cuenta 3 después de cobro acumulado 1 y 2): exige docs de 1 y 2, NO de Cuenta 3', () => {
    const seq = resolverSecuenciaCobros({
      cuentasSolicitadas: '3',
      historialCobros: [{ id: 10, numero_pago: '1 y 2', estado: 'pdfs_validados' }]
    });
    expect(seq.cobroAnterior.cuentas).toEqual([1, 2]);
    expect(seq.cobroAnterior.esAcumulado).toBe(true);

    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '3',
      historialCobros: [{ id: 10, numero_pago: '1 y 2', estado: 'pdfs_validados' }],
      documentosLegalidadAnexados: buildAnexadosCompletos({ cuentaTexto: 'Cuentas 1 y 2' })
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);
    expect(res.observaciones).toHaveLength(0);

    // Si solo estuviera cargada la cuenta 3 (actual) y no el cobro anterior 1 y 2, debe rechazarlo (Regla 5)
    const resSoloActual = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '3',
      historialCobros: [{ id: 10, numero_pago: '1 y 2', estado: 'pdfs_validados' }],
      documentosLegalidadAnexados: buildAnexadosCompletos({ cuentaTexto: 'Cuenta 3' })
    });
    expect(resSoloActual.estado).toBe(ESTADOS_VALIDACION_SIA.NO_CUMPLE);
  });

  test('5. Solicitud Cuenta 4 después de Cuenta 3 (con acumulado previo 1 y 2): exige docs de Cuenta 3', () => {
    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '4',
      historialCobros: [
        { id: 10, numero_pago: '1 y 2', estado: 'finalizado' },
        { id: 15, numero_pago: '3', estado: 'finalizado' }
      ],
      documentosLegalidadAnexados: buildAnexadosCompletos({ cuentaTexto: 'Cuenta 3' })
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);
    expect(res.secuencia.cobroAnterior.cuentas).toEqual([3]);
    expect(res.secuencia.tipoSolicitud).toBe(TIPOS_SOLICITUD_COBRO.SOLICITUD_POSTERIOR);
  });

  test('6. Contrato NO registrado en SIA Observa -> NO_CUMPLE con observación de 5 campos', () => {
    const res = validarRequisitosSiaObserva({
      codigoContrato: '9999-2026',
      contratoExisteEnSia: false,
      cuentasSolicitadas: '1'
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.NO_CUMPLE);
    expect(res.observaciones).toHaveLength(1);
    const obs = res.observaciones[0];
    expect(obs.documento).toBeTruthy();
    expect(obs.cuentaOPeriodo).toBeTruthy();
    expect(obs.motivoExigencia).toBeTruthy();
    expect(obs.evidenciaUtilizada).toBeTruthy();
    expect(obs.accionRequerida).toBeTruthy();
  });

  test('7. Documentos anteriores incompletos -> NO_CUMPLE identificando faltantes específicos', () => {
    const parciales = buildAnexadosCompletos({ cuentaTexto: 'Cuenta 1' }).slice(0, 2); // Faltan PAGOS REALIZADOS y FACTURAS
    const res = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '2',
      historialCobros: [{ id: 1, numero_pago: '1', estado: 'finalizado' }],
      documentosLegalidadAnexados: parciales
    });

    expect(res.estado).toBe(ESTADOS_VALIDACION_SIA.NO_CUMPLE);
    expect(res.observaciones.map(o => o.documento)).toEqual([
      'PAGOS REALIZADOS (AGR)',
      'FACTURAS O CUENTAS DE COBRO(AGR)'
    ]);
  });

  test('8. Nombres de archivo genéricos/diferentes verificados por contenido -> CUMPLE; sin contenido -> REQUIERE_VERIFICACION', () => {
    const resPorContenido = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '2',
      historialCobros: [{ id: 1, numero_pago: '1', estado: 'finalizado' }],
      documentosLegalidadAnexados: buildAnexadosCompletos({
        contrato: '4940-2026',
        cuentaTexto: 'Cuenta 1',
        nombrePrefix: 'archivo_generico_xyz_998'
      })
    });
    expect(resPorContenido.estado).toBe(ESTADOS_VALIDACION_SIA.CUMPLE);

    const sinContenido = buildAnexadosCompletos({ cuentaTexto: '', nombrePrefix: 'escaner_sin_nombre' }).map(r => ({
      ...r,
      archivos: [{ nombreArchivo: 'escaner_sin_nombre.pdf', textoExtraido: '' }]
    }));
    const resSinContenido = validarRequisitosSiaObserva({
      codigoContrato: '4940-2026',
      contratoExisteEnSia: true,
      siaIdc: '13526298',
      cuentasSolicitadas: '2',
      historialCobros: [{ id: 1, numero_pago: '1', estado: 'finalizado' }],
      documentosLegalidadAnexados: sinContenido
    });
    expect(resSinContenido.estado).toBe(ESTADOS_VALIDACION_SIA.REQUIERE_VERIFICACION);
  });
});
