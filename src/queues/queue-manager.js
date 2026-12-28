/**
 * ============================================
 * Gestor Central de Colas BullMQ
 * ============================================
 * Crea y gestiona todas las colas del sistema,
 * coordina transiciones de estado y emite
 * eventos al dashboard vía Socket.io.
 */

const { Queue, QueueEvents } = require('bullmq');
const { getRedisConnection } = require('../config/redis');
const { solicitudes, auditoria } = require('../config/database');
const { FASES, getEstadoConfig, getSiguienteCola, puedeTransicionar } = require('./state-machine');
const { workflowLogger } = require('../utils/logger');

const log = workflowLogger('QUEUE-MANAGER');

// Referencia al servidor Socket.io (se inyecta desde server.js)
let io = null;

// Definición de las colas del sistema
const QUEUE_DEFINITIONS = {
  'email-check':          { concurrency: 1,  description: 'Revisión de correos entrantes' },
  'secop-download':       { concurrency: 1,  description: 'Descarga desde SECOP II' },
  'pdf-validation':       { concurrency: 2,  description: 'Validación y compresión PDF' },
  'sia-upload':           { concurrency: 1,  description: 'Carga en SIA Observa' },
  'data-extraction':      { concurrency: 2,  description: 'Extracción de datos con IA' },
  'certificate-generation': { concurrency: 2, description: 'Generación de certificados' },
  'send-signature':       { concurrency: 1,  description: 'Envío para firma' },
  'send-contractor':      { concurrency: 1,  description: 'Envío al contratista' }
};

const queues = {};
const queueEvents = {};

/**
 * Inicializa todas las colas del sistema.
 */
function initQueues(socketIo) {
  io = socketIo;
  const connection = getRedisConnection();

  for (const [name, def] of Object.entries(QUEUE_DEFINITIONS)) {
    // Crear cola
    queues[name] = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 50 }
      }
    });

    // Crear event listener
    queueEvents[name] = new QueueEvents(name, { connection });

    // Escuchar eventos para emitir al dashboard (incluyendo cambios de estado generados en sia-workers)
    const syncSolicitudFromJob = async (jobId, eventType, extra = {}) => {
      try {
        const job = await queues[name].getJob(jobId);
        const solId = job?.data?.solicitudId;
        if (solId) {
          const s = solicitudes.obtener(solId);
          if (s) {
            const cfg = getEstadoConfig(s.estado);
            emitirEvento('solicitud:updated', {
              solicitudId: s.id,
              estadoNuevo: s.estado,
              fase: s.fase_actual,
              progreso: s.progreso,
              descripcion: cfg?.descripcion || s.estado,
              queue: name,
              eventType,
              ...extra
            });
          }
        }
      } catch (_e) {
        // No interrumpir el listener de eventos
      }
    };

    queueEvents[name].on('active', ({ jobId }) => {
      syncSolicitudFromJob(jobId, 'active');
    });

    queueEvents[name].on('completed', ({ jobId, returnvalue }) => {
      log.info(`✅ Job completado [${name}]: ${jobId}`);
      emitirEvento('job:completed', { queue: name, jobId, result: returnvalue });
      syncSolicitudFromJob(jobId, 'completed');
    });

    queueEvents[name].on('failed', ({ jobId, failedReason }) => {
      log.error(`❌ Job fallido [${name}]: ${jobId} — ${failedReason}`);
      emitirEvento('job:failed', { queue: name, jobId, error: failedReason });
      syncSolicitudFromJob(jobId, 'failed', { error: failedReason });
    });

    queueEvents[name].on('progress', ({ jobId, data }) => {
      emitirEvento('job:progress', { queue: name, jobId, progress: data });
      if (data && typeof data === 'object' && data.solicitudId && data.fase && typeof data.pct === 'number') {
        emitirEvento('stage:progress', {
          solicitudId: data.solicitudId,
          fase: data.fase,
          pct: data.pct,
          detalle: data.detalle || ''
        });
      }
    });

    log.info(`Cola inicializada: ${name} (${def.description})`);
  }

  log.info(`✅ ${Object.keys(queues).length} colas inicializadas`);
}

/**
 * Agrega un job a una cola.
 */
async function agregarJob(queueName, data, options = {}) {
  const queue = queues[queueName];
  if (!queue) throw new Error(`Cola no encontrada: ${queueName}`);

  const job = await queue.add(queueName, data, {
    priority: options.priority || 0,
    ...options
  });

  log.info(`Job agregado a [${queueName}]: ${job.id}`, { solicitudId: data.solicitudId });
  emitirEvento('job:added', { queue: queueName, jobId: job.id, data });

  return job;
}

/**
 * Transiciona el estado de una solicitud y encola el siguiente paso.
 */
async function transicionar(solicitudId, nuevoEstado, extraJobData = null, options = {}) {
  const solicitud = solicitudes.obtener(solicitudId);
  if (!solicitud) throw new Error(`Solicitud #${solicitudId} no encontrada`);

  const estadoActual = solicitud.estado;

  if (estadoActual === nuevoEstado) {
    return getEstadoConfig(nuevoEstado); // Ignorar transición si ya está en el estado solicitado (idempotente)
  }

  if (estadoActual !== 'error' && !puedeTransicionar(estadoActual, nuevoEstado)) {
    throw new Error(`Transición inválida: ${estadoActual} → ${nuevoEstado}`);
  }

  const config = getEstadoConfig(nuevoEstado);
  if (!config) throw new Error(`Estado desconocido: ${nuevoEstado}`);

  const validFases = new Set([...FASES.map(f => f.id), 'error', 'rechazado']);
  const faseFinal = (options?.faseOverride && validFases.has(options.faseOverride))
    ? options.faseOverride
    : config.fase;
  const progresoFinal = (typeof options?.progresoOverride === 'number'
    && Number.isFinite(options.progresoOverride)
    && options.progresoOverride >= 0
    && options.progresoOverride <= 100)
    ? options.progresoOverride
    : config.progreso;

  // Actualizar estado en BD
  solicitudes.actualizarEstado(
    solicitudId,
    nuevoEstado,
    faseFinal,
    progresoFinal,
    config.campoFecha || null
  );

  auditoria.registrar(solicitudId, faseFinal.toUpperCase(), 'TRANSICION',
    `${estadoActual} → ${nuevoEstado}: ${config.descripcion}`, 'info');

  // Emitir actualización al dashboard
  emitirEvento('solicitud:updated', {
    solicitudId,
    estadoAnterior: estadoActual,
    estadoNuevo: nuevoEstado,
    fase: faseFinal,
    progreso: progresoFinal,
    descripcion: config.descripcion
  });

  // Encolar siguiente paso (salvo que options.skipNextQueue indique pausa controlada)
  const siguienteCola = options?.skipNextQueue ? null : getSiguienteCola(nuevoEstado);
  if (siguienteCola) {
    const payload = {
      solicitudId,
      contrato: solicitud.contrato,
      ...(extraJobData && typeof extraJobData === 'object' ? extraJobData : {})
    };
    const jobOpts = {};
    if (payload.versionConcurrencia !== undefined && payload.versionConcurrencia !== null) {
      jobOpts.jobId = `${siguienteCola}-${solicitudId}-v${payload.versionConcurrencia}`;
    }
    await agregarJob(siguienteCola, payload, jobOpts);
  }

  return { ...config, fase: faseFinal, progreso: progresoFinal };
}

/**
 * Obtiene el estado de todas las colas.
 */
async function getEstadoColas() {
  const estado = {};

  for (const [name, queue] of Object.entries(queues)) {
    const [waiting, active, completed, failed, delayed] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getCompletedCount(),
      queue.getFailedCount(),
      queue.getDelayedCount()
    ]);

    estado[name] = {
      nombre: name,
      descripcion: QUEUE_DEFINITIONS[name]?.description,
      waiting, active, completed, failed, delayed,
      total: waiting + active + delayed
    };
  }

  return estado;
}

/**
 * Obtiene los jobs recientes de una cola.
 */
async function getJobsCola(queueName, tipo = 'all', limite = 20) {
  const queue = queues[queueName];
  if (!queue) return [];

  let jobs = [];
  if (tipo === 'all' || tipo === 'active') jobs.push(...await queue.getActive(0, limite));
  if (tipo === 'all' || tipo === 'waiting') jobs.push(...await queue.getWaiting(0, limite));
  if (tipo === 'all' || tipo === 'failed') jobs.push(...await queue.getFailed(0, limite));
  if (tipo === 'all' || tipo === 'completed') jobs.push(...await queue.getCompleted(0, limite));

  return jobs.map(j => ({
    id: j.id,
    name: j.name,
    data: j.data,
    progress: j.progress,
    attemptsMade: j.attemptsMade,
    timestamp: j.timestamp,
    finishedOn: j.finishedOn,
    failedReason: j.failedReason
  }));
}

/**
 * Busca si ya existe un job activo o en espera para una solicitud en una cola.
 */
async function buscarJobActivoOEnEsperaPorSolicitud(queueName, solicitudId, options = {}) {
  const queue = queues[queueName];
  if (!queue) return null;
  const targetId = Number(solicitudId);
  const includeActive = options.includeActive !== false;
  const [active, waiting] = await Promise.all([
    includeActive ? queue.getActive(0, 50) : Promise.resolve([]),
    queue.getWaiting(0, 50)
  ]);
  return [...active, ...waiting].find(j => Number(j?.data?.solicitudId) === targetId) || null;
}

/**
 * Reintenta un job fallido.
 */
async function reintentarJob(queueName, jobId) {
  const queue = queues[queueName];
  if (!queue) throw new Error(`Cola no encontrada: ${queueName}`);

  const job = await queue.getJob(jobId);
  if (!job) throw new Error(`Job no encontrado: ${jobId}`);

  await job.retry();
  log.info(`Job reintentado [${queueName}]: ${jobId}`);
  return true;
}

/**
 * Emite un evento al dashboard vía Socket.io.
 */
function emitirEvento(evento, datos) {
  if (io) {
    io.emit(evento, { ...datos, timestamp: new Date().toISOString() });
  }
}

function getQueues() { return queues; }

module.exports = {
  initQueues,
  agregarJob,
  buscarJobActivoOEnEsperaPorSolicitud,
  transicionar,
  getEstadoColas,
  getJobsCola,
  reintentarJob,
  emitirEvento,
  getQueues,
  QUEUE_DEFINITIONS
};
