const { procesarDescargaSecop } = require('../../workers/secop-worker');
const secopDownload = require('../../playwright/secop-download');
const queueManager = require('../../queues/queue-manager');

// Mock dependencias
jest.mock('../../playwright/secop-download');
jest.mock('../../queues/queue-manager');
jest.mock('../../config/database', () => ({
  solicitudes: {},
  auditoria: {}
}));

describe('Contrato de Retorno SECOP Worker', () => {
  let prevBlock;
  let prevEnableSecop;

  beforeEach(() => {
    jest.clearAllMocks();
    prevBlock = process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    prevEnableSecop = process.env.ENABLE_SECOP_INTEGRATION;
    process.env.BLOCK_EXTERNAL_INTEGRATIONS = 'false';
    process.env.ENABLE_SECOP_INTEGRATION = 'true';
  });

  afterEach(() => {
    if (prevBlock === undefined) delete process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    else process.env.BLOCK_EXTERNAL_INTEGRATIONS = prevBlock;
    if (prevEnableSecop === undefined) delete process.env.ENABLE_SECOP_INTEGRATION;
    else process.env.ENABLE_SECOP_INTEGRATION = prevEnableSecop;
  });

  it('debe interpretar correctamente el resultado simulado con la propiedad descargasExitosas', async () => {
    // Configurar el mock para que devuelva el nuevo contrato
    const mockResultado = {
      exito: true,
      descargasExitosas: 14,
      totalDocumentos: 16,
      resultados: [],
      encontrados: 16,
      descargados: 14,
      fallidos: 2
    };
    
    secopDownload.descargarDocumentosSecop.mockResolvedValue(mockResultado);
    queueManager.transicionar.mockResolvedValue(true);

    const jobMock = {
      data: {
        solicitudId: 9,
        contrato: '1731-2026'
      }
    };

    // Ejecutar el worker
    const resultado = await procesarDescargaSecop(jobMock);

    // Verificar las aserciones sobre el contrato
    expect(resultado).toBeDefined();
    expect(resultado.descargasExitosas).toBe(14);
    expect(resultado.totalDocumentos).toBe(16);
    expect(resultado.exito).toBe(true);

    // Verificar que el worker haya llamado a transicionar con 'descarga_completada' y NO haya lanzado error
    expect(queueManager.transicionar).toHaveBeenCalledWith(9, 'descargando_secop');
    expect(queueManager.transicionar).toHaveBeenCalledWith(
      9,
      'descarga_completada',
      expect.objectContaining({ detenerTrasAnalisis: true })
    );
  });

  it('debe lanzar error formateado correctamente si exito es false', async () => {
    // Configurar el mock para que devuelva fallo
    const mockResultado = {
      exito: false,
      descargasExitosas: 0,
      totalDocumentos: 4,
      resultados: [],
      encontrados: 4,
      descargados: 0,
      fallidos: 4
    };
    
    secopDownload.descargarDocumentosSecop.mockResolvedValue(mockResultado);
    queueManager.transicionar.mockResolvedValue(true);

    const jobMock = {
      data: {
        solicitudId: 9,
        contrato: '1731-2026'
      }
    };

    // Ejecutar el worker y esperar error
    await expect(procesarDescargaSecop(jobMock))
      .rejects
      .toThrow('Descarga incompleta: 0/4 documentos');
  });
});
