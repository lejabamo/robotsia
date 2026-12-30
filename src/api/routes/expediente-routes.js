/**
 * Rutas REST Interactivas del Expediente Documental V2 (RobotSIA 2.1 RC1)
 *
 * Reutiliza estrictamente:
 * - SqliteExpedienteRepository (única fuente de verdad V2)
 * - DocumentBrainBridge (aislamiento de rutas, Gate Fail-Closed, utilidades)
 * - BullMQ queue-manager (procesamiento real en workers, sin scripts externos)
 * - Middleware JWT + requiereRol (autorización por rol)
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { parseMultipartPdfUpload, isPdfBuffer } = require('../../utils/multipart-pdf');
const { normalizeUtcTimestamp } = require('../../utils/time');
const { normalizeSolicitudRecord } = require('../../utils/expediente-view-helpers');
const { getIntegrationStatus, isRestrictedEnvironment, evaluateSiaAccess } = require('../../config/integration-controls');
const { ROLE_LABELS, PERMISSION_ROLES } = require('../middleware/auth');
const emailService = require('../../services/email-service');
const {
  InstitutionalDocumentGenerator,
  evaluarYPrepararDatosDocumentales
} = require('../../v2/infrastructure/documents/InstitutionalDocumentGenerator');
const {
  createSharedRepositoryFromDatabaseModule,
  resolveSolicitudDownloadDir,
  listSolicitudLocalPdfs,
  validatePathWithinRoot,
  parseCuentaSolicitada,
  evaluarGateCargaSia
} = require('../../v2/infrastructure/bridge/DocumentBrainBridge');
const {
  construirResumenTramite,
  esNombreContratistaValido
} = require('../../v2/core/expediente/domain/valueObjects/CuentaCobroPolicy');
const {
  validarRequisitosSiaObserva
} = require('../../v2/application/ValidarRequisitosSiaObservaService');

function createExpedienteRouter({
  database,
  queueManager,
  auth,
  requiereRol,
  io = null,
  downloadsRoot = path.resolve(__dirname, '../../../downloads'),
  getRepository = null
}) {
  const router = express.Router();
  const solicitudesRepo = database.solicitudes;
  const auditoriaRepo = database.auditoria;
  const resolveRepo = () => (getRepository ? getRepository() : createSharedRepositoryFromDatabaseModule(database));

  const normContratoKey = (codigo) => String(codigo || '').trim().toUpperCase().replace(/\s+/g, '');

  const extraerContratistaDesdeSnapshot = (snap) => {
    const campo = snap?.datosContratoConsolidados?.campos?.contratista;
    if (!campo) return null;
    const raw = campo.valorNormalizado || campo.valorOriginal || null;
    if (!esNombreContratistaValido(raw)) return null;
    return {
      contratista: String(raw).replace(/\s+/g, ' ').trim(),
      verificado: campo.estadoValidacion === 'VERIFIED',
      fuente: campo.fuentePrimaria?.tipoDocumental || 'CONSOLIDADO_V2'
    };
  };

  const resolverContratistaOficialContrato = (codigoContrato, snapActual = null, solicitudActual = null) => {
    const targetKey = normContratoKey(codigoContrato);
    if (!targetKey) {
      return { contratista: null, encontrado: false, verificado: false, fuente: null };
    }

    // 1. Snapshot actual del mismo contrato (si coincide exactamente)
    if (snapActual && (!snapActual.codigoContrato || normContratoKey(snapActual.codigoContrato) === targetKey)) {
      const fromSnap = extraerContratistaDesdeSnapshot(snapActual);
      if (fromSnap) {
        return { ...fromSnap, encontrado: true };
      }
    }

    // 2. Expedientes persistidos en BD estrictamente para ese mismo contrato (priorizando verificado)
    const db = typeof database.getDb === 'function' ? database.getDb() : null;
    if (db) {
      try {
        const expRows = db.prepare(
          "SELECT analysis_snapshot_json FROM expedientes_sia WHERE UPPER(REPLACE(TRIM(codigo_contrato), ' ', '')) = ? ORDER BY updated_at DESC LIMIT 5"
        ).all(targetKey);
        let fallbackNoVerificado = null;
        for (const r of expRows) {
          if (!r?.analysis_snapshot_json) continue;
          const parsed = JSON.parse(r.analysis_snapshot_json);
          const fromExp = extraerContratistaDesdeSnapshot(parsed);
          if (fromExp) {
            if (fromExp.verificado) {
              return { ...fromExp, encontrado: true };
            }
            if (!fallbackNoVerificado) {
              fallbackNoVerificado = { ...fromExp, encontrado: true };
            }
          }
        }
        if (fallbackNoVerificado) return fallbackNoVerificado;
      } catch (_e) {}
    }

    // 3. Solicitud actual (si coincide) o solicitudes previas del mismo contrato exacto
    if (solicitudActual && normContratoKey(solicitudActual.contrato) === targetKey && esNombreContratistaValido(solicitudActual.contratista)) {
      return {
        contratista: String(solicitudActual.contratista).replace(/\s+/g, ' ').trim(),
        encontrado: true,
        verificado: false,
        fuente: 'REGISTRO_SOLICITUD'
      };
    }

    if (db) {
      try {
        const solRows = db.prepare(
          "SELECT contratista FROM solicitudes WHERE UPPER(REPLACE(TRIM(contrato), ' ', '')) = ? ORDER BY id DESC LIMIT 10"
        ).all(targetKey);
        for (const r of solRows) {
          if (esNombreContratistaValido(r?.contratista)) {
            return {
              contratista: String(r.contratista).replace(/\s+/g, ' ').trim(),
              encontrado: true,
              verificado: false,
              fuente: 'REGISTRO_SOLICITUD'
            };
          }
        }
      } catch (_e) {}
    }

    return { contratista: null, encontrado: false, verificado: false, fuente: null };
  };

  const emitUpdate = (solicitudId, extra = {}) => {
    const s = solicitudesRepo.obtener(solicitudId);
    if (!s) return;
    if (io) {
      io.emit('solicitud:updated', {
        solicitudId: s.id,
        estadoNuevo: s.estado,
        fase: s.fase_actual,
        progreso: s.progreso,
        descripcion: extra.descripcion || s.estado,
        ...extra,
        timestamp: new Date().toISOString()
      });
    }
  };

  async function enqueueRealDocumentAnalysis(solicitud, reqUser, { motivoEvento = 'ANALISIS_DOCUMENTAL_SOLICITADO', allowWhenActive = false } = {}) {
    const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
    const downloadDir = resolveSolicitudDownloadDir({
      downloadsRoot,
      solicitudId: solicitud.id,
      contrato: solicitud.contrato,
      numeroCuentaSolicitada: cuentaNum,
      fallbackLegacy: true
    });

    const localPdfs = listSolicitudLocalPdfs(downloadDir);
    if (localPdfs.length === 0) {
      const err = new Error('No hay archivos PDF adjuntos para esta solicitud. Incorpore al menos un PDF antes de analizar.');
      err.statusCode = 400;
      throw err;
    }

    // Limpiar error previo si se está recuperando una solicitud fallida y transicionar a validando_pdfs
    if (solicitud.estado === 'error') {
      solicitudesRepo.actualizarEstado(solicitud.id, 'validando_pdfs', 'validacion', 40);
      auditoriaRepo.registrar(
        solicitud.id,
        'VALIDACION',
        'SOLICITUD_RECUPERADA',
        `Solicitud recuperada desde estado error por ${reqUser.email}`,
        'info',
        reqUser.id
      );
    } else if (solicitud.estado !== 'validando_pdfs') {
      await queueManager.transicionar(solicitud.id, 'validando_pdfs', null, { skipNextQueue: true });
    }

    auditoriaRepo.registrar(
      solicitud.id,
      'VALIDACION',
      motivoEvento,
      `Análisis documental V2 encolado por ${reqUser.email} sobre ${localPdfs.length} PDF(s)`,
      'info',
      reqUser.id,
      { totalPdfs: localPdfs.length, cuenta: cuentaNum }
    );

    if (typeof queueManager.buscarJobActivoOEnEsperaPorSolicitud === 'function') {
      const existingJob = await queueManager.buscarJobActivoOEnEsperaPorSolicitud('pdf-validation', solicitud.id, {
        includeActive: !allowWhenActive
      });
      if (existingJob) {
        emitUpdate(solicitud.id, { descripcion: 'Análisis documental V2 ya en curso' });
        return { jobId: existingJob.id, totalPdfs: localPdfs.length, downloadDir, alreadyQueued: true };
      }
    }

    const job = await queueManager.agregarJob(
      'pdf-validation',
      {
        solicitudId: solicitud.id,
        contrato: solicitud.contrato,
        numeroCuentaSolicitada: cuentaNum,
        cuentasSolicitadas: solicitud.numero_pago,
        downloadDir,
        detenerTrasAnalisis: true,
        disparadoPor: reqUser.email,
        requestedAt: new Date().toISOString()
      },
      {
        jobId: `pdf-val-sol${solicitud.id}-${Date.now()}`
      }
    );

    emitUpdate(solicitud.id, { descripcion: 'Análisis documental V2 en curso' });
    return { jobId: job.id, totalPdfs: localPdfs.length, downloadDir };
  }

  // =========================================================================
  // 0. Configuración pública mínima para pantalla de login (cero secretos)
  // =========================================================================
  router.get('/config/public', (req, res) => {
    const status = getIntegrationStatus();
    const restringido = isRestrictedEnvironment();
    res.json({
      exito: true,
      data: {
        entorno: status.entorno,
        esPreproduccion: status.entorno === 'preprod',
        mostrarCredencialesDemo: !restringido,
        bloqueoMaestro: status.bloqueoMaestro
      }
    });
  });

  // =========================================================================
  // 1. Configuración de runtime segura (entorno, controles granulares reales, rol)
  // =========================================================================
  router.get('/config/runtime', auth, (req, res) => {
    const intStatus = getIntegrationStatus();
    const rol = req.user.rol;
    const puedeOperar = PERMISSION_ROLES.OPERATE_TRAMITE.includes(rol);
    const puedeVerDiagnostico = PERMISSION_ROLES.TECHNICAL_DIAGNOSTICS.includes(rol);
    const puedeGestionarUsuarios = PERMISSION_ROLES.MANAGE_USERS.includes(rol);

    res.json({
      exito: true,
      data: {
        entorno: intStatus.entorno,
        esPreproduccion: intStatus.entorno === 'preprod',
        integracionesExternasBloqueadas: intStatus.bloqueoMaestro,
        simulationMode: process.env.SIMULATION_MODE === 'true',
        emailPollingDeshabilitado: !intStatus.emailImap,
        integraciones: {
          bloqueoMaestro: intStatus.bloqueoMaestro,
          emailImap: intStatus.emailImap,
          emailSmtp: intStatus.emailSmtp,
          secop: intStatus.secop,
          siaNavegacion: intStatus.siaNavegacion,
          siaCargaReal: intStatus.siaCargaReal,
          siaDryRun: intStatus.siaDryRun,
          destinatariosPermitidosCount: puedeVerDiagnostico ? intStatus.destinatariosPermitidosCount : undefined,
          configWarnings: puedeVerDiagnostico ? intStatus.configWarnings : []
        },
        maxUploadFileMb: 25,
        maxUploadFiles: 50,
        permisos: {
          puedeOperar,
          puedeVerDiagnostico,
          puedeGestionarUsuarios
        },
        usuario: {
          id: req.user.id,
          email: req.user.email,
          nombre: req.user.nombre,
          rol,
          rolLabel: ROLE_LABELS[rol] || rol
        }
      }
    });
  });

  // =========================================================================
  // 2. Expediente documental interactivo V2 completo
  // =========================================================================
  router.get('/solicitudes/:id/expediente', auth, async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      if (Number.isNaN(solicitudId)) {
        return res.status(400).json({ error: 'ID de solicitud inválido' });
      }

      const rawSolicitud = solicitudesRepo.obtener(solicitudId);
      if (!rawSolicitud) {
        return res.status(404).json({ error: 'Solicitud no encontrada' });
      }
      const dbInstance = typeof database.getDb === 'function' ? database.getDb() : null;
      const solicitud = normalizeSolicitudRecord(rawSolicitud, dbInstance);

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const downloadDir = resolveSolicitudDownloadDir({
        downloadsRoot,
        solicitudId,
        contrato: solicitud.contrato,
        numeroCuentaSolicitada: cuentaNum,
        fallbackLegacy: true
      });
      const archivosLocales = listSolicitudLocalPdfs(downloadDir).map(f => ({
        nombreArchivo: f.nombreArchivo,
        tamanoBytes: f.tamanoBytes,
        hashFisico: f.hashFisico,
        modificadoEn: normalizeUtcTimestamp(f.modificadoEn)
      }));

      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const obtenerVerificacionSiaConSecuencia = () => {
        const verif = database.siaVerificaciones.obtenerUltimaPorSolicitud(solicitudId, solicitud.contrato);
        if (verif && verif.consultado && !verif.validacionRequisitosSia) {
          const hist = typeof solicitudesRepo.listarPorContrato === 'function'
            ? solicitudesRepo.listarPorContrato(solicitud.contrato).filter(x => Number(x.id) !== Number(solicitudId))
            : [];
          verif.validacionRequisitosSia = validarRequisitosSiaObserva({
            codigoContrato: solicitud.contrato,
            contratoExisteEnSia: verif.existe,
            siaIdc: verif.siaIdc,
            cuentasSolicitadas: solicitud.numero_pago,
            historialCobros: hist,
            documentosLegalidadAnexados: verif.documentosLegalidadAnexados || []
          });
        }
        return verif;
      };

      if (!persisted) {
        const infoContratista = resolverContratistaOficialContrato(solicitud.contrato, null, solicitud);
        const resumenTramite = construirResumenTramite({
          codigoContrato: solicitud.contrato,
          contratista: infoContratista.contratista,
          contratistaVerificado: infoContratista.verificado,
          fuenteContratista: infoContratista.fuente,
          cuentasSolicitadas: solicitud.numero_pago,
          analizado: false,
          enProceso: ['descargando_secop', 'validando_pdfs'].includes(solicitud.estado)
        });
        return res.json({
          exito: true,
          data: {
            solicitud: {
              id: solicitud.id,
              contrato: solicitud.contrato,
              contratista: infoContratista.contratista || solicitud.contratista,
              contratistaOficial: infoContratista.contratista,
              contratistaVerificado: infoContratista.verificado,
              correo: solicitud.correo_solicitante,
              numeroCuenta: cuentaNum,
              numeroPago: solicitud.numero_pago,
              numeroActa: solicitud.numero_acta,
              origenDocumental: solicitud.origen_documental || 'SECOP',
              estado: solicitud.estado,
              faseActual: solicitud.fase_actual,
              progreso: solicitud.progreso,
              etapaBloqueoIntegracion: solicitud.etapa_bloqueo_integracion || null,
              errores: solicitud.errores || null
            },
            resumenTramite,
            verificacionSia: obtenerVerificacionSiaConSecuencia(),
            almacenamiento: {
              carpetaAislada: path.basename(downloadDir),
              totalPdfsLocales: archivosLocales.length,
              archivosLocales
            },
            analizado: false,
            expediente: null,
            cobertura: null,
            completitud: null,
            aptitudSia: null,
            inventarioFisico: [],
            segmentosLogicos: [],
            seleccionActivaPorSlot: {},
            conflictosPendientes: [],
            documentosFaltantes: [],
            documentosPendientesOcr: [],
            datosContratoConsolidados: null,
            decisionesHumanas: [],
            anomalias: [],
            operacionesCarga: [],
            integracionesExternasBloqueadas: process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true'
          }
        });
      }

      const snap = persisted.analysisSnapshot || {};
      const evalEstado = snap.evaluacionEstado || {};
      const derivadosByOrig = new Map((persisted.archivosDerivados || []).map(d => [d.hashOriginal, d]));
      const archivoNameByHash = new Map();

      const rawFisicos = Array.isArray(snap.archivosFisicos) && snap.archivosFisicos.length > 0
        ? snap.archivosFisicos
        : (persisted.archivosFisicos || []).map(r => ({
            hashFisico: r.hash_fisico,
            storageLocator: r.storage_locator,
            tamanoBytes: r.tamano_bytes,
            paginas: r.paginas,
            excedeLimiteTamano: Boolean(r.excede_limite_tamano),
            processingType: r.processing_type,
            extractionStatus: r.extraction_status,
            tipoPrimario: r.tipo_primario,
            esDocumentoCompuesto: Boolean(r.es_compuesto),
            scoreHeuristico: r.score_heuristico,
            esDuplicadoFisico: Boolean(r.es_duplicado_fisico),
            securityFlags: r.security_flags_json ? JSON.parse(r.security_flags_json) : [],
            warnings: r.warnings_json ? JSON.parse(r.warnings_json) : []
          }));

      const inventarioFisico = rawFisicos.map(a => {
        const hash = a.hashFisico || a.hash_fisico || '';
        const locator = a.storageLocator || a.storage_locator || '';
        const nombreArchivo = path.basename(locator || `${hash.slice(0, 12)}.pdf`);
        if (hash && !archivoNameByHash.has(hash)) {
          archivoNameByHash.set(hash, nombreArchivo);
        }
        const drv = derivadosByOrig.get(hash) || null;
        return {
          hashFisico: hash,
          nombreArchivo,
          tamanoBytes: a.tamanoBytes,
          paginas: a.paginas,
          excedeLimiteTamano: a.excedeLimiteTamano,
          processingType: a.processingType,
          extractionStatus: a.extractionStatus,
          tipoPrimario: a.tipoPrimario,
          esDocumentoCompuesto: a.esDocumentoCompuesto,
          scoreHeuristico: a.scoreHeuristico,
          esDuplicadoFisico: a.esDuplicadoFisico,
          securityFlags: a.securityFlags || [],
          warnings: a.warnings || [],
          ocrMetadata: a.ocrMetadata || null,
          derivado: drv ? {
            hashDerivado: drv.hashDerivado,
            metodoTransformacion: drv.metodoTransformacion,
            tamanoDerivadoBytes: drv.tamanoDerivadoBytes,
            integridadDerivadoOk: drv.integridadDerivadoOk,
            cumpleLimiteTamano: drv.cumpleLimiteTamano
          } : null
        };
      });

      const rawSegmentos = Array.isArray(snap.segmentosLogicos) && snap.segmentosLogicos.length > 0
        ? snap.segmentosLogicos
        : (persisted.segmentosLogicos || []).map(r => ({
            segmentId: r.segment_id,
            hashFisico: r.hash_fisico,
            tipoDocumental: r.tipo_documental,
            esSegmentoPrimario: Boolean(r.es_segmento_primario),
            esDeDocumentoCompuesto: Boolean(r.es_de_compuesto),
            paginasDetectadas: r.paginas_json ? JSON.parse(r.paginas_json) : [],
            paginaInicio: r.pagina_inicio,
            paginaFin: r.pagina_fin,
            limitesDeterminados: Boolean(r.limites_determinados),
            numeroSoporte: r.numero_soporte,
            identidadContractual: r.identidad_contractual,
            codigoContratoDetectado: r.codigo_contrato_detectado,
            numeroCuentaDetectada: r.numero_cuenta_detectada,
            origenPertinenciaCuenta: r.origen_pertinencia_cuenta,
            periodoDesde: r.periodo_desde,
            periodoHasta: r.periodo_hasta,
            acreditadoParaRequisito: Boolean(r.acreditado_para_requisito),
            evidencias: r.evidencias_json ? JSON.parse(r.evidencias_json) : [],
            contradicciones: r.contradicciones_json ? JSON.parse(r.contradicciones_json) : [],
            warnings: r.warnings_json ? JSON.parse(r.warnings_json) : []
          }));

      const segById = new Map();
      const segmentosLogicos = rawSegmentos.map(s => {
        const hash = s.hashFisico || s.hash_fisico || '';
        const item = {
          segmentId: s.segmentId,
          hashFisico: hash,
          nombreArchivo: archivoNameByHash.get(hash) || `${hash.slice(0, 12)}.pdf`,
          tipoDocumental: s.tipoDocumental,
          esSegmentoPrimario: s.esSegmentoPrimario,
          esDeDocumentoCompuesto: s.esDeDocumentoCompuesto,
          paginasDetectadas: s.paginasDetectadas || [],
          paginaInicio: s.paginaInicio,
          paginaFin: s.paginaFin,
          limitesDeterminados: s.limitesDeterminados,
          numeroSoporte: s.numeroSoporte,
          identidadContractual: s.identidadContractual,
          codigoContratoDetectado: s.codigoContratoDetectado,
          numeroCuentaDetectada: s.numeroCuentaDetectada,
          origenPertinenciaCuenta: s.origenPertinenciaCuenta,
          periodoDesde: s.periodoDesde,
          periodoHasta: s.periodoHasta,
          acreditadoParaRequisito: s.acreditadoParaRequisito,
          evidencias: s.evidencias || [],
          contradicciones: s.contradicciones || [],
          warnings: s.warnings || []
        };
        segById.set(s.segmentId, item);
        return item;
      });

      const enrichCandidate = (cand) => {
        if (!cand) return null;
        const seg = segById.get(cand.segmentId);
        const phys = inventarioFisico.find(p => p.hashFisico === cand.hashFisico);
        return {
          ...cand,
          nombreArchivo: archivoNameByHash.get(cand.hashFisico) || path.basename(cand.storageLocator || 'documento.pdf'),
          tamanoBytes: phys?.tamanoBytes || null,
          paginasArchivo: phys?.paginas || null,
          paginasDetectadas: seg?.paginasDetectadas || [],
          evidencias: seg?.evidencias || [],
          periodoDesde: seg?.periodoDesde || null,
          periodoHasta: seg?.periodoHasta || null,
          numeroCuentaDetectada: seg?.numeroCuentaDetectada ?? null,
          origenPertinenciaCuenta: seg?.origenPertinenciaCuenta || null,
          identidadContractual: seg?.identidadContractual || cand.identidadContractual || null
        };
      };

      const seleccionActivaPorSlot = {};
      const documentosFaltantes = [];
      const conflictosPendientes = [];

      for (const [slotKey, slotInfo] of Object.entries(snap.seleccionActivaPorSlot || {})) {
        const enriched = {
          ...slotInfo,
          activo: enrichCandidate(slotInfo.activo),
          candidatos: (slotInfo.candidatos || []).map(enrichCandidate)
        };
        seleccionActivaPorSlot[slotKey] = enriched;

        if (slotInfo.esObligatorio && (slotInfo.estadoSlot === 'MISSING' || slotInfo.estadoSlot === 'MISSING_MANDATORY' || slotInfo.estadoSlot === 'UNVERIFIED_CONTRACT_IDENTITY')) {
          documentosFaltantes.push({
            slotKey,
            tipoDocumental: slotInfo.tipoDocumental,
            estadoSlot: slotInfo.estadoSlot,
            motivoBloqueo: slotInfo.motivoBloqueo
          });
        }
        if (slotInfo.estadoSlot === 'VERSION_CONFLICT_REQUIRES_REVIEW') {
          conflictosPendientes.push({
            slotKey,
            tipoDocumental: slotInfo.tipoDocumental,
            cardinalidad: slotInfo.cardinalidad,
            esObligatorio: slotInfo.esObligatorio,
            motivoBloqueo: slotInfo.motivoBloqueo,
            candidatos: enriched.candidatos
          });
        }
      }

      const documentosPendientesOcr = inventarioFisico.filter(
        f => f.extractionStatus === 'NEEDS_OCR' || f.tipoPrimario === 'INDETERMINADO_SIN_TEXTO'
      );

      const decisionesHumanas = (persisted.decisionesHumanas || []).map(d => ({
        ...d,
        fechaDecision: normalizeUtcTimestamp(d.fechaDecision)
      }));

      const autorizacionVigente = decisionesHumanas.find(
        d => d.tipoDecision === 'AUTORIZACION_CARGA_SIA'
          && d.versionAfectada === persisted.versionConcurrencia
          && d.responsable
          && d.motivo
      ) || null;

      const infoContratista = resolverContratistaOficialContrato(solicitud.contrato, snap, solicitud);
      const resumenTramite = construirResumenTramite({
        codigoContrato: solicitud.contrato,
        contratista: infoContratista.contratista,
        contratistaVerificado: infoContratista.verificado,
        fuenteContratista: infoContratista.fuente,
        cuentasSolicitadas: solicitud.numero_pago,
        analizado: true,
        completo: Boolean(evalEstado.completitudFinal?.completo),
        bloqueado: Boolean(evalEstado.completitudFinal?.bloqueado),
        enProceso: ['descargando_secop', 'validando_pdfs'].includes(solicitud.estado)
      });

      res.json({
        exito: true,
        data: {
          solicitud: {
            id: solicitud.id,
            contrato: solicitud.contrato,
            contratista: infoContratista.contratista || solicitud.contratista,
            contratistaOficial: infoContratista.contratista,
            contratistaVerificado: infoContratista.verificado,
            correo: solicitud.correo_solicitante,
            numeroCuenta: cuentaNum,
            numeroPago: solicitud.numero_pago,
            numeroActa: solicitud.numero_acta,
            origenDocumental: solicitud.origen_documental || 'SECOP',
            estado: solicitud.estado,
            faseActual: solicitud.fase_actual,
            progreso: solicitud.progreso,
            etapaBloqueoIntegracion: solicitud.etapa_bloqueo_integracion || null,
            errores: solicitud.errores || null
          },
          resumenTramite,
          verificacionSia: obtenerVerificacionSiaConSecuencia(),
          almacenamiento: {
            carpetaAislada: path.basename(downloadDir),
            totalPdfsLocales: archivosLocales.length,
            archivosLocales
          },
          analizado: true,
          expediente: {
            expedienteId: persisted.expediente.id,
            codigoContrato: persisted.codigoContrato,
            numeroCuenta: persisted.numeroCuenta,
            versionConcurrencia: persisted.versionConcurrencia,
            snapshotHash: persisted.snapshotHash,
            estadoAgregado: persisted.expediente.estado,
            completo: Boolean(evalEstado.completitudFinal?.completo),
            bloqueado: Boolean(evalEstado.completitudFinal?.bloqueado),
            aptoTecnicoParaCarga: Boolean(evalEstado.aptitudCargaSia?.aptoTecnicoParaCarga),
            autorizadoParaSia: Boolean(autorizacionVigente),
            updatedAt: normalizeUtcTimestamp(persisted.updatedAt)
          },
          cobertura: evalEstado.coberturaRequisitos || null,
          completitud: evalEstado.completitudFinal || null,
          pertinenciaContractual: evalEstado.pertinenciaContractual || null,
          pertinenciaCuenta: evalEstado.pertinenciaCuenta || null,
          integridadEvidencias: evalEstado.integridadEvidencias || null,
          aptitudSia: {
            ...(evalEstado.aptitudCargaSia || {}),
            autorizacionVigente
          },
          inventarioFisico,
          segmentosLogicos,
          seleccionActivaPorSlot,
          conflictosPendientes,
          documentosFaltantes,
          documentosPendientesOcr,
          datosContratoConsolidados: snap.datosContratoConsolidados || null,
          decisionesHumanas,
          anomalias: persisted.anomalias || [],
          operacionesCarga: persisted.operacionesCarga || [],
          integracionesExternasBloqueadas: process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true'
        }
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 2b. Identificación automática de contratista y resumen de cuentas por contrato
  // =========================================================================
  router.get('/contratos/:codigo/info', auth, async (req, res) => {
    try {
      const codigo = String(req.params.codigo || '').trim();
      if (!codigo) {
        return res.status(400).json({ error: 'Código de contrato requerido' });
      }
      const info = resolverContratistaOficialContrato(codigo, null, null);
      const resumenTramite = construirResumenTramite({
        codigoContrato: codigo,
        contratista: info.contratista,
        contratistaVerificado: info.verificado,
        fuenteContratista: info.fuente,
        cuentasSolicitadas: req.query.cuentas || ''
      });
      res.json({
        exito: true,
        data: {
          contrato: codigo,
          contratista: info.contratista,
          contratistaEncontrado: info.encontrado,
          contratistaVerificado: info.verificado,
          fuenteContratista: info.fuente,
          advertenciaContratista: resumenTramite.advertenciaContratista,
          resumenTramite
        }
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 3. Carga múltiple de PDFs aislada por solicitud, contrato y cuenta
  // =========================================================================
  router.post('/solicitudes/:id/documentos', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const { files } = await parseMultipartPdfUpload(req);
      if (!files || files.length === 0) {
        return res.status(400).json({ error: 'Debe adjuntar al menos un archivo PDF válido' });
      }

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const targetDir = resolveSolicitudDownloadDir({
        downloadsRoot,
        solicitudId,
        contrato: solicitud.contrato,
        numeroCuentaSolicitada: cuentaNum,
        createIfMissing: true,
        fallbackLegacy: false
      });

      const existing = listSolicitudLocalPdfs(targetDir);
      const existingHashes = new Set(existing.map(e => e.hashFisico));

      const guardados = [];
      const duplicadosOmitidos = [];

      for (const file of files) {
        if (existingHashes.has(file.sha256)) {
          duplicadosOmitidos.push({ nombreArchivo: file.safeName, hashFisico: file.sha256 });
          continue;
        }

        let finalName = file.safeName;
        let destPath = validatePathWithinRoot(path.join(targetDir, finalName), targetDir);
        if (fs.existsSync(destPath)) {
          const base = finalName.replace(/\.pdf$/i, '');
          finalName = `${base}_${file.sha256.slice(0, 8)}.pdf`;
          destPath = validatePathWithinRoot(path.join(targetDir, finalName), targetDir);
        }

        fs.writeFileSync(destPath, file.buffer);
        existingHashes.add(file.sha256);
        guardados.push({
          nombreArchivo: finalName,
          tamanoBytes: file.sizeBytes,
          hashFisico: file.sha256
        });
      }

      const totalEnCarpeta = listSolicitudLocalPdfs(targetDir).length;
      auditoriaRepo.registrar(
        solicitudId,
        'DOCUMENTOS',
        'DOCUMENTOS_CARGADOS_MANUALMENTE',
        `${req.user.email} incorporó ${guardados.length} PDF(s) (${duplicadosOmitidos.length} duplicados omitidos). Total en expediente: ${totalEnCarpeta}`,
        'info',
        req.user.id,
        { guardados: guardados.map(g => g.nombreArchivo), duplicadosOmitidos: duplicadosOmitidos.length }
      );

      emitUpdate(solicitudId, { descripcion: `${guardados.length} PDF(s) incorporados al expediente` });

      res.json({
        exito: true,
        mensaje: `${guardados.length} archivo(s) PDF incorporados correctamente`,
        guardados,
        duplicadosOmitidos,
        totalEnCarpeta
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 4. Visualización segura de PDF (aislada por solicitud y hash SHA-256)
  // =========================================================================
  router.get('/solicitudes/:id/documentos/:hash/ver', auth, async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const hash = String(req.params.hash || '').toLowerCase();
      if (Number.isNaN(solicitudId) || !/^[a-f0-9]{64}$/.test(hash)) {
        return res.status(400).json({ error: 'Identificador de documento inválido' });
      }

      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const downloadDir = resolveSolicitudDownloadDir({
        downloadsRoot,
        solicitudId,
        contrato: solicitud.contrato,
        numeroCuentaSolicitada: cuentaNum,
        fallbackLegacy: true
      });

      // 1. Buscar exclusivamente dentro de la carpeta asignada a la solicitud o sus registros V2
      let candidatePath = null;
      const localMatch = listSolicitudLocalPdfs(downloadDir).find(f => f.hashFisico === hash);
      if (localMatch) {
        candidatePath = localMatch.ruta;
      } else {
        const repo = resolveRepo();
        const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
          || (await repo.obtenerAnalisisPorSolicitud(solicitudId));
        if (persisted) {
          const phys = (persisted.archivosFisicos || []).find(a => (a.hashFisico || a.hash_fisico) === hash);
          const loc = phys && (phys.storageLocator || phys.storage_locator);
          if (loc) {
            candidatePath = loc;
          }
        }
      }

      if (!candidatePath || !fs.existsSync(candidatePath)) {
        return res.status(404).json({ error: 'Documento no encontrado en esta solicitud' });
      }

      const safePath = validatePathWithinRoot(candidatePath, downloadsRoot);
      const head = Buffer.alloc(5);
      const fd = fs.openSync(safePath, 'r');
      try {
        fs.readSync(fd, head, 0, 5, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (!isPdfBuffer(head)) {
        return res.status(400).json({ error: 'El archivo no tiene un encabezado PDF válido' });
      }

      const safeDownloadName = path.basename(safePath).replace(/[^A-Za-z0-9._ -]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      fs.createReadStream(safePath).pipe(res);
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 5. Disparar análisis documental V2 real vía BullMQ (sin SECOP II)
  // =========================================================================
  router.post('/solicitudes/:id/analizar', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const result = await enqueueRealDocumentAnalysis(solicitud, req.user, {
        motivoEvento: 'ANALISIS_DOCUMENTAL_SOLICITADO'
      });

      res.json({
        exito: true,
        mensaje: `Análisis documental V2 encolado sobre ${result.totalPdfs} archivo(s) PDF`,
        jobId: result.jobId,
        totalPdfs: result.totalPdfs
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 6. Resolver conflicto de versiones mediante decisión humana justificada
  // =========================================================================
  router.post('/solicitudes/:id/conflictos/resolver', auth, requiereRol('admin', 'supervisor', 'ingeniero', 'operador'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const { slotKey, hashSeleccionado, motivo, autoReanalizar = true } = req.body || {};

      if (!slotKey || !hashSeleccionado || !motivo || String(motivo).trim().length < 8) {
        return res.status(400).json({
          error: 'Se requiere slotKey, hashSeleccionado y una justificación mínima de 8 caracteres'
        });
      }

      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const obtenerVerificacionSiaConSecuencia = () => {
        const verif = database.siaVerificaciones.obtenerUltimaPorSolicitud(solicitudId, solicitud.contrato);
        if (verif && verif.consultado && !verif.validacionRequisitosSia) {
          const hist = typeof solicitudesRepo.listarPorContrato === 'function'
            ? solicitudesRepo.listarPorContrato(solicitud.contrato).filter(x => Number(x.id) !== Number(solicitudId))
            : [];
          verif.validacionRequisitosSia = validarRequisitosSiaObserva({
            codigoContrato: solicitud.contrato,
            contratoExisteEnSia: verif.existe,
            siaIdc: verif.siaIdc,
            cuentasSolicitadas: solicitud.numero_pago,
            historialCobros: hist,
            documentosLegalidadAnexados: verif.documentosLegalidadAnexados || []
          });
        }
        return verif;
      };

      if (!persisted) {
        return res.status(409).json({ error: 'Debe ejecutar el análisis documental antes de resolver conflictos' });
      }

      const slotInfo = persisted.analysisSnapshot?.seleccionActivaPorSlot?.[slotKey];
      if (!slotInfo) {
        return res.status(404).json({ error: `Slot documental no encontrado: ${slotKey}` });
      }

      const candidates = slotInfo.candidatos || [];
      const selected = candidates.find(c => c.hashFisico === hashSeleccionado);
      if (!selected) {
        return res.status(400).json({ error: 'El documento seleccionado no pertenece a las versiones candidatas del conflicto' });
      }

      const hashesEvaluados = candidates.map(c => c.hashFisico).sort();
      const hashesDescartados = hashesEvaluados.filter(h => h !== hashSeleccionado);
      const decisionId = `RES-${solicitudId}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      const decision = repo.registrarDecisionHumana({
        decisionId,
        expedienteId: persisted.expediente.id,
        tipoDecision: 'RESOLUCION_CONFLICTO_VERSION',
        responsable: req.user.email,
        fechaDecision: new Date().toISOString(),
        motivo: String(motivo).trim(),
        evidencia: {
          usuarioId: req.user.id,
          usuarioNombre: req.user.nombre,
          usuarioRol: req.user.rol,
          segmentIdSeleccionado: selected.segmentId
        },
        versionAfectada: persisted.versionConcurrencia,
        objetivoSlotOConflicto: slotKey,
        resolucion: {
          hashSeleccionado,
          segmentIdSeleccionado: selected.segmentId,
          hashesEvaluados,
          hashesDescartados
        }
      });

      auditoriaRepo.registrar(
        solicitudId,
        'DECISION_HUMANA',
        'CONFLICTO_VERSION_RESUELTO',
        `${req.user.nombre} (${req.user.email}) seleccionó versión válida para ${slotKey}: ${String(motivo).trim()}`,
        'success',
        req.user.id,
        { decisionId, slotKey, hashSeleccionado, versionAfectada: persisted.versionConcurrencia }
      );

      let reanalisis = null;
      if (autoReanalizar !== false) {
        reanalisis = await enqueueRealDocumentAnalysis(solicitud, req.user, {
          motivoEvento: 'REANALISIS_POST_RESOLUCION_CONFLICTO',
          allowWhenActive: true
        });
      }

      res.json({
        exito: true,
        mensaje: `Decisión humana registrada para ${slotKey}. ${reanalisis ? 'Reanálisis V2 encolado.' : ''}`,
        decision,
        reanalisis
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 6b. Verificar existencia del contrato en SIA Observa (solo lectura)
  // =========================================================================
  router.post('/solicitudes/:id/sia/verificar-existencia', auth, requiereRol('admin', 'supervisor', 'ingeniero', 'operador'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const siaAccess = evaluateSiaAccess({ requireRealUpload: false });
      if (!siaAccess.allowed || process.env.SIMULATION_MODE === 'true') {
        return res.status(409).json({
          error: `Integración SIA Observa deshabilitada (${siaAccess.code || 'SIMULATION_MODE'})`
        });
      }

      const job = await queueManager.agregarJob(
        'sia-upload',
        {
          solicitudId,
          contrato: solicitud.contrato,
          accion: 'verificar_existencia_sia',
          disparadoPor: req.user?.email || 'sistema'
        },
        { jobId: `sia-check-sol${solicitudId}-${Date.now()}` }
      );

      res.json({
        exito: true,
        jobId: job?.id || null,
        mensaje: `Verificación de existencia en SIA Observa iniciada para contrato ${solicitud.contrato}.`
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 7. Autorizar carga SIA (Fail-Closed: jamás elude controles del dominio V2)
  // =========================================================================
  router.post('/solicitudes/:id/autorizar-sia', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const { motivo } = req.body || {};
      if (!motivo || String(motivo).trim().length < 8) {
        return res.status(400).json({ error: 'Debe proporcionar una justificación mínima de 8 caracteres para autorizar la carga SIA' });
      }

      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const obtenerVerificacionSiaConSecuencia = () => {
        const verif = database.siaVerificaciones.obtenerUltimaPorSolicitud(solicitudId, solicitud.contrato);
        if (verif && verif.consultado && !verif.validacionRequisitosSia) {
          const hist = typeof solicitudesRepo.listarPorContrato === 'function'
            ? solicitudesRepo.listarPorContrato(solicitud.contrato).filter(x => Number(x.id) !== Number(solicitudId))
            : [];
          verif.validacionRequisitosSia = validarRequisitosSiaObserva({
            codigoContrato: solicitud.contrato,
            contratoExisteEnSia: verif.existe,
            siaIdc: verif.siaIdc,
            cuentasSolicitadas: solicitud.numero_pago,
            historialCobros: hist,
            documentosLegalidadAnexados: verif.documentosLegalidadAnexados || []
          });
        }
        return verif;
      };

      if (!persisted) {
        return res.status(409).json({
          error: 'No existe un análisis documental V2 persistido para esta solicitud',
          motivosBloqueo: ['EXPEDIENTE_NOT_ANALYZED']
        });
      }

      const evalEstado = persisted.analysisSnapshot?.evaluacionEstado || {};
      const motivos = [];
      if (!evalEstado.completitudFinal?.completo || evalEstado.completitudFinal?.bloqueado) {
        motivos.push(...(evalEstado.completitudFinal?.motivosBloqueo || ['EXPEDIENTE_INCOMPLETO']));
      }
      if (!evalEstado.aptitudCargaSia?.aptoTecnicoParaCarga) {
        motivos.push('NOT_TECHNICALLY_READY_FOR_SIA');
      }
      if ((evalEstado.conflictosPendientes || []).length > 0) {
        motivos.push('OPEN_VERSION_CONFLICTS');
      }
      if ((evalEstado.integridadEvidencias?.alertasSeguridad || 0) > 0) {
        motivos.push('OPEN_SECURITY_ALERTS');
      }
      if ((evalEstado.integridadEvidencias?.contradiccionesMateriales || 0) > 0) {
        motivos.push('OPEN_MATERIAL_CONTRADICTIONS');
      }

      const uniqueMotivos = Array.from(new Set(motivos));
      if (uniqueMotivos.length > 0) {
        auditoriaRepo.registrar(
          solicitudId,
          'DECISION_HUMANA',
          'AUTORIZACION_SIA_RECHAZADA',
          `Intento de autorización bloqueado por dominio V2 (${req.user.email}): ${uniqueMotivos.join(', ')}`,
          'warn',
          req.user.id,
          { expedienteId: persisted.expediente.id, motivosBloqueo: uniqueMotivos }
        );
        return res.status(409).json({
          error: 'El expediente aún no cumple las condiciones exigibles del dominio V2 para autorizar la carga SIA',
          motivosBloqueo: uniqueMotivos
        });
      }

      const decisionId = `AUTH-SIA-${solicitudId}-V${persisted.versionConcurrencia}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const decision = repo.registrarDecisionHumana({
        decisionId,
        expedienteId: persisted.expediente.id,
        tipoDecision: 'AUTORIZACION_CARGA_SIA',
        responsable: req.user.email,
        fechaDecision: new Date().toISOString(),
        motivo: String(motivo).trim(),
        evidencia: {
          usuarioId: req.user.id,
          usuarioNombre: req.user.nombre,
          usuarioRol: req.user.rol,
          snapshotHash: persisted.snapshotHash
        },
        versionAfectada: persisted.versionConcurrencia,
        objetivoSlotOConflicto: 'SIA_UPLOAD',
        resolucion: { autorizado: true, snapshotHash: persisted.snapshotHash }
      });

      auditoriaRepo.registrar(
        solicitudId,
        'DECISION_HUMANA',
        'AUTORIZACION_CARGA_SIA_REGISTRADA',
        `${req.user.nombre} (${req.user.email}) autorizó la carga SIA para ${persisted.expediente.id} (v${persisted.versionConcurrencia}): ${String(motivo).trim()}`,
        'success',
        req.user.id,
        { decisionId, expedienteId: persisted.expediente.id, versionConcurrencia: persisted.versionConcurrencia }
      );

      emitUpdate(solicitudId, { descripcion: 'Autorización humana de carga SIA registrada' });

      res.json({
        exito: true,
        mensaje: `Autorización de carga SIA registrada para versión v${persisted.versionConcurrencia}`,
        decision,
        integracionesExternasBloqueadas: process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true'
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 8. Reanudar / recuperar solicitud (análisis o carga SIA autorizada)
  // =========================================================================
  router.post('/solicitudes/:id/reanudar', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const { accion = 'auto' } = req.body || {};
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      if (solicitud.estado === 'finalizado' || solicitud.estado === 'rechazado') {
        return res.status(409).json({ error: `La solicitud está en estado terminal (${solicitud.estado}) y no puede reanudarse` });
      }

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const wantsSia = accion === 'cargar_sia' || (
        accion === 'auto'
        && persisted
        && persisted.analysisSnapshot?.evaluacionEstado?.aptitudCargaSia?.aptoTecnicoParaCarga
        && (persisted.decisionesHumanas || []).some(
          d => d.tipoDecision === 'AUTORIZACION_CARGA_SIA' && d.versionAfectada === persisted.versionConcurrencia
        )
      );

      if (wantsSia) {
        const gate = await evaluarGateCargaSia({
          solicitudId,
          codigoContrato: solicitud.contrato,
          numeroCuentaSolicitada: cuentaNum,
          expedienteId: persisted?.expediente?.id || null,
          expectedVersion: persisted?.versionConcurrencia ?? null,
          expectedSnapshotHash: persisted?.snapshotHash ?? null,
          allowedRootDir: downloadsRoot,
          repository: repo
        });

        if (!gate.permitido && !gate.yaCargado) {
          return res.status(409).json({
            error: 'El Gate Fail-Closed V2 impide ejecutar la carga SIA',
            motivosBloqueo: gate.motivosBloqueo
          });
        }

        if (typeof queueManager.buscarJobActivoOEnEsperaPorSolicitud === 'function') {
      const existingJob = await queueManager.buscarJobActivoOEnEsperaPorSolicitud('pdf-validation', solicitud.id, {
        includeActive: !allowWhenActive
      });
      if (existingJob) {
        emitUpdate(solicitud.id, { descripcion: 'Análisis documental V2 ya en curso' });
        return { jobId: existingJob.id, totalPdfs: localPdfs.length, downloadDir, alreadyQueued: true };
      }
    }

    const job = await queueManager.agregarJob(
          'sia-upload',
          {
            solicitudId,
            contrato: solicitud.contrato,
            expedienteId: gate.expedienteId,
            numeroCuentaSolicitada: cuentaNum,
            versionConcurrencia: gate.versionConcurrencia,
            snapshotHash: gate.snapshotHash,
            disparadoPor: req.user.email
          },
          { jobId: `sia-up-sol${solicitudId}-v${gate.versionConcurrencia}-${Date.now()}` }
        );

        auditoriaRepo.registrar(
          solicitudId,
          'CARGA_SIA',
          'CARGA_SIA_REANUDADA',
          `${req.user.email} reanudó la etapa de carga SIA para ${gate.expedienteId} (v${gate.versionConcurrencia})`,
          'info',
          req.user.id
        );

        return res.json({
          exito: true,
          accionEjecutada: 'sia-upload',
          jobId: job.id,
          integracionesExternasBloqueadas: process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true',
          mensaje: process.env.BLOCK_EXTERNAL_INTEGRATIONS === 'true'
            ? 'Etapa de carga SIA encolada. Con integraciones externas bloqueadas, el worker detendrá de forma segura en estado de integración deshabilitada.'
            : 'Carga SIA encolada correctamente.'
        });
      }

      // Si hay PDFs locales, recuperar reanalizando; si no hay PDFs, recuperar a pendiente_aprobacion
      const downloadDir = resolveSolicitudDownloadDir({
        downloadsRoot,
        solicitudId,
        contrato: solicitud.contrato,
        numeroCuentaSolicitada: cuentaNum,
        fallbackLegacy: true
      });
      const localPdfs = listSolicitudLocalPdfs(downloadDir);

      if (localPdfs.length > 0) {
        const resAnalisis = await enqueueRealDocumentAnalysis(solicitud, req.user, {
          motivoEvento: 'REANUDACION_ANALISIS_DOCUMENTAL'
        });
        return res.json({
          exito: true,
          accionEjecutada: 'pdf-validation',
          jobId: resAnalisis.jobId,
          totalPdfs: resAnalisis.totalPdfs,
          mensaje: `Solicitud recuperada y reanálisis V2 encolado (${resAnalisis.totalPdfs} PDFs)`
        });
      }

      // Recuperar solicitud bloqueada/fallida sin PDFs a estado inicial limpio para permitir adjuntar PDFs
      solicitudesRepo.actualizarEstado(solicitudId, 'pendiente_aprobacion', 'recepcion', 5);
      auditoriaRepo.registrar(
        solicitudId,
        'RECEPCION',
        'SOLICITUD_RECUPERADA',
        `Solicitud recuperada desde "${solicitud.estado}" a "pendiente_aprobacion" por ${req.user.email}. Lista para adjuntar PDFs.`,
        'info',
        req.user.id
      );
      emitUpdate(solicitudId, { descripcion: 'Solicitud recuperada — lista para adjuntar PDFs' });

      return res.json({
        exito: true,
        accionEjecutada: 'recuperar_sin_pdfs',
        mensaje: 'Solicitud recuperada a estado pendiente. Adjunte los archivos PDF para iniciar el análisis documental.'
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 10. AGENT-02: Generación Documental Word & Excel sobre V2
  // =========================================================================
  const createDocGenerator = () => {
    const dbInstance = typeof database.getDb === 'function' ? database.getDb() : null;
    return new InstitutionalDocumentGenerator({
      db: dbInstance,
      storageRoot: path.resolve(process.env.STORAGE_PATH || path.join(__dirname, '../../../storage'))
    });
  };

  router.get('/solicitudes/:id/documentos-generados', auth, async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      if (Number.isNaN(solicitudId)) return res.status(400).json({ error: 'ID inválido' });
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const prevalidacion = evaluarYPrepararDatosDocumentales({
        solicitud,
        persistedExpediente: persisted
      });

      const gen = createDocGenerator();
      const documentos = gen.listarDocumentos(solicitudId);

      res.json({
        exito: true,
        data: {
          prevalidacion,
          documentos
        }
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.post('/solicitudes/:id/documentos-generados/borrador', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      if (Number.isNaN(solicitudId)) return res.status(400).json({ error: 'ID inválido' });
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));

      const gen = createDocGenerator();
      const resultado = gen.generarBorradores({
        solicitud,
        persistedExpediente: persisted,
        generadoPor: req.user.email,
        incluirExcel: req.body?.incluirExcel !== false
      });

      if (!resultado.generado) {
        auditoriaRepo.registrar(
          solicitudId,
          'CERTIFICADO',
          'BORRADOR_BLOQUEADO_DATOS_INCOMPLETOS',
          `${req.user.email} intentó generar borrador documental, bloqueado por faltantes: ${(resultado.faltantes || []).map(f => f.campo).join(', ')}`,
          'warn',
          req.user.id,
          { faltantes: resultado.faltantes, contradicciones: resultado.contradicciones }
        );
        return res.status(422).json({
          exito: false,
          bloqueado: true,
          error: 'No se puede generar el certificado porque faltan datos obligatorios o existen contradicciones en el expediente V2.',
          faltantes: resultado.faltantes,
          contradicciones: resultado.contradicciones,
          advertencias: resultado.advertencias
        });
      }

      const wordDoc = resultado.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
      if (wordDoc) {
        solicitudesRepo.setCertificado(solicitudId, wordDoc.rutaArchivo);
      }

      auditoriaRepo.registrar(
        solicitudId,
        'CERTIFICADO',
        'BORRADOR_DOCUMENTAL_GENERADO',
        `${req.user.email} generó borrador Word/Excel v${resultado.versionDocumento}`,
        'success',
        req.user.id,
        { versionDocumento: resultado.versionDocumento, archivos: resultado.documentos.map(d => d.nombreArchivo) }
      );
      emitUpdate(solicitudId, { descripcion: `Borrador Word/Excel v${resultado.versionDocumento} generado` });

      res.status(201).json({
        exito: true,
        data: resultado
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.get('/solicitudes/:id/documentos-generados/:docId/descargar', auth, (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const docId = parseInt(req.params.docId, 10);
      if (Number.isNaN(solicitudId) || Number.isNaN(docId)) {
        return res.status(400).json({ error: 'Identificadores inválidos' });
      }
      const gen = createDocGenerator();
      const row = gen.obtenerDocumento(solicitudId, docId);
      if (!row) return res.status(404).json({ error: 'Documento generado no encontrado para esta solicitud' });
      if (!fs.existsSync(row.ruta_archivo)) {
        return res.status(404).json({ error: 'Archivo físico no disponible en almacenamiento' });
      }

      const mime = row.tipo_documento === 'REGISTRO_EXCEL'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const safeName = row.nombre_archivo.replace(/["\\\r\n]/g, '_');
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(row.ruta_archivo).pipe(res);
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.post('/solicitudes/:id/documentos-generados/:docId/aprobar', auth, requiereRol('admin', 'supervisor'), (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const docId = parseInt(req.params.docId, 10);
      if (Number.isNaN(solicitudId) || Number.isNaN(docId)) {
        return res.status(400).json({ error: 'Identificadores inválidos' });
      }
      const { justificacion } = req.body || {};
      const gen = createDocGenerator();
      const aprobado = gen.aprobarDocumento({
        solicitudId,
        docId,
        aprobadoPor: req.user.email,
        justificacion
      });

      if (aprobado.tipoDocumento === 'CERTIFICADO_WORD') {
        solicitudesRepo.setCertificado(solicitudId, aprobado.rutaArchivo);
      }

      auditoriaRepo.registrar(
        solicitudId,
        'CERTIFICADO',
        'DOCUMENTO_GENERADO_APROBADO',
        `${req.user.email} aprobó de forma inmutable ${aprobado.tipoDocumento} v${aprobado.versionDocumento} (${aprobado.nombreArchivo})`,
        'success',
        req.user.id,
        { docId: aprobado.id, versionDocumento: aprobado.versionDocumento, hashSha256: aprobado.hashSha256 }
      );
      emitUpdate(solicitudId, { descripcion: `Documento v${aprobado.versionDocumento} aprobado por ${req.user.email}` });

      res.json({ exito: true, data: aprobado });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  // =========================================================================
  // 11. Borradores de Respuesta Institucional, Aprobación Humana y Envío Controlado
  // =========================================================================
  router.get('/solicitudes/:id/respuestas', auth, (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      if (Number.isNaN(solicitudId)) return res.status(400).json({ error: 'ID inválido' });
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const dbInstance = database.getDb();
      const rows = dbInstance.prepare(`
        SELECT * FROM borradores_respuesta
        WHERE solicitud_id = ?
        ORDER BY id DESC
      `).all(solicitudId);

      const gen = createDocGenerator();
      const adjuntosAprobadosDisponibles = gen.listarDocumentos(solicitudId)
        .filter(d => d.estado === 'APROBADO')
        .map(d => ({
          id: d.id,
          versionDocumento: d.versionDocumento,
          tipoDocumento: d.tipoDocumento,
          nombreArchivo: d.nombreArchivo,
          hashSha256: d.hashSha256
        }));

      res.json({
        exito: true,
        data: {
          borradores: rows.map(r => ({
            id: r.id,
            solicitudId: r.solicitud_id,
            destinatario: r.destinatario,
            asunto: r.asunto,
            cuerpo: r.cuerpo,
            adjuntos: r.adjuntos_json ? JSON.parse(r.adjuntos_json) : [],
            estado: r.estado,
            creadoPor: r.creado_por,
            aprobadoPor: r.aprobado_por,
            fechaAprobacion: r.fecha_aprobacion,
            enviadoPor: r.enviado_por,
            fechaEnvio: r.fecha_envio,
            messageId: r.message_id,
            errorEnvio: r.error_envio,
            creadoEn: r.creado_en
          })),
          adjuntosAprobadosDisponibles
        }
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.post('/solicitudes/:id/respuestas/borrador', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      if (Number.isNaN(solicitudId)) return res.status(400).json({ error: 'ID inválido' });
      const solicitud = solicitudesRepo.obtener(solicitudId);
      if (!solicitud) return res.status(404).json({ error: 'Solicitud no encontrada' });

      const cuentaNum = parseCuentaSolicitada(solicitud.numero_pago);
      const repo = resolveRepo();
      const persisted = (await repo.obtenerAnalisisPorSolicitud(solicitudId, cuentaNum))
        || (await repo.obtenerAnalisisPorSolicitud(solicitudId));
      const pre = evaluarYPrepararDatosDocumentales({ solicitud, persistedExpediente: persisted });

      const gen = createDocGenerator();
      const todosAprobados = gen.listarDocumentos(solicitudId).filter(d => d.estado === 'APROBADO');
      const requestedIds = Array.isArray(req.body?.adjuntosIds) ? req.body.adjuntosIds.map(Number) : null;
      const adjuntosSeleccionados = (requestedIds
        ? todosAprobados.filter(d => requestedIds.includes(d.id))
        : todosAprobados.slice(0, 2)
      ).map(d => ({
        docId: d.id,
        nombre: d.nombreArchivo,
        tipoDocumento: d.tipoDocumento,
        versionDocumento: d.versionDocumento,
        hashSha256: d.hashSha256
      }));

      const contrato = pre.datos?.codigoContrato || solicitud.contrato || '';
      const contratista = pre.datos?.contratista || solicitud.contratista || 'Contratista';
      const numCuenta = pre.datos?.numeroPago || solicitud.numero_pago || '';
      const destinatario = String(req.body?.destinatario || solicitud.correo_solicitante || '').trim();
      const asunto = String(req.body?.asunto || `Certificado SIA Observa — Contrato ${contrato}${numCuenta ? ` (Cuenta ${numCuenta})` : ''}`).trim();
      const cuerpo = String(req.body?.cuerpo || [
        `Cordial saludo, ${contratista}:`,
        '',
        `En atención a su solicitud relacionada con el contrato ${contrato}${numCuenta ? `, cuenta/pago No. ${numCuenta}` : ''}, remitimos la documentación aprobada del trámite SIA Observa de la Secretaría de Educación del Cauca.`,
        '',
        adjuntosSeleccionados.length > 0
          ? `Documentos adjuntos aprobados: ${adjuntosSeleccionados.map(a => a.nombre).join(', ')}.`
          : 'Nota: No se han adjuntado documentos aprobados todavía. Apruebe el certificado antes de enviar.',
        '',
        'Atentamente,',
        process.env.FUNCIONARIO_NOMBRE || 'Equipo de Gestión Contractual — Secretaría de Educación del Cauca'
      ].join('\n')).trim();

      if (!destinatario || !destinatario.includes('@')) {
        return res.status(400).json({ error: 'Debe indicar un correo destinatario válido.' });
      }

      const dbInstance = database.getDb();
      const insert = dbInstance.prepare(`
        INSERT INTO borradores_respuesta (
          solicitud_id, destinatario, asunto, cuerpo, adjuntos_json, estado, creado_por
        ) VALUES (?, ?, ?, ?, ?, 'BORRADOR', ?)
      `).run(solicitudId, destinatario, asunto, cuerpo, JSON.stringify(adjuntosSeleccionados), req.user.email);

      auditoriaRepo.registrar(
        solicitudId,
        'NOTIFICACION',
        'BORRADOR_RESPUESTA_CREADO',
        `${req.user.email} creó borrador de respuesta #${insert.lastInsertRowid} para ${destinatario}`,
        'info',
        req.user.id
      );

      res.status(201).json({
        exito: true,
        data: {
          id: insert.lastInsertRowid,
          solicitudId,
          destinatario,
          asunto,
          cuerpo,
          adjuntos: adjuntosSeleccionados,
          estado: 'BORRADOR',
          creadoPor: req.user.email
        }
      });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.put('/solicitudes/:id/respuestas/:draftId', auth, requiereRol('admin', 'supervisor'), (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const draftId = parseInt(req.params.draftId, 10);
      const dbInstance = database.getDb();
      const row = dbInstance.prepare('SELECT * FROM borradores_respuesta WHERE id = ? AND solicitud_id = ?').get(draftId, solicitudId);
      if (!row) return res.status(404).json({ error: 'Borrador de respuesta no encontrado' });
      if (row.estado !== 'BORRADOR') {
        return res.status(409).json({ error: `El borrador está en estado "${row.estado}" y no puede modificarse.` });
      }

      const destinatario = req.body?.destinatario ? String(req.body.destinatario).trim() : row.destinatario;
      const asunto = req.body?.asunto ? String(req.body.asunto).trim() : row.asunto;
      const cuerpo = req.body?.cuerpo ? String(req.body.cuerpo).trim() : row.cuerpo;
      let adjuntosJson = row.adjuntos_json;
      if (Array.isArray(req.body?.adjuntosIds)) {
        const gen = createDocGenerator();
        const aprobados = gen.listarDocumentos(solicitudId).filter(d => d.estado === 'APROBADO');
        const ids = req.body.adjuntosIds.map(Number);
        const sel = aprobados.filter(d => ids.includes(d.id)).map(d => ({
          docId: d.id,
          nombre: d.nombreArchivo,
          tipoDocumento: d.tipoDocumento,
          versionDocumento: d.versionDocumento,
          hashSha256: d.hashSha256
        }));
        adjuntosJson = JSON.stringify(sel);
      }

      dbInstance.prepare(`
        UPDATE borradores_respuesta
        SET destinatario = ?, asunto = ?, cuerpo = ?, adjuntos_json = ?
        WHERE id = ? AND solicitud_id = ?
      `).run(destinatario, asunto, cuerpo, adjuntosJson, draftId, solicitudId);

      res.json({ exito: true, mensaje: 'Borrador actualizado' });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.post('/solicitudes/:id/respuestas/:draftId/aprobar', auth, requiereRol('admin', 'supervisor'), (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const draftId = parseInt(req.params.draftId, 10);
      const dbInstance = database.getDb();
      const row = dbInstance.prepare('SELECT * FROM borradores_respuesta WHERE id = ? AND solicitud_id = ?').get(draftId, solicitudId);
      if (!row) return res.status(404).json({ error: 'Borrador de respuesta no encontrado' });
      if (row.estado === 'ENVIADO') {
        return res.status(409).json({ error: 'La respuesta ya fue enviada.' });
      }
      if (row.estado === 'APROBADO') {
        return res.status(409).json({ error: 'El borrador ya se encuentra aprobado.' });
      }

      const fechaAprobacion = new Date().toISOString();
      dbInstance.prepare(`
        UPDATE borradores_respuesta
        SET estado = 'APROBADO', aprobado_por = ?, fecha_aprobacion = ?
        WHERE id = ? AND solicitud_id = ?
      `).run(req.user.email, fechaAprobacion, draftId, solicitudId);

      auditoriaRepo.registrar(
        solicitudId,
        'NOTIFICACION',
        'RESPUESTA_APROBADA',
        `${req.user.email} aprobó la respuesta #${draftId} destinada a ${row.destinatario}`,
        'success',
        req.user.id
      );

      res.json({ exito: true, data: { id: draftId, estado: 'APROBADO', aprobadoPor: req.user.email, fechaAprobacion } });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  router.post('/solicitudes/:id/respuestas/:draftId/enviar', auth, requiereRol('admin', 'supervisor'), async (req, res) => {
    try {
      const solicitudId = parseInt(req.params.id, 10);
      const draftId = parseInt(req.params.draftId, 10);
      const dbInstance = database.getDb();
      const row = dbInstance.prepare('SELECT * FROM borradores_respuesta WHERE id = ? AND solicitud_id = ?').get(draftId, solicitudId);
      if (!row) return res.status(404).json({ error: 'Borrador de respuesta no encontrado' });
      if (row.estado === 'ENVIADO') {
        return res.status(409).json({ error: 'Esta respuesta ya fue enviada anteriormente (prevención de envío duplicado).' });
      }
      if (row.estado !== 'APROBADO') {
        return res.status(409).json({ error: 'Debe aprobar humanamente el borrador antes de intentar enviarlo.' });
      }

      // Resolver rutas físicas de adjuntos aprobados pertenecientes exclusivamente a esta solicitud
      const gen = createDocGenerator();
      const adjMeta = row.adjuntos_json ? JSON.parse(row.adjuntos_json) : [];
      const adjuntosReales = [];
      for (const adj of adjMeta) {
        const docRow = gen.obtenerDocumento(solicitudId, adj.docId);
        if (!docRow || docRow.estado !== 'APROBADO') {
          return res.status(409).json({ error: `El adjunto #${adj.docId} no está aprobado o no pertenece a esta solicitud.` });
        }
        adjuntosReales.push({
          nombre: docRow.nombre_archivo,
          ruta: docRow.ruta_archivo,
          mimeType: docRow.tipo_documento === 'REGISTRO_EXCEL'
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        });
      }

      try {
        const sendRes = await emailService.enviarCorreo({
          to: row.destinatario,
          subject: row.asunto,
          body: row.cuerpo,
          html: false,
          adjuntos: adjuntosReales
        });
        const fechaEnvio = new Date().toISOString();
        dbInstance.prepare(`
          UPDATE borradores_respuesta
          SET estado = 'ENVIADO', enviado_por = ?, fecha_envio = ?, message_id = ?, error_envio = NULL
          WHERE id = ? AND solicitud_id = ?
        `).run(req.user.email, fechaEnvio, sendRes.messageId || null, draftId, solicitudId);

        auditoriaRepo.registrar(
          solicitudId,
          'NOTIFICACION',
          'RESPUESTA_ENVIADA',
          `${req.user.email} envió la respuesta aprobada #${draftId} a ${row.destinatario} (${adjuntosReales.length} adjunto(s))`,
          'success',
          req.user.id,
          { draftId, messageId: sendRes.messageId, simulado: Boolean(sendRes.simulado) }
        );
        emitUpdate(solicitudId, { descripcion: `Respuesta #${draftId} enviada a ${row.destinatario}` });

        return res.json({
          exito: true,
          data: { id: draftId, estado: 'ENVIADO', messageId: sendRes.messageId, fechaEnvio }
        });
      } catch (sendErr) {
        const estadoError = sendErr.blocked ? 'BLOQUEADO_POLITICA' : 'ERROR_ENVIO';
        dbInstance.prepare(`
          UPDATE borradores_respuesta
          SET error_envio = ?
          WHERE id = ? AND solicitud_id = ?
        `).run(sendErr.message, draftId, solicitudId);

        auditoriaRepo.registrar(
          solicitudId,
          'NOTIFICACION',
          sendErr.blocked ? 'ENVIO_RESPUESTA_BLOQUEADO' : 'ENVIO_RESPUESTA_ERROR',
          `Envío de respuesta #${draftId} detenido (${estadoError}): ${sendErr.message}`,
          'warn',
          req.user.id
        );
        return res.status(sendErr.blocked ? 403 : 502).json({
          exito: false,
          bloqueado: Boolean(sendErr.blocked),
          code: sendErr.code || estadoError,
          error: sendErr.message
        });
      }
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.message });
    }
  });

  return router;
}

module.exports = { createExpedienteRouter };
