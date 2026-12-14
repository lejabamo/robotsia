/**
 * Worker: Generación de certificados Word y registro Excel (AGENT-02 sobre V2)
 *
 * Consume exclusivamente `datosContratoConsolidados` persistidos en SqliteExpedienteRepository.
 * Fail-Closed: jamás inventa campos ni sobrescribe documentos aprobados.
 */
const database = require('../config/database');
const queueManager = require('../queues/queue-manager');
const {
  createSharedRepositoryFromDatabaseModule,
  parseCuentaSolicitada
} = require('../v2/infrastructure/bridge/DocumentBrainBridge');
const {
  InstitutionalDocumentGenerator
} = require('../v2/infrastructure/documents/InstitutionalDocumentGenerator');

async function procesarCertificado(job, deps = {}) {
  const { solicitudId, generadoPor = 'sistema-worker' } = job.data;
  const solicitudesRepo = deps.solicitudes || database.solicitudes;
  const auditoriaRepo = deps.auditoria || database.auditoria;
  const transicionarFn = deps.transicionar || queueManager.transicionar;
  const repo = deps.expedienteRepository || createSharedRepositoryFromDatabaseModule(database);
  const dbInstance = deps.db || (typeof database.getDb === 'function' ? database.getDb() : null);

  await transicionarFn(solicitudId, 'generando_certificado');

  const solicitud = solicitudesRepo.obtener(solicitudId);
  if (!solicitud) {
    throw new Error(`SOLICITUD_NOT_FOUND:${solicitudId}`);
  }

  const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
  const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
    || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

  const generator = deps.generator || new InstitutionalDocumentGenerator({
    db: dbInstance,
    storageRoot: deps.storageRoot
  });

  const resultado = generator.generarBorradores({
    solicitud,
    persistedExpediente: persisted,
    generadoPor,
    incluirExcel: true
  });

  if (!resultado.generado) {
    auditoriaRepo.registrar(
      solicitudId,
      'CERTIFICADO',
      'CERTIFICADO_BLOQUEADO_FALTANTES',
      `Generación bloqueada por faltantes/contradicciones: ${(resultado.faltantes || []).map(f => f.campo).join(', ')}`,
      'warn',
      null,
      { faltantes: resultado.faltantes, contradicciones: resultado.contradicciones }
    );
    await transicionarFn(solicitudId, 'requiere_correccion_documentos');
    return {
      exito: false,
      bloqueado: true,
      faltantes: resultado.faltantes,
      contradicciones: resultado.contradicciones
    };
  }

  const wordDoc = resultado.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
  if (wordDoc) {
    solicitudesRepo.setCertificado(solicitudId, wordDoc.rutaArchivo);
  }

  auditoriaRepo.registrar(
    solicitudId,
    'CERTIFICADO',
    'CERTIFICADO_BORRADOR_GENERADO',
    `Borrador Word/Excel v${resultado.versionDocumento} generado desde expediente V2`,
    'success',
    null,
    { versionDocumento: resultado.versionDocumento, documentos: resultado.documentos.map(d => d.nombreArchivo) }
  );

  await transicionarFn(solicitudId, 'certificado_generado');

  return {
    exito: true,
    bloqueado: false,
    versionDocumento: resultado.versionDocumento,
    documentos: resultado.documentos
  };
}

module.exports = { procesarCertificado };
