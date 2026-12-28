const {
  parsearMonedaColombiana,
  parsearValorResumenSia,
  normalizarFechaSia
} = require('../../playwright/sia-upload');
const {
  cotejarInformacionBasicaSiaConDocumentos
} = require('../../v2/application/CotejarSiaObservaDocumentosService');

describe('SIA Observa - Cotejo de Información Básica con Documentos del Contrato', () => {
  const infoBasica4940 = {
    objeto: 'PRESTAR SERVICIOS PROFESIONALES EN LA OFICINA DE SERVICIOS INFORMATICOS DEL SECTOR EDUCATIVO DE LA SECRETARIA DE EDUCACION Y CULTURA DEL DEPARTAMENTO DEL CAUCA BRINDANDO APOYO TECNICO OPERATIVO EN EL MONITOREO Y MANTENIMIENTO DE LA INFRAESTRUCTURA DE REDES. EN EL MARCO DEL PROYECTO FORTALECIMIENTO DE LOS PROCESOS ADMINISTRATIVOS DE LA SECRETARIA DE EDUCACION Y CULTURA DEL DEPARTAMENTO DEL CAUCA.',
    valor: parsearValorResumenSia('Valor Inicial: $6.586.666,00 + Adiciones: 0 = Valor Vigente: $6.586.666,00'),
    nombreOCodigo: '4940-2026',
    fechaSuscripcion: '2026/11/12',
    fechaSuscripcionIso: normalizarFechaSia('2026/11/12'),
    fechaFinalizacion: '2026/12/30',
    fechaFinalizacionIso: normalizarFechaSia('2026/12/30'),
    fechaFinalizacionAmpliada: null,
    fechaFinalizacionAmpliadaIso: null,
    fechaActaInicio: '2026/11/13',
    fechaActaInicioIso: normalizarFechaSia('2026/11/13'),
    anioSuscripcion: '2026'
  };

  const docs4940 = [
    {
      tipoDocumental: 'CLAUSULADO_CONTRATO',
      archivo: 'CLAUSULADO_4940-2026.pdf',
      texto: `
        CLAUSULADO COMPLEMENTARIO AL CONTRATO No. 4940-2026
        OBJETO: PRESTAR SERVICIOS PROFESIONALES EN LA OFICINA DE SERVICIOS INFORMÁTICOS DEL SECTOR EDUCATIVO DE LA SECRETARÍA DE EDUCACIÓN Y CULTURA DEL DEPARTAMENTO DEL CAUCA BRINDANDO APOYO TÉCNICO OPERATIVO EN EL MONITOREO Y MANTENIMIENTO DE LA INFRAESTRUCTURA DE REDES. EN EL MARCO DEL PROYECTO FORTALECIMIENTO DE LOS PROCESOS ADMINISTRATIVOS DE LA SECRETARÍA DE EDUCACIÓN Y CULTURA DEL DEPARTAMENTO DEL CAUCA.
        VALOR: $6.586.666,00
        PLAZO: El plazo de ejecución del contrato será hasta el 30 de diciembre de 2026, contados a partir del acta de inicio.
        Suscrito el 12 de noviembre de 2026.
      `
    },
    {
      tipoDocumental: 'ACTA_INICIO',
      archivo: 'ACTA_INICIO_4940-2026.pdf',
      texto: `
        ACTA DE INICIO CONTRATO No. 4940-2026
        Fecha de inicio: 13 de noviembre de 2026.
        Fecha de terminación: 30 de diciembre de 2026.
        Valor del contrato: $6.586.666,00.
      `
    },
    {
      tipoDocumental: 'REGISTRO_PRESUPUESTAL',
      archivo: 'RP_11888.pdf',
      texto: `
        Vigencia: 2.026
        Fecha de Compromiso: 13 de noviembre de 2026
        Contrato: 4940 Fecha:12/11/2026 Vence: 31/12/2026
        Objeto: BPIN 202500000043743 - PRESTAR SERVICIOS PROFESIONALES EN LA OFICINA DE SERVICIOS INFORMATICOS DEL SECTOR EDUCATIVO DE LA SECRETARIA DE EDUCACION Y CULTURA DEL DEPARTAMENTO DEL CAUCA BRINDANDO APOYO TECNICO OPERATIVO EN EL MONITOREO Y MANTENIMIENTO DE LA INFRAESTRUCTURA DE REDES.
        Valor $6.586.666,00
      `
    },
    {
      tipoDocumental: 'CDP',
      archivo: 'CDP_6831.pdf',
      texto: `
        Vigencia Fiscal: 2.026 Fecha de Expedición: 22 oct. 2026
        Objeto: BPIN 202500000043743 - PRESTAR SERVICIOS PROFESIONALES EN LA OFICINA DE SERVICIOS INFORMÁTICOS DEL SECTOR EDUCATIVO DE LA SECRETARÍA DE EDUCACIÓN Y CULTURA DEL DEPARTAMENTO DEL CAUCA
        Valor: 7.600.000,00
      `
    },
    {
      tipoDocumental: 'ESTUDIOS_PREVIOS',
      archivo: 'ESTUDIO_PREVIO_4940-2026.pdf',
      texto: `
        ESTUDIO PREVIO VIGENCIA 2026
        OBJETO: PRESTAR SERVICIOS PROFESIONALES EN LA OFICINA DE SERVICIOS INFORMÁTICOS DEL SECTOR EDUCATIVO DE LA SECRETARÍA DE EDUCACIÓN Y CULTURA DEL DEPARTAMENTO DEL CAUCA BRINDANDO APOYO TÉCNICO OPERATIVO EN EL MONITOREO Y MANTENIMIENTO DE LA INFRAESTRUCTURA DE REDES.
        Valor estimado: $6.586.666,00. Plazo hasta el 30/12/2026.
      `
    }
  ];

  test('1. parsearValorResumenSia y normalizarFechaSia parsean correctamente la ficha de SIA Observa', () => {
    expect(parsearMonedaColombiana('$6.586.666,00')).toBe(6586666);
    expect(infoBasica4940.valor.valorInicialNumerico).toBe(6586666);
    expect(infoBasica4940.valor.adicionesNumerico).toBe(0);
    expect(infoBasica4940.valor.valorVigenteNumerico).toBe(6586666);
    expect(infoBasica4940.fechaSuscripcionIso).toBe('2026-11-12');
    expect(infoBasica4940.fechaFinalizacionIso).toBe('2026-12-30');
    expect(infoBasica4940.fechaActaInicioIso).toBe('2026-11-13');
  });

  test('2. Cotejo completo 4940-2026 (con CDP mayor al valor contractual) resulta CONCORDANTE 7/7', () => {
    const res = cotejarInformacionBasicaSiaConDocumentos({
      informacionBasica: infoBasica4940,
      documentosTexto: docs4940
    });

    expect(res.estadoGlobal).toBe('CONCORDANTE');
    expect(res.resumen).toEqual({
      totalCampos: 7,
      concordantes: 7,
      discrepancias: 0,
      sinEvidenciaDocumental: 0
    });
    expect(res.campos.valor.evidencias.some(e => e.fuente === 'CDP' && e.estado === 'COBERTURA_OK')).toBe(true);
  });

  test('3. Detecta discrepancias cuando valor, fecha de finalización o fecha de acta de inicio difieren', () => {
    const infoConDiscrepancias = {
      ...infoBasica4940,
      valor: parsearValorResumenSia('Valor Inicial: $9.999.999,00 + Adiciones: 0 = Valor Vigente: $9.999.999,00'),
      fechaFinalizacion: '2026/12/15',
      fechaFinalizacionIso: '2026-12-15',
      fechaActaInicio: '2026/11/20',
      fechaActaInicioIso: '2026-11-20'
    };

    const res = cotejarInformacionBasicaSiaConDocumentos({
      informacionBasica: infoConDiscrepancias,
      documentosTexto: docs4940
    });

    expect(res.estadoGlobal).toBe('DISCREPANCIAS_DETECTADAS');
    expect(res.campos.valor.estado).toBe('DISCREPANCIA');
    expect(res.campos.fechaFinalizacion.estado).toBe('DISCREPANCIA');
    expect(res.campos.fechaActaInicio.estado).toBe('DISCREPANCIA');
  });

  test('4. CDP insuficiente frente al valor del contrato se marca como DISCREPANCIA', () => {
    const docsCdpMenor = docs4940.map(d => (
      d.tipoDocumental === 'CDP'
        ? { ...d, texto: 'Vigencia Fiscal: 2.026 Valor: $5.000.000,00' }
        : d
    ));

    const res = cotejarInformacionBasicaSiaConDocumentos({
      informacionBasica: infoBasica4940,
      documentosTexto: docsCdpMenor
    });

    expect(res.estadoGlobal).toBe('DISCREPANCIAS_DETECTADAS');
    expect(res.campos.valor.estado).toBe('DISCREPANCIA');
    expect(res.campos.valor.discrepancias.some(d => d.fuente === 'CDP')).toBe(true);
  });

  test('5. Sin documentos cargados reporta VERIFICACION_PARCIAL', () => {
    const res = cotejarInformacionBasicaSiaConDocumentos({
      informacionBasica: infoBasica4940,
      documentosTexto: []
    });

    expect(res.estadoGlobal).toBe('VERIFICACION_PARCIAL');
    expect(res.resumen.sinEvidenciaDocumental).toBe(7);
  });
});
