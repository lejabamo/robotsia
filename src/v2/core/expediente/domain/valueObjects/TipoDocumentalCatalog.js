const TipoDocumental = require('./TipoDocumental');

/**
 * Categorías semánticas del catálogo documental institucional (SIA Observa).
 */
const CATEGORIA_DOCUMENTAL = Object.freeze({
    CONTRACTUAL: 'CONTRACTUAL',
    EJECUCION_CUENTA: 'EJECUCION_CUENTA',
    PRESUPUESTAL: 'PRESUPUESTAL',
    MODIFICACION_CONTRACTUAL: 'MODIFICACION_CONTRACTUAL',
    SOPORTE: 'SOPORTE',
    EXCEPCION: 'EXCEPCION'
});

/**
 * Política de resolución ante múltiples variantes físicas (distinto SHA-256)
 * para un mismo slot documental. Por directiva arquitectónica de AGENT-01,
 * nunca se selecciona automáticamente la última versión como vigente.
 */
const POLITICA_CONFLICTO_VERSION = Object.freeze({
    REQUIRES_REVIEW: 'REQUIRES_REVIEW'
});

/**
 * Origen de la determinación de pertenencia a una cuenta/periodo.
 */
const PERTINENCIA_CUENTA_ORIGEN = Object.freeze({
    EXPLICIT: 'EXPLICIT',
    INFERRED: 'INFERRED',
    INDETERMINATE: 'INDETERMINATE'
});

/**
 * Política formal de identidad contractual respecto al contrato esperado.
 */
const IDENTIDAD_CONTRACTUAL = Object.freeze({
    VERIFIED: 'VERIFIED',
    UNVERIFIED: 'UNVERIFIED',
    MISMATCH: 'MISMATCH'
});

/**
 * Política diferenciada de cardinalidad documental.
 */
const CARDINALIDAD_DOCUMENTAL = Object.freeze({
    UNICO_CONTRATO: 'UNICO_CONTRATO',
    RECURRENTE_POR_CUENTA: 'RECURRENTE_POR_CUENTA',
    MULTIPLE_POR_CUENTA: 'MULTIPLE_POR_CUENTA',
    SOPORTE_COMPLEMENTARIO_MULTIPLE: 'SOPORTE_COMPLEMENTARIO_MULTIPLE',
    NO_APLICABLE: 'NO_APLICABLE'
});

/**
 * Taxonomía de relaciones documentales detectables en el expediente.
 */
const RELACION_DOCUMENTAL = Object.freeze({
    DUPLICADO_FISICO: 'DUPLICADO_FISICO',
    VERSION_VARIANTE: 'VERSION_VARIANTE',
    CONTRADICCION: 'CONTRADICCION',
    CONTRATO_DISTINTO: 'CONTRATO_DISTINTO'
});

/**
 * Relaciones complementarias no conflictivas (AGENT-01.4 — cardinalidad diferenciada).
 */
const RELACION_COMPLEMENTARIA = Object.freeze({
    SOPORTE_COMPLEMENTARIO: 'SOPORTE_COMPLEMENTARIO',
    PAGO_COMPLEMENTARIO: 'PAGO_COMPLEMENTARIO',
    COPIA_CORROBORANTE_COMPUESTO: 'COPIA_CORROBORANTE_COMPUESTO'
});

/**
 * Catálogo cerrado e inmutable de tipos documentales canónicos de RobotSIA.
 */
const CATALOGO_DEFINICIONES = Object.freeze({
    CLAUSULADO_CONTRATO: Object.freeze({
        codigo: 'CLAUSULADO_CONTRATO',
        nombre: 'Clausulado / Contrato Electrónico',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: true,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    ACTA_INICIO: Object.freeze({
        codigo: 'ACTA_INICIO',
        nombre: 'Acta de Inicio',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: true,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: true,
        mapeoSia: null
    }),
    INFORME_SUPERVISOR: Object.freeze({
        codigo: 'INFORME_SUPERVISOR',
        nombre: 'Informe de Recibido a Satisfacción del Supervisor (GC-F05)',
        categoria: CATEGORIA_DOCUMENTAL.EJECUCION_CUENTA,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.RECURRENTE_POR_CUENTA,
        obligatorioPorDefecto: true,
        requierePertinenciaCuenta: true,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: 'INFORMES DE SUPERVISIÓN / INTERVENTORÍA(AGR)'
    }),
    INFORME_CONTRATISTA: Object.freeze({
        codigo: 'INFORME_CONTRATISTA',
        nombre: 'Informe del Contratista / Cuenta de Cobro (GC-F04)',
        categoria: CATEGORIA_DOCUMENTAL.EJECUCION_CUENTA,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.RECURRENTE_POR_CUENTA,
        obligatorioPorDefecto: true,
        requierePertinenciaCuenta: true,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: 'INFORMES POR PARTE DEL CONTRATISTA'
    }),
    COMPROBANTE_EGRESO: Object.freeze({
        codigo: 'COMPROBANTE_EGRESO',
        nombre: 'Comprobante de Egreso / Soporte de Pago',
        categoria: CATEGORIA_DOCUMENTAL.EJECUCION_CUENTA,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.MULTIPLE_POR_CUENTA,
        obligatorioPorDefecto: true,
        requierePertinenciaCuenta: true,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: 'PAGOS REALIZADOS (AGR)'
    }),
    REGISTRO_PRESUPUESTAL: Object.freeze({
        codigo: 'REGISTRO_PRESUPUESTAL',
        nombre: 'Registro Presupuestal de Compromisos (RP)',
        categoria: CATEGORIA_DOCUMENTAL.PRESUPUESTAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.SOPORTE_COMPLEMENTARIO_MULTIPLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    CDP: Object.freeze({
        codigo: 'CDP',
        nombre: 'Certificado de Disponibilidad Presupuestal (CDP)',
        categoria: CATEGORIA_DOCUMENTAL.PRESUPUESTAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.SOPORTE_COMPLEMENTARIO_MULTIPLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    CERTIFICADO_ARL: Object.freeze({
        codigo: 'CERTIFICADO_ARL',
        nombre: 'Certificado de Afiliación a Riesgos Laborales (ARL)',
        categoria: CATEGORIA_DOCUMENTAL.SOPORTE,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.SOPORTE_COMPLEMENTARIO_MULTIPLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    DESIGNACION_SUPERVISION: Object.freeze({
        codigo: 'DESIGNACION_SUPERVISION',
        nombre: 'Designación de Supervisión',
        categoria: CATEGORIA_DOCUMENTAL.SOPORTE,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.SOPORTE_COMPLEMENTARIO_MULTIPLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    OTROSI_MODIFICACION: Object.freeze({
        codigo: 'OTROSI_MODIFICACION',
        nombre: 'Otrosí / Adición / Prórroga / Suspensión',
        categoria: CATEGORIA_DOCUMENTAL.MODIFICACION_CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.SOPORTE_COMPLEMENTARIO_MULTIPLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: true,
        mapeoSia: null
    }),
    DESCONOCIDO: Object.freeze({
        codigo: 'DESCONOCIDO',
        nombre: 'Documento No Reconocido (Requiere Revisión)',
        categoria: CATEGORIA_DOCUMENTAL.EXCEPCION,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.NO_APLICABLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: false,
        admiteMultiplesVersiones: false,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        requiereRevisionHumana: true,
        mapeoSia: null
    }),
    EXPERIENCIA_LABORAL: Object.freeze({
        codigo: 'EXPERIENCIA_LABORAL',
        nombre: 'Constancia de Experiencia Laboral',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    CERTIFICADO_INEXISTENCIA: Object.freeze({
        codigo: 'CERTIFICADO_INEXISTENCIA',
        nombre: 'Certificado de Inexistencia o Insuficiencia de Personal',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    IDONEIDAD: Object.freeze({
        codigo: 'IDONEIDAD',
        nombre: 'Certificación de Idoneidad y Experiencia',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    CERTIFICADO_ESTUDIOS: Object.freeze({
        codigo: 'CERTIFICADO_ESTUDIOS',
        nombre: 'Constancia / Certificado de Estudios',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    ESTUDIOS_PREVIOS: Object.freeze({
        codigo: 'ESTUDIOS_PREVIOS',
        nombre: 'Estudios Previos',
        categoria: CATEGORIA_DOCUMENTAL.CONTRACTUAL,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.UNICO_CONTRATO,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: true,
        admiteMultiplesVersiones: true,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        mapeoSia: null
    }),
    INDETERMINADO_SIN_TEXTO: Object.freeze({
        codigo: 'INDETERMINADO_SIN_TEXTO',
        nombre: 'Documento Escaneado Sin Capa de Texto (Requiere OCR)',
        categoria: CATEGORIA_DOCUMENTAL.EXCEPCION,
        cardinalidad: CARDINALIDAD_DOCUMENTAL.NO_APLICABLE,
        obligatorioPorDefecto: false,
        requierePertinenciaCuenta: false,
        puedeCompletarSlot: false,
        admiteMultiplesVersiones: false,
        politicaConflictoVersion: POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW,
        afectaCronogramaCuentas: false,
        requiereOcr: true,
        requiereRevisionHumana: true,
        mapeoSia: null
    })
});

const CODIGOS = Object.freeze(
    Object.keys(CATALOGO_DEFINICIONES).reduce((acc, key) => {
        acc[key] = key;
        return acc;
    }, {})
);

const CODIGOS_VALIDOS = Object.freeze(Object.keys(CATALOGO_DEFINICIONES));

const OBLIGATORIOS_CUENTA_DEFAULT = Object.freeze(
    Object.values(CATALOGO_DEFINICIONES)
        .filter(def => def.obligatorioPorDefecto)
        .map(def => def.codigo)
);

const OPCIONALES_CUENTA_DEFAULT = Object.freeze(
    Object.values(CATALOGO_DEFINICIONES)
        .filter(def => !def.obligatorioPorDefecto && def.puedeCompletarSlot)
        .map(def => def.codigo)
);

const EXCEPCIONES_NO_INTEGRABLES = Object.freeze(
    Object.values(CATALOGO_DEFINICIONES)
        .filter(def => !def.puedeCompletarSlot)
        .map(def => def.codigo)
);

function esCodigoValido(codigo) {
    return typeof codigo === 'string' && Object.prototype.hasOwnProperty.call(CATALOGO_DEFINICIONES, codigo);
}

function obtenerDefinicion(codigo) {
    if (!esCodigoValido(codigo)) return null;
    return CATALOGO_DEFINICIONES[codigo];
}

function esObligatorioPorDefecto(codigo) {
    const def = obtenerDefinicion(codigo);
    return Boolean(def && def.obligatorioPorDefecto);
}

function requierePertinenciaCuenta(codigo) {
    const def = obtenerDefinicion(codigo);
    return Boolean(def && def.requierePertinenciaCuenta);
}

function puedeCompletarSlot(codigo) {
    const def = obtenerDefinicion(codigo);
    return Boolean(def && def.puedeCompletarSlot);
}

function afectaCronogramaCuentas(codigo) {
    const def = obtenerDefinicion(codigo);
    return Boolean(def && def.afectaCronogramaCuentas);
}

function obtenerCardinalidad(codigo) {
    const def = obtenerDefinicion(codigo);
    return def ? def.cardinalidad : CARDINALIDAD_DOCUMENTAL.NO_APLICABLE;
}

/**
 * Construye una instancia del Value Object TipoDocumental validada estrictamente
 * contra el catálogo cerrado.
 */
function crearTipoDocumental(codigo) {
    if (!esCodigoValido(codigo)) {
        throw new Error(`TipoDocumental fuera del catálogo canónico: ${String(codigo)}`);
    }
    return new TipoDocumental(codigo);
}

/**
 * Produce la especificación base compatible con ExpedienteSIA.inicializar().
 */
function crearInventarioBase(versionId = 'INV-SIA-2026-V1') {
    if (!versionId || typeof versionId !== 'string') {
        throw new Error('versionId de inventario inválido');
    }
    return Object.freeze({
        versionId,
        obligatorios: [...OBLIGATORIOS_CUENTA_DEFAULT],
        opcionales: [...OPCIONALES_CUENTA_DEFAULT]
    });
}

const TipoDocumentalCatalog = Object.freeze({
    CODIGOS,
    CATEGORIA_DOCUMENTAL,
    IDENTIDAD_CONTRACTUAL,
    CARDINALIDAD_DOCUMENTAL,
    POLITICA_CONFLICTO_VERSION,
    PERTINENCIA_CUENTA_ORIGEN,
    RELACION_DOCUMENTAL,
    RELACION_COMPLEMENTARIA,
    DEFINICIONES: CATALOGO_DEFINICIONES,
    CODIGOS_VALIDOS,
    OBLIGATORIOS_CUENTA_DEFAULT,
    OPCIONALES_CUENTA_DEFAULT,
    EXCEPCIONES_NO_INTEGRABLES,
    esCodigoValido,
    obtenerDefinicion,
    obtenerCardinalidad,
    esObligatorioPorDefecto,
    requierePertinenciaCuenta,
    puedeCompletarSlot,
    afectaCronogramaCuentas,
    crearTipoDocumental,
    crearInventarioBase
});

module.exports = TipoDocumentalCatalog;
