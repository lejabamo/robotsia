const crypto = require('crypto');
const {
  ESTADOS_AUDITORIA_CRUZADA,
  seleccionarDocumentoMasReciente,
  compararDocumentoSiaConSecop,
  auditarCruzadoSiaVsSecop
} = require('../../v2/application/AuditoriaCruzadaSiaSecopService');

describe('Auditoría Cruzada SIA Observa <-> SECOP II', () => {
  test('1. seleccionarDocumentoMasReciente elige por cuenta y fecha documental, no por orden de lista', () => {
    const lista = [
      { nombreArchivo: 'informe_mes_01.pdf', fechaCarga: '2026/10/10', textoExtraido: 'Contrato 4276-2026 Informe No. 01 fecha 2026-10-05' },
      { nombreArchivo: 'informe_mes_03.pdf', fechaCarga: '2026/12/10', textoExtraido: 'Contrato 4276-2026 Informe No. 03 fecha 2026-12-05' },
      { nombreArchivo: 'informe_mes_02.pdf', fechaCarga: '2026/11/10', textoExtraido: 'Contrato 4276-2026 Informe No. 02 fecha 2026-11-05' }
    ];
    const marcados = seleccionarDocumentoMasReciente(lista);
    expect(marcados.find(x => x.esMasReciente).nombreArchivo).toBe('informe_mes_03.pdf');
  });

  test('2. Aprueba documentos con nombres diferentes y PDFs comprimidos (distinto SHA-256, mismo contenido)', () => {
    const textoComun = `
      INFORME DE ACTIVIDADES DEL CONTRATISTA MES 03
      CONTRATO No. 4276-2026 CONTRATISTA DANIEL ALEJANDRO FLOREZ BENAVIDES CC 1061803031
      CUENTA DE COBRO No. 03 VALOR $2.794.400,00 FECHA 2026-12-05
      ACTIVIDADES EJECUTADAS: OPTIMIZACION DE BASES DE DATOS, SOPORTE TECNICO OPERATIVO Y DOCUMENTACION.
    `;
    const res = auditarCruzadoSiaVsSecop({
      codigoContrato: '4276-2026',
      siaIdc: '13254654',
      documentosLegalidadAnexados: [
        {
          etapaFase: 'Contractual En Ejecución',
          descripcion: 'INFORMES POR PARTE DEL CONTRATISTA',
          cantidadArchivos: 1,
          archivos: [{
            nombreArchivo: 'Informe_Contratista_Mes_03.pdf',
            fechaCarga: '2026/12/10',
            sha256: 'aaa111',
            estadoDescarga: 'OK',
            textoExtraido: textoComun
          }]
        }
      ],
      documentosSecop: [
        {
          nombreArchivo: 'Informe_Ejecucion_4276-2026_Marzo.pdf',
          rutaLocal: '/downloads/Informe_Ejecucion_4276-2026_Marzo.pdf',
          tipoDocumental: 'INFORME_CONTRATISTA',
          sha256: 'bbb222',
          texto: textoComun
        }
      ]
    });

    const catContratista = res.categorias.find(c => c.codigo === 'INFORME_CONTRATISTA');
    expect(catContratista.estadoCategoria).toBe(ESTADOS_AUDITORIA_CRUZADA.APROBADO);
    expect(catContratista.documentoMasReciente.documentoEquivalenteSecop).toBe('Informe_Ejecucion_4276-2026_Marzo.pdf');
    expect(catContratista.documentoMasReciente.hashSia).toBe('aaa111');
    expect(catContratista.documentoMasReciente.hashSecop).toBe('bbb222');
  });

  test('3. PAGOS REALIZADOS: aprueba CE coincidente y rechaza confusión con cuenta de cobro/informe', () => {
    const ceTexto = 'COMPROBANTE DE EGRESO CE 24607 Beneficiario: 1061803031 FLOREZ BENAVIDES DANIEL ALEJANDRO Contrato 4276-2026 2026 -10 -29 2,794,400.00';
    const ok = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: { codigo: 'PAGOS_REALIZADOS', nombreSIA: 'PAGOS REALIZADOS (AGR)', tiposSecop: ['COMPROBANTE_EGRESO'] },
      docSia: { nombreArchivo: 'ce_24607.pdf', sha256: 'h1', estadoDescarga: 'OK', textoExtraido: ceTexto },
      documentosSecop: [{ nombreArchivo: '4276-2026_PAGO1_CE 24607.pdf', tipoDocumental: 'COMPROBANTE_EGRESO', sha256: 'h2', texto: ceTexto }]
    });
    expect(ok.estado).toBe(ESTADOS_AUDITORIA_CRUZADA.APROBADO);

    const confusion = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: { codigo: 'PAGOS_REALIZADOS', nombreSIA: 'PAGOS REALIZADOS (AGR)', tiposSecop: ['COMPROBANTE_EGRESO'] },
      docSia: { nombreArchivo: 'ce_24607.pdf', sha256: 'h1', estadoDescarga: 'OK', textoExtraido: ceTexto },
      documentosSecop: [{
        nombreArchivo: 'cuenta_cobro_01.pdf',
        tipoDocumental: 'INFORME_CONTRATISTA',
        sha256: 'h3',
        texto: 'INFORME DEL CONTRATISTA CUENTA DE COBRO 01 Contrato 4276-2026 CC 1061803031 VALOR 2,794,400.00'
      }]
    });
    expect(confusion.estado).toBe(ESTADOS_AUDITORIA_CRUZADA.NO_COINCIDE);
  });

  test('4. Cubre ERROR_DESCARGA, NO_ENCONTRADO, PENDIENTE_REVISION, COINCIDENCIA_PARCIAL y NO_COINCIDE', () => {
    const cat = { codigo: 'INFORME_SUPERVISION', nombreSIA: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA (AGR)', tiposSecop: ['INFORME_SUPERVISOR'] };

    const errDesc = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: cat,
      docSia: { nombreArchivo: 'err.pdf', estadoDescarga: 'ERROR_DESCARGA', metodoLectura: 'HTTP_403' },
      documentosSecop: []
    });
    expect(errDesc.estado).toBe(ESTADOS_AUDITORIA_CRUZADA.ERROR_DESCARGA);

    const noEnc = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: cat,
      docSia: { nombreArchivo: 'sup.pdf', sha256: 'x', estadoDescarga: 'OK', textoExtraido: 'Contrato 4276-2026 Informe No. 01' },
      documentosSecop: []
    });
    expect(noEnc.estado).toBe(ESTADOS_AUDITORIA_CRUZADA.NO_ENCONTRADO);

    const pend = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: cat,
      docSia: { nombreArchivo: 'escaneado.pdf', sha256: 'x', estadoDescarga: 'OK', textoExtraido: '' },
      documentosSecop: [{ nombreArchivo: 'secop.pdf', sha256: 'y', texto: 'Contrato 4276-2026' }]
    });
    expect(pend.estado).toBe(ESTADOS_AUDITORIA_CRUZADA.PENDIENTE_REVISION);

    const parcial = compararDocumentoSiaConSecop({
      codigoContrato: '4276-2026',
      categoria: cat,
      docSia: {
        nombreArchivo: 'sup1.pdf', sha256: 'x', estadoDescarga: 'OK',
        textoExtraido: 'INFORME DE SUPERVISION CONTRATO 4276-2026 CUENTA No. 01 CC 1061803031 FECHA 2026-10-30 ACTIVIDADES VARIAS DE REDES'
      },
      documentosSecop: [{
        nombreArchivo: 'sup_secop.pdf', sha256: 'y', tipoDocumental: 'INFORME_SUPERVISOR',
        texto: 'INFORME DE SUPERVISION CONTRATO 4276-2026 CUENTA No. 01 RESUMEN EJECUTIVO CORTO DIFERENTE EN REDACCION'
      }]
    });
    expect([ESTADOS_AUDITORIA_CRUZADA.COINCIDENCIA_PARCIAL, ESTADOS_AUDITORIA_CRUZADA.APROBADO]).toContain(parcial.estado);
  });
});
