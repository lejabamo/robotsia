/**
 * ============================================
 * Máquina de Estados del Workflow
 * ============================================
 * Define las transiciones válidas del proceso
 * de certificación SIA Observa.
 */

/**
 * Estados del workflow y sus transiciones permitidas.
 * Cada estado define: fase, progreso %, campo de fecha, y siguiente cola.
 */
const ESTADOS = {
  pendiente_aprobacion: {
    fase: 'recepcion',
    progreso: 5,
    descripcion: 'Esperando aprobación o análisis documental',
    transiciones: ['aprobado', 'descarga_completada', 'validando_pdfs', 'rechazado'],
    requiereSupervision: true,
    puntoControl: 'aprobacion_solicitud'
  },
  aprobado: {
    fase: 'descarga',
    progreso: 10,
    campoFecha: 'fecha_aprobacion',
    descripcion: 'Solicitud aprobada, iniciando descarga',
    transiciones: ['descargando_secop', 'validando_pdfs', 'integracion_deshabilitada'],
    siguienteCola: 'secop-download'
  },
  descargando_secop: {
    fase: 'descarga',
    progreso: 20,
    descripcion: 'Descargando documentos de SECOP II',
    transiciones: ['descarga_completada', 'integracion_deshabilitada', 'error']
  },
  descarga_completada: {
    fase: 'validacion',
    progreso: 35,
    campoFecha: 'fecha_descarga_secop',
    descripcion: 'Documentos disponibles, iniciando análisis documental',
    transiciones: ['validando_pdfs'],
    siguienteCola: 'pdf-validation'
  },
  validando_pdfs: {
    fase: 'validacion',
    progreso: 40,
    descripcion: 'Ejecutando validación física y análisis documental V2',
    transiciones: ['pdfs_validados', 'requiere_reescaneo', 'requiere_correccion_documentos', 'error']
  },
  requiere_reescaneo: {
    fase: 'validacion',
    progreso: 40,
    descripcion: 'PDFs inválidos o exceden límite. Requiere ajuste manual',
    transiciones: ['validando_pdfs', 'descarga_completada', 'pendiente_aprobacion', 'rechazado'],
    requiereIntervencion: true
  },
  pdfs_validados: {
    fase: 'carga_sia',
    progreso: 50,
    campoFecha: 'fecha_validacion_pdf',
    descripcion: 'Expediente apto técnicamente — pendiente autorización/carga SIA',
    transiciones: ['cargando_sia', 'validando_pdfs', 'requiere_correccion_documentos', 'integracion_deshabilitada'],
    siguienteCola: 'sia-upload'
  },
  cargando_sia: {
    fase: 'carga_sia',
    progreso: 55,
    descripcion: 'Cargando documentos en SIA Observa',
    transiciones: ['carga_completada', 'requiere_correccion_documentos', 'integracion_deshabilitada', 'error']
  },
  carga_completada: {
    fase: 'verificacion_carga',
    progreso: 65,
    campoFecha: 'fecha_carga_sia',
    descripcion: 'Documentos cargados. Esperando verificación',
    transiciones: ['carga_verificada', 'rechazado'],
    requiereSupervision: true,
    puntoControl: 'verificacion_carga'
  },
  carga_verificada: {
    fase: 'extraccion',
    progreso: 70,
    descripcion: 'Carga verificada, extrayendo datos del contrato',
    transiciones: ['extrayendo_datos'],
    siguienteCola: 'data-extraction'
  },
  extrayendo_datos: {
    fase: 'extraccion',
    progreso: 75,
    descripcion: 'Extrayendo datos contractuales con IA',
    transiciones: ['datos_extraidos', 'requiere_correccion_documentos', 'error']
  },
  datos_extraidos: {
    fase: 'certificado',
    progreso: 80,
    campoFecha: 'fecha_extraccion',
    descripcion: 'Datos extraídos, generando certificado',
    transiciones: ['generando_certificado'],
    siguienteCola: 'certificate-generation'
  },
  generando_certificado: {
    fase: 'certificado',
    progreso: 85,
    descripcion: 'Generando certificado Word',
    transiciones: ['certificado_generado', 'error']
  },
  certificado_generado: {
    fase: 'revision_certificado',
    progreso: 90,
    campoFecha: 'fecha_certificado',
    descripcion: 'Certificado generado. Esperando revisión del supervisor',
    transiciones: ['certificado_aprobado', 'rechazado'],
    requiereSupervision: true,
    puntoControl: 'revision_certificado'
  },
  certificado_aprobado: {
    fase: 'firma',
    progreso: 93,
    descripcion: 'Certificado aprobado, enviando para firma',
    transiciones: ['enviado_firma'],
    siguienteCola: 'send-signature'
  },
  enviado_firma: {
    fase: 'firma',
    progreso: 95,
    campoFecha: 'fecha_envio_firma',
    descripcion: 'Enviado para firma. Esperando respuesta',
    transiciones: ['firmado', 'error']
  },
  firmado: {
    fase: 'entrega',
    progreso: 98,
    campoFecha: 'fecha_firma',
    descripcion: 'Certificado firmado, entregando al contratista',
    transiciones: ['finalizado'],
    siguienteCola: 'send-contractor'
  },
  finalizado: {
    fase: 'completado',
    progreso: 100,
    campoFecha: 'fecha_entrega',
    descripcion: 'Proceso completado exitosamente'
  },
  error: {
    fase: 'error',
    progreso: 0,
    descripcion: 'Error técnico en el proceso',
    transiciones: ['pendiente_aprobacion', 'aprobado', 'descargando_secop', 'descarga_completada', 'validando_pdfs', 'cargando_sia', 'extrayendo_datos']
  },
  rechazado: {
    fase: 'rechazado',
    progreso: 0,
    descripcion: 'Solicitud rechazada'
  },
  integracion_deshabilitada: {
    fase: 'descarga',
    progreso: 20,
    descripcion: 'Integración externa deshabilitada por configuración (modo aislado)',
    transiciones: ['pendiente_aprobacion', 'aprobado', 'descarga_completada', 'validando_pdfs', 'pdfs_validados', 'cargando_sia', 'rechazado'],
    requiereIntervencion: true
  },
  requiere_correccion_documentos: {
    fase: 'validacion',
    progreso: 45,
    descripcion: 'Bloqueo documental: faltantes, conflictos o autorización pendiente',
    transiciones: ['pendiente_aprobacion', 'aprobado', 'descarga_completada', 'validando_pdfs', 'pdfs_validados', 'cargando_sia', 'rechazado'],
    requiereIntervencion: true
  },
  pago_no_cargado: {
    fase: 'validacion',
    progreso: 45,
    descripcion: 'El pago solicitado no tiene soportes cargados en SIA Observa',
    transiciones: ['pendiente_aprobacion', 'aprobado', 'descarga_completada', 'validando_pdfs', 'rechazado'],
    requiereIntervencion: true
  }
};

/**
 * Valida si una transición de estado es permitida.
 */
function puedeTransicionar(estadoActual, estadoNuevo) {
  const config = ESTADOS[estadoActual];
  if (!config) return false;
  if (!config.transiciones) return false;
  return config.transiciones.includes(estadoNuevo);
}

/**
 * Obtiene la configuración de un estado.
 */
function getEstadoConfig(estado) {
  return ESTADOS[estado] || null;
}

/**
 * Obtiene la siguiente cola a ejecutar después de una transición.
 */
function getSiguienteCola(estado) {
  return ESTADOS[estado]?.siguienteCola || null;
}

/**
 * Verifica si un estado requiere supervisión humana.
 */
function requiereSupervision(estado) {
  return ESTADOS[estado]?.requiereSupervision || false;
}

/**
 * Obtiene el punto de control de un estado.
 */
function getPuntoControl(estado) {
  return ESTADOS[estado]?.puntoControl || null;
}

/**
 * Lista de fases del proceso para el timeline del dashboard.
 */
const FASES = [
  { id: 'recepcion', nombre: 'Recepción', icono: '📧', orden: 1 },
  { id: 'descarga', nombre: 'Origen Docs', icono: '⬇️', orden: 2 },
  { id: 'validacion', nombre: 'Análisis Documental', icono: '🧠', orden: 3 },
  { id: 'consulta_sia', nombre: 'Existe en SIA', icono: '🏛️', orden: 4 },
  { id: 'carga_sia', nombre: 'Carga SIA', icono: '⬆️', orden: 5 },
  { id: 'verificacion_carga', nombre: 'Verificación', icono: '🔍', orden: 6 },
  { id: 'extraccion', nombre: 'Extracción IA', icono: '🤖', orden: 7 },
  { id: 'certificado', nombre: 'Certificado', icono: '📝', orden: 8 },
  { id: 'revision_certificado', nombre: 'Revisión', icono: '🔍', orden: 9 },
  { id: 'firma', nombre: 'Firma', icono: '✍️', orden: 10 },
  { id: 'entrega', nombre: 'Entrega', icono: '📬', orden: 11 },
  { id: 'completado', nombre: 'Completado', icono: '✅', orden: 12 }
];

module.exports = {
  ESTADOS,
  FASES,
  puedeTransicionar,
  getEstadoConfig,
  getSiguienteCola,
  requiereSupervision,
  getPuntoControl
};
