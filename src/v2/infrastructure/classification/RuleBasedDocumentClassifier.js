const TipoDocumentalCatalog = require('../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const { DocumentTextSanitizer, SECURITY_FLAGS } = require('../security/DocumentTextSanitizer');

const { CODIGOS, CATEGORIA_DOCUMENTAL } = TipoDocumentalCatalog;

const DEFAULT_MIN_ALPHANUMERIC_CHARS = 15;
const DEFAULT_PAGE_MIN_SCORE = 50;
const DEFAULT_DOCUMENT_MIN_SCORE = 50;
const DEFAULT_AMBIGUITY_MARGIN = 10;
const DEFAULT_HEADER_CHAR_WINDOW = 900;
const DEFAULT_PDF_MAX_SIZE_MB = 4;

/**
 * Prioridad genérica por categoría documental para determinar el tipo primario
 * en documentos compuestos multi-sección (ej. paquete de cuenta de cobro que
 * adjunta RP, CDP, clausulado y acta de inicio como anexos).
 */
const COMPOSITE_CATEGORY_PRIORITY = Object.freeze({
    [CATEGORIA_DOCUMENTAL.EJECUCION_CUENTA]: 5,
    [CATEGORIA_DOCUMENTAL.MODIFICACION_CONTRACTUAL]: 4,
    [CATEGORIA_DOCUMENTAL.CONTRACTUAL]: 3,
    [CATEGORIA_DOCUMENTAL.PRESUPUESTAL]: 2,
    [CATEGORIA_DOCUMENTAL.SOPORTE]: 1,
    [CATEGORIA_DOCUMENTAL.EXCEPCION]: 0
});

/**
 * Reglas heurísticas genéricas (White-Box First) independientes del nombre del archivo
 * y sin reglas específicas para ningún contrato o persona particular.
 *
 * scope:
 * - 'HEADER': evalúa la zona superior de la página (primeros N caracteres) para evitar
 *   falsos positivos por menciones cruzadas en tablas de chequeo o listas de anexos.
 * - 'FULL': evalúa todo el texto seguro de la página.
 */
const PAGE_CLASSIFICATION_RULES = Object.freeze([
    // 1. INFORME_SUPERVISOR (GC-F05 y formatos genéricos de supervisión/interventoría)
    {
        id: 'HEADER_CODE_GC_F05',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 65,
        scope: 'HEADER',
        regex: /\bGC\s*-\s*F\s*0\s*5\b/i
    },
    {
        id: 'TITLE_INFORME_RECIBIDO_SATISFACCION',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 55,
        scope: 'HEADER',
        regex: /\bINFORME\s+(?:DE\s+)?RECIBIDO\s+A\s+SATISFACCI[ÓO]N\s+DEL\s+SUPERVISOR\b/i
    },
    {
        id: 'TITLE_INFORME_SUPERVISOR_GENERIC',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 65,
        scope: 'HEADER',
        regex: /(?:^|\n)\s*INFORME\s+(?:DE\s+|DEL\s+)?(?:SUPERVISOR|SUPERVISI[ÓO]N|INTERVENTOR|INTERVENTOR[ÍI]A)\b/,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*4\b|(?:^|\n)\s*INFORME\s+(?:DE\s+|DEL\s+)?CONTRATISTA\b|\bDOCUMENTOS\s+ANEXOS\b|\bLISTA\s+DE\s+CHEQUEO\b|(?:^|\n)\s*(?:COMPROBANTE\s+DE\s+EGRESO|ACTA\s+DE\s+INICIO|CLAUSULADO)\b/i
    },
    {
        id: 'TITLE_INFORME_SUPERVISION_HONORARIOS',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 45,
        scope: 'HEADER',
        regex: /\bINFORME\s+DE\s+SUPERVISI[ÓO]N\b[\s\S]{0,100}\b(?:PAGO\s+DE\s+HONORARIOS|CERTIFICACI[ÓO]N\s+DE\s+CUMPLIMIENTO|RECIBIDO\s+A\s+SATISFACCI[ÓO]N)\b/i
    },
    {
        id: 'MARKER_SUPERVISOR_CERTIFICA_CUMPLIMIENTO',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 30,
        scope: 'FULL',
        regex: /\b(?:EL\s+SUPERVISOR\s+CERTIFICA|INFORME\s+DE\s+SUPERVISI[ÓO]N\s+(?:NO\.?|N[°º]\.?|#)\s*\d+|CERTIFICA\s+(?:EL\s+)?CUMPLIMIENTO\s+(?:PARCIAL\s+)?DE\s+LAS\s+OBLIGACIONES)\b/i,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*4\b|(?:^|\n)\s*INFORME\s+(?:DE\s+|DEL\s+)?CONTRATISTA\b/i
    },
    {
        id: 'MARKER_TIPO_INFORME_PARCIAL_FINAL',
        tipo: CODIGOS.INFORME_SUPERVISOR,
        peso: 20,
        scope: 'HEADER',
        regex: /\bTIPO\s+DE\s+INFORME\b[\s\S]{0,140}\bPARCIAL\b[\s\S]{0,40}\bFINAL\b/i,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*4\b|\bINFORME\s+(?:DE\s+|DEL\s+)?CONTRATISTA\b/i
    },

    // 2. INFORME_CONTRATISTA (GC-F04 / Cuenta de Cobro / Informe de Actividades)
    {
        id: 'HEADER_CODE_GC_F04',
        tipo: CODIGOS.INFORME_CONTRATISTA,
        peso: 65,
        scope: 'HEADER',
        regex: /\bGC\s*-\s*F\s*0\s*4\b/i
    },
    {
        id: 'TITLE_INFORME_CONTRATISTA_HONORARIOS',
        tipo: CODIGOS.INFORME_CONTRATISTA,
        peso: 60,
        scope: 'HEADER',
        regex: /\bINFORME\s+(?:DE\s+|DEL\s+)?CONTRATISTA\s+PARA\s+PAGO\s+DE\s+HONORARIOS\b/i
    },
    {
        id: 'TITLE_INFORME_CONTRATISTA_GENERIC',
        tipo: CODIGOS.INFORME_CONTRATISTA,
        peso: 65,
        scope: 'HEADER',
        regex: /(?:^|\n)\s*INFORME\s+(?:DE\s+|DEL\s+)?CONTRATISTA\b/,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*5\b|(?:^|\n)\s*INFORME\s+(?:DE\s+|DEL\s+)?(?:SUPERVISOR|SUPERVISI[ÓO]N|INTERVENTOR)\b|\bINFORME\s+(?:DE\s+)?RECIBIDO\s+A\s+SATISFACCI[ÓO]N\b|\bDOCUMENTOS\s+ANEXOS\b|\bLISTA\s+DE\s+CHEQUEO\b/i
    },
    {
        id: 'TITLE_INFORME_ACTIVIDADES_CONTRATISTA',
        tipo: CODIGOS.INFORME_CONTRATISTA,
        peso: 50,
        scope: 'HEADER',
        regex: /\bINFORME\s+DE\s+ACTIVIDADES\s+(?:DEL\s+|DE\s+)?CONTRATISTA\b/i
    },
    {
        id: 'TITLE_CUENTA_DE_COBRO_HEADER',
        tipo: CODIGOS.INFORME_CONTRATISTA,
        peso: 55,
        scope: 'HEADER',
        regex: /\bCUENTA\s+DE\s+COBRO\b/i,
        negativeRegex: /\bDOCUMENTOS\s+ANEXOS\b|\bLISTA\s+DE\s+CHEQUEO\b|\bVERIFICACI[ÓO]N\s+DOCUMENTAL\b|\bINFORME\s+(?:DE\s+)?RECIBIDO\s+A\s+SATISFACCI[ÓO]N\b|\bINFORME\s+(?:DE\s+|DEL\s+)?(?:SUPERVISOR|SUPERVISI[ÓO]N|INTERVENTOR)\b|\bCOMPROBANTE\s+DE\s+EGRESO\b|\bACTA\s+DE\s+INICIO\b|\bCLAUSULADO\b/i
    },

    // 3. COMPROBANTE_EGRESO (CE)
    {
        id: 'TITLE_COMPROBANTE_EGRESO',
        tipo: CODIGOS.COMPROBANTE_EGRESO,
        peso: 75,
        scope: 'HEADER',
        regex: /\bCOMPROBANTE\s+DE\s+EGRESO\b/i
    },
    {
        id: 'MARKER_ORDEN_PAGO_EGRESO',
        tipo: CODIGOS.COMPROBANTE_EGRESO,
        peso: 50,
        scope: 'HEADER',
        regex: /\b(?:ORDEN\s+DE\s+PAGO\s+PRESUPUESTAL|SOPORTE\s+DE\s+PAGO\s+BANCARIO|EGRESO\s+(?:NO\.?|N[°º]\.?|#)\s*\d+)\b/i
    },
    {
        id: 'MARKER_CUENTA_BANCARIA_BENEFICIARIO',
        tipo: CODIGOS.COMPROBANTE_EGRESO,
        peso: 25,
        scope: 'FULL',
        regex: /\bBENEFICIARIO\b[\s\S]{0,300}\b(?:CUENTA\s+DE\s+AHORROS|CUENTA\s+CORRIENTE)\b/i
    },

    // 4. REGISTRO_PRESUPUESTAL (RP)
    {
        id: 'TITLE_REGISTRO_PRESUPUESTAL',
        tipo: CODIGOS.REGISTRO_PRESUPUESTAL,
        peso: 75,
        scope: 'HEADER',
        // Encabezado formal en mayúsculas (evita citas en prosa dentro de otrosíes o clausulados)
        regex: /\bREGISTRO\s+PRESUPUESTAL\s+DE\s+COMPROMISOS?\b/,
        negativeRegex: /\b(?:con\s+el|mediante\s+(?:el\s+)?|seg[úu]n\s+(?:el\s+)?|respaldad[ao]\s+(?:con|por)\s+(?:el\s+)?|amparad[ao]\s+(?:con|en)\s+(?:el\s+)?)\s*registro\s+presupuestal\b/i
    },
    {
        id: 'TITLE_REGISTRO_PRESUPUESTAL_SHORT',
        tipo: CODIGOS.REGISTRO_PRESUPUESTAL,
        peso: 55,
        scope: 'HEADER',
        regex: /\bREGISTRO\s+PRESUPUESTAL\b[\s\S]{0,180}\b(?:REGISTRO\s+NO\.?|FECHA\s+DE\s+COMPROMISO)\b/i
    },
    {
        id: 'MARKER_RP_COMPROMISO_CDP',
        tipo: CODIGOS.REGISTRO_PRESUPUESTAL,
        peso: 35,
        scope: 'HEADER',
        regex: /\bFECHA\s+DE\s+COMPROMISO\b[\s\S]{0,300}\b(?:NO\.?\s*C\.?D\.?P\.?|REGISTRO\s+NO\.?)\b/i
    },

    // 5. CDP (Certificado de Disponibilidad Presupuestal)
    {
        id: 'TITLE_CDP',
        tipo: CODIGOS.CDP,
        peso: 75,
        scope: 'HEADER',
        // Encabezado formal en mayúsculas sostenidas para diferenciar un documento CDP real de una cita textual en prosa
        regex: /\bCERTIFICADO\s+DE\s+DISPONIBILIDAD\s+PRESUPUESTAL\b/,
        negativeRegex: /\b(?:con\s+el|del|mediante\s+(?:el\s+)?|seg[úu]n\s+(?:el\s+)?|respaldad[ao]\s+(?:con|por)\s+(?:el\s+)?|amparad[ao]\s+(?:con|en)\s+(?:el\s+)?)\s*certificado\s+de\s+disponibilidad\s+presupuestal\b/i
    },
    {
        id: 'MARKER_CDP_VIGENCIA_VENCIMIENTO',
        tipo: CODIGOS.CDP,
        peso: 30,
        scope: 'HEADER',
        regex: /\bCERTIFICADO\s+NO\.?\s*\d+\b[\s\S]{0,220}\b(?:VIGENCIA\s+FISCAL|FECHA\s+DE\s+VENCIMIENTO)\b/i,
        negativeRegex: /\bREGISTRO\s+PRESUPUESTAL\b/i
    },

    // 6. ACTA_INICIO
    {
        id: 'TITLE_ACTA_INICIO',
        tipo: CODIGOS.ACTA_INICIO,
        peso: 70,
        scope: 'HEADER',
        // Exige encabezado en mayúsculas (no mención en prosa como "del acta de inicio" o "la presente ACTA DE INICIO")
        regex: /(?:^|\n|\bFORMATO\b[^\n]{0,60}|\bVERSI[ÓO]N\s*:?\s*\d+\s*)\s*ACTA\s+DE\s+INICIO(?:\s|$|\n)/,
        negativeRegex: /\bINFORME\s+(?:DE\s+)?RECIBIDO\s+A\s+SATISFACCI[ÓO]N\b|\bDOCUMENTOS\s+ANEXOS\b|\bGC\s*-\s*F\s*0\s*[45]\b/i
    },
    {
        id: 'HEADER_CODE_ACTA_INICIO',
        tipo: CODIGOS.ACTA_INICIO,
        peso: 40,
        scope: 'HEADER',
        regex: /\bF0?S\s*-\s*01\s*-\s*GJ\b/i
    },
    {
        id: 'MARKER_ACTA_INICIO_BODY',
        tipo: CODIGOS.ACTA_INICIO,
        peso: 30,
        scope: 'FULL',
        regex: /\b(?:DAN\s+INICIO\s+A\s+LA\s+EJECUCI[ÓO]N|SE\s+REUNIERON\s+CON\s+EL\s+FIN\s+DE\s+DAR\s+INICIO|ELABORAR\s+Y\s+SUSCRIBIR\s+LA\s+PRESENTE\s+ACTA\s+DE\s+INICIO|PLAZO\s+DEL\s+CONTRATO)\b/i,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*[45]\b|\bCLAUSULADO\s+COMPLEMENTARIO\b|\bOTRO\s*S[ÍI]\b|\bPROYECTO\b|\bESTUDIOS?\s+PREVIOS?\b|\bVIABILIDAD\b/i
    },

    // 7. OTROSI_MODIFICACION (debe prevalecer sobre CLAUSULADO_CONTRATO cuando dice "OTROSÍ ... AL CLAUSULADO")
    {
        id: 'TITLE_OTROSI_AL_CONTRATO',
        tipo: CODIGOS.OTROSI_MODIFICACION,
        peso: 85,
        scope: 'HEADER',
        regex: /\bOTRO\s*S[ÍI]\s+(?:NO\.?|N[°º]\.?|#)?\s*\d*\s*(?:AL\s+(?:CLAUSULADO|CONTRATO)|MODIFICATORIO|DE\s+(?:ADICI[ÓO]N|PR[ÓO]RROGA|MODIFICACI[ÓO]N|SUSPENSI[ÓO]N))\b/i
    },
    {
        id: 'TITLE_MODIFICACION_CONTRACTUAL',
        tipo: CODIGOS.OTROSI_MODIFICACION,
        peso: 70,
        scope: 'HEADER',
        regex: /\b(?:ACTA\s+DE\s+SUSPENSI[ÓO]N|ACTA\s+DE\s+REINICIO|CONTRATO\s+ADICIONAL|MODIFICACI[ÓO]N\s+(?:CONTRACTUAL|AL\s+CONTRATO)|PR[ÓO]RROGA\s+Y\s+ADICI[ÓO]N|ADICI[ÓO]N\s+Y\s+PR[ÓO]RROGA)\b/i,
        negativeRegex: /\bCERTIFICADO\s+DE\s+DISPONIBILIDAD\s+PRESUPUESTAL\b|\bREGISTRO\s+PRESUPUESTAL\b/i
    },
    {
        id: 'MARKER_OTROSI_CLAUSULAS',
        tipo: CODIGOS.OTROSI_MODIFICACION,
        peso: 30,
        scope: 'FULL',
        regex: /\b(?:ADICIONAR\s+EL\s+(?:VALOR|PLAZO)|PRORROGAR\s+EL\s+PLAZO|SUSPENDER\s+TEMPORALMENTE\s+LA\s+EJECUCI[ÓO]N|MODIFICAR\s+LA\s+CL[ÁA]USULA|LA\s+CUAL\s+QUEDAR[ÁA]\s+AS[ÍI])\b/i,
        negativeRegex: /\bCERTIFICADO\s+DE\s+DISPONIBILIDAD\s+PRESUPUESTAL\b|\bREGISTRO\s+PRESUPUESTAL\b/i
    },

    // 8. CLAUSULADO_CONTRATO
    {
        id: 'TITLE_CLAUSULADO_COMPLEMENTARIO',
        tipo: CODIGOS.CLAUSULADO_CONTRATO,
        peso: 75,
        scope: 'HEADER',
        regex: /\bCLAUSULADO\s+COMPLEMENTARIO\s+AL\s+CONTRATO\b/i,
        negativeRegex: /\bOTRO\s*S[ÍI]\b|\bACTA\s+DE\s+SUSPENSI[ÓO]N\b|\bMODIFICACI[ÓO]N\s+AL\s+CLAUSULADO\b/i
    },
    {
        id: 'TITLE_CONTRATO_PRESTACION_SERVICIOS',
        tipo: CODIGOS.CLAUSULADO_CONTRATO,
        peso: 65,
        scope: 'HEADER',
        // Encabezado formal en mayúsculas para evitar falsos positivos con citas en prosa dentro de otrosíes
        regex: /(?:^|\n)\s*CONTRATO\s+(?:ELECTR[ÓO]NICO\s+)?DE\s+PRESTACI[ÓO]N\s+DE\s+SERVICIOS\b/,
        negativeRegex: /\bOTRO\s*S[ÍI]\b|\bACTA\s+DE\s+INICIO\b|\bGC\s*-\s*F\s*0\s*[45]\b|\bLA\s+CUAL\s+QUEDAR[ÁA]\s+AS[ÍI]\b/i
    },
    {
        id: 'MARKER_CLAUSULAS_CONTRACTUALES',
        tipo: CODIGOS.CLAUSULADO_CONTRATO,
        peso: 30,
        scope: 'FULL',
        regex: /\bCL[ÁA]USULA\s+(?:PRIMERA|SEGUNDA|TERCERA)\b[\s\S]{0,280}\b(?:OBJETO|OBLIGACIONES|VALOR\s+DEL\s+CONTRATO|PLAZO\s+DE\s+EJECUCI[ÓO]N)\b/i,
        negativeRegex: /\bOTRO\s*S[ÍI]\b|\bACTA\s+DE\s+SUSPENSI[ÓO]N\b|\bLA\s+CUAL\s+QUEDAR[ÁA]\s+AS[ÍI]\b|\bMODIFICAR\s+LA\s+CL[ÁA]USULA\b/i
    },

    // 9. CERTIFICADO_ARL
    {
        id: 'MARKER_RIESGOS_LABORALES_CERTIFICA',
        tipo: CODIGOS.CERTIFICADO_ARL,
        peso: 70,
        scope: 'FULL',
        regex: /\b(?:CERTIFICA\s+QUE|CERTIFICACI[ÓO]N\s+DE\s+AFILIACI[ÓO]N|CONSTANCIA\s+DE\s+AFILIACI[ÓO]N)\b[\s\S]{0,350}\b(?:RIESGOS\s+LABORALES|A\.?R\.?L\.?)\b/i
    },
    {
        id: 'MARKER_ARL_AFILIACION_HEADER',
        tipo: CODIGOS.CERTIFICADO_ARL,
        peso: 55,
        scope: 'HEADER',
        regex: /\b(?:GERENCIA\s+DE\s+AFILIACIONES\s+Y\s+NOVEDADES|ADMINISTRADORA\s+DE\s+RIESGOS\s+LABORALES|SISTEMA\s+GENERAL\s+DE\s+RIESGOS\s+LABORALES|CER_AFI_)\b/i
    },
    {
        id: 'MARKER_RIESGOS_LABORALES_COBERTURA',
        tipo: CODIGOS.CERTIFICADO_ARL,
        peso: 25,
        scope: 'FULL',
        regex: /\b(?:RIESGOS\s+LABORALES|CLASE\s+DE\s+RIESGO)\b[\s\S]{0,200}\b(?:AFILIADO|COBERTURA|TRABAJADOR\s+INDEPENDIENTE|CONTRATISTA)\b/i,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*[45]\b|\bCLAUSULADO\s+COMPLEMENTARIO\b/i
    },

    // 10. DESIGNACION_SUPERVISION
    {
        id: 'TITLE_DESIGNACION_SUPERVISION',
        tipo: CODIGOS.DESIGNACION_SUPERVISION,
        peso: 75,
        scope: 'HEADER',
        regex: /\b(?:DESIGNACI[ÓO]N\s+(?:DE\s+)?SUPERVISI[ÓO]N|ACTA\s+DE\s+DESIGNACI[ÓO]N\s+DE\s+SUPERVISOR|RESOLUCI[ÓO]N\s+DE\s+DESIGNACI[ÓO]N\s+DE\s+SUPERVISOR|MEMORANDO\s+DE\s+DESIGNACI[ÓO]N\s+DE\s+SUPERVISI[ÓO]N)\b/i
    },
    {
        id: 'MARKER_DESIGNA_COMO_SUPERVISOR',
        tipo: CODIGOS.DESIGNACION_SUPERVISION,
        peso: 60,
        scope: 'FULL',
        regex: /\b(?:SE\s+DESIGNA\s+COMO\s+SUPERVISOR|DESIGNAR\s+COMO\s+SUPERVISOR|HA\s+SIDO\s+DESIGNADO\s+COMO\s+SUPERVISOR|DESIGNO\s+COMO\s+SUPERVISOR)\b/i,
        negativeRegex: /\bCLAUSULADO\s+COMPLEMENTARIO\b|\bOTRO\s*S[ÍI]\b|\b(?:MGA\s+WEB|BPIN|METODOLOG[ÍI]A\s+GENERAL\s+AJUSTADA|FORMULACI[ÓO]N\s+DEL\s+PROYECTO)\b/i
    },
    {
        id: 'MARKER_FUNCIONES_SUPERVISION',
        tipo: CODIGOS.DESIGNACION_SUPERVISION,
        peso: 25,
        scope: 'FULL',
        regex: /\b(?:EJERCER\s+LA\s+SUPERVISI[ÓO]N|OBLIGACIONES\s+DEL\s+SUPERVISOR|LEY\s+1474\s+DE\s+2011)\b/i,
        negativeRegex: /\bGC\s*-\s*F\s*0\s*[45]\b|\bCLAUSULADO\s+COMPLEMENTARIO\b|\bOTRO\s*S[ÍI]\b|\b(?:MGA\s+WEB|BPIN|METODOLOG[ÍI]A\s+GENERAL\s+AJUSTADA|FORMULACI[ÓO]N\s+DEL\s+PROYECTO)\b/i
    },

    // 10b. ACTA_INICIO (formato oficial Gobernacion del Cauca F05-01-GJ, tolerante a OCR FO5)
    {
        id: 'CODE_F05_01_GJ_ACTA_INICIO',
        tipo: CODIGOS.ACTA_INICIO,
        peso: 75,
        scope: 'FULL',
        regex: /\bF[0O]5\s*-\s*01\s*-\s*G[J\)]/i
    },

    // 11. EXPERIENCIA_LABORAL
    {
        id: 'TITLE_EXPERIENCIA_LABORAL',
        tipo: CODIGOS.EXPERIENCIA_LABORAL,
        peso: 70,
        scope: 'FULL',
        regex: /\b(?:CONSTANCIA|CERTIFICACI[ÓO]N)\s+DE\s+EXPERIENCIA\s+LABORAL|EXPERIENCIA\s+LABORAL\s+O\s+PROFESIONAL|FORMATO\s+[ÚU]NICO\s+DE\s+HOJA\s+DE\s+VIDA|DEPARTAMENTO\s+ADMINISTRATIVO\s+DE\s+LA\s+FUNCI[ÓO]N\s+P[ÚU]BLICA|CERTIFICACI[ÓO]N\s+LABORAL|CONSTANCIA\s+LABORAL|EL\s+CONTRATO\s+SE\s+EJECUT[ÓO]\s+SATISFACTORIAMENTE|CERTIFICA\s+A\s+QUIEN\s+PUEDA\s+INTERESAR\b/i,
        negativeRegex: /\bCERTIFICACI[ÓO]N\s+DE\s+IDONEIDAD\b/i
    },

    // 12. CERTIFICADO_INEXISTENCIA (excluye solicitud)
    {
        id: 'TITLE_CERTIFICADO_INEXISTENCIA',
        tipo: CODIGOS.CERTIFICADO_INEXISTENCIA,
        peso: 75,
        scope: 'FULL',
        regex: /\b(?:CERTIFICAD[OA]|CONSTANCIA)\s+DE\s+(?:INSUFICIENCIA\s+O\s+)?INEXISTENCIA|INSUFICIENCIA\s+O\s+INEXISTENCIA\s+DE\s+PERSONAL|INEXISTENCIA\s+O\s+INSUFICIENCIA\s+DE\s+PERSONAL\b/i,
        negativeRegex: /\bSOLICITUD\s+(?:DE\s+)?INEXISTENCIA\b/i
    },

    // 13. IDONEIDAD
    {
        id: 'TITLE_CERTIFICACION_IDONEIDAD',
        tipo: CODIGOS.IDONEIDAD,
        peso: 75,
        scope: 'FULL',
        regex: /\bCERTIFICACI[ÓO]N\s+DE\s+IDONEIDAD|IDONEIDAD\s+Y\s+EXPERIENCIA\s+DEL\s+CONTRATISTA|ART[ÍI]CULO\s+2\.2\.1\.2\.1\.4\.9\b/i
    },

    // 14. CERTIFICADO_ESTUDIOS
    {
        id: 'TITLE_CERTIFICADO_ESTUDIOS',
        tipo: CODIGOS.CERTIFICADO_ESTUDIOS,
        peso: 70,
        scope: 'FULL',
        regex: /\b(?:CONSTANCIA|CERTIFICAD[OA])\s+(?:DE\s+)?ESTUDIOS?\b|\bACTA\s+DE\s+GRADO\b|\bDIPLOMA(?:\s+DE\s+GRADO)?\b|\b(?:OTORGA|CONFIERE)\s+EL\s+T[ÍI]TULO\s+DE\b|\bT[ÍI]TULO\s+(?:PROFESIONAL|DE\s+PREGRADO|DE\s+POSGRADO|DE\s+ESPECIALISTA|DE\s+MAG[ÍI]STER|T[ÉE]CNICO|TECN[ÓO]LOGO)\b|\bMATR[ÍI]CULA\s+PROFESIONAL\b|\bTARJETA\s+PROFESIONAL\b|\bCURS[ÓO]\s+Y\s+APROB[ÓO]\b/i
    },

    // 15. ESTUDIOS_PREVIOS
    {
        id: 'TITLE_ESTUDIOS_PREVIOS',
        tipo: CODIGOS.ESTUDIOS_PREVIOS,
        peso: 75,
        scope: 'HEADER',
        regex: /\bESTUDIOS?\s+(?:Y\s+DOCUMENTOS?\s+)?PREVIOS?\b/i,
        negativeRegex: /\bCLAUSULADO\s+COMPLEMENTARIO\b|\bACTA\s+DE\s+INICIO\b/i
    }
]);

/**
 * Filtra cualquier línea que contenga instrucciones maliciosas o intentos de
 * prompt injection / manipulación semántica para que JAMÁS se utilice como
 * evidencia documental en clasificación ni extracción.
 *
 * Mantiene intacto originalText en el objeto sanitizado.
 */
function buildSafeEvidenceText(rawPageText) {
    const pageSanitized = DocumentTextSanitizer.sanitize(rawPageText || '');
    if (!pageSanitized.hasSecurityRisk) {
        return {
            sanitized: pageSanitized,
            safeText: pageSanitized.normalizedText,
            excludedLinesCount: 0
        };
    }

    const lines = pageSanitized.originalText.split(/\r?\n/);
    const keptLines = [];
    let excludedLinesCount = 0;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        const lineAnalysis = DocumentTextSanitizer.sanitize(line);
        if (lineAnalysis.hasSecurityRisk) {
            excludedLinesCount++;
            continue;
        }
        keptLines.push(lineAnalysis.normalizedText);
    }

    return {
        sanitized: pageSanitized,
        safeText: keptLines.join('\n').trim(),
        excludedLinesCount
    };
}

/**
 * Extrae páginas individuales desde un Buffer PDF utilizando pdf-parse (pagerender),
 * preservando el número de página 1-based sin depender del nombre del archivo.
 */
async function extractPagesFromPdfBuffer(pdfBuffer, pdfParseFn = null) {
    if (!Buffer.isBuffer(pdfBuffer)) {
        throw new Error('extractPagesFromPdfBuffer requiere un Buffer válido');
    }

    const parser = pdfParseFn || require('pdf-parse');
    const pages = [];

    const options = {
        pagerender: (pageData) => {
            return pageData.getTextContent({
                normalizeWhitespace: false,
                disableCombineTextItems: false
            }).then((textContent) => {
                let lastY;
                let text = '';
                for (const item of textContent.items) {
                    if (lastY === item.transform[5] || lastY === undefined) {
                        text += item.str;
                    } else {
                        text += '\n' + item.str;
                    }
                    lastY = item.transform[5];
                }
                pages.push({
                    pageNumber: pages.length + 1,
                    text
                });
                return text;
            });
        }
    };

    // Aislar Buffer en un Uint8Array exacto (byteOffset=0, byteLength=exacto) cuando se usa pdf-parse real:
    // evita el bug de pdf.js 1.10 con el slab pool de 8 KB de Node.js (bad XRef entry en PDFs < 4 KB).
    const parserInput = pdfParseFn
        ? pdfBuffer
        : new Uint8Array(pdfBuffer.buffer.slice(pdfBuffer.byteOffset, pdfBuffer.byteOffset + pdfBuffer.byteLength));

    const parsed = await parser(parserInput, options);
    const totalPages = parsed.numpages || pages.length;

    // Fallback defensivo si un mock de pdfParse no invoca pagerender
    if (pages.length === 0 && typeof parsed.text === 'string') {
        pages.push({
            pageNumber: 1,
            text: String(parsed.text || '').replace(/(\b\d{2,6}-20\d{2})(\d{2}\/\d{2}\/20\d{2})/g, '$1 $2')
        });
    }

    return Object.freeze({
        numpages: totalPages,
        rawText: typeof parsed.text === 'string' ? parsed.text : pages.map(p => p.text).join('\n'),
        pages: Object.freeze(pages.map(p => Object.freeze(p)))
    });
}

function normalizeInputPages({ pages, rawText }) {
    if (Array.isArray(pages) && pages.length > 0) {
        return pages.map((p, idx) => {
            if (typeof p === 'string') {
                return { pageNumber: idx + 1, text: p };
            }
            return {
                pageNumber: typeof p.pageNumber === 'number' && p.pageNumber >= 1 ? p.pageNumber : idx + 1,
                text: typeof p.text === 'string' ? p.text : ''
            };
        });
    }
    if (typeof rawText === 'string') {
        const splitPages = rawText.split('\f');
        return splitPages.map((text, idx) => ({
            pageNumber: idx + 1,
            text
        }));
    }
    return [];
}

function evaluateRulesOnText(safeText, pageNumber, headerWindow) {
    const headerSlice = safeText.slice(0, headerWindow);
    const scoresByType = {};
    const evidencesByType = {};

    for (const rule of PAGE_CLASSIFICATION_RULES) {
        const target = rule.scope === 'HEADER' ? headerSlice : safeText;
        if (!target) continue;

        if (rule.negativeRegex && rule.negativeRegex.test(target)) {
            continue;
        }

        const match = target.match(rule.regex);
        if (match) {
            scoresByType[rule.tipo] = (scoresByType[rule.tipo] || 0) + rule.peso;
            if (!evidencesByType[rule.tipo]) {
                evidencesByType[rule.tipo] = [];
            }
            evidencesByType[rule.tipo].push(Object.freeze({
                regla: rule.id,
                pagina: pageNumber,
                peso: rule.peso,
                fragmento: match[0].replace(/\s+/g, ' ').trim().slice(0, 140)
            }));
        }
    }

    const ranked = Object.keys(scoresByType)
        .map(tipo => ({
            tipo,
            score: scoresByType[tipo],
            evidencias: evidencesByType[tipo]
        }))
        .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.tipo.localeCompare(b.tipo);
        });

    return { scoresByType, evidencesByType, ranked };
}

function computeConfidence(score, marginToSecond, hasSecurityRisk, isAmbiguous) {
    if (score <= 0 || isAmbiguous) return 0;
    let base = Math.min(100, Math.round(score));
    if (marginToSecond < 20) {
        base = Math.min(base, 75);
    }
    if (hasSecurityRisk) {
        base = Math.min(base, 85);
    }
    return Math.max(0, Math.min(100, base));
}

class RuleBasedDocumentClassifier {
    constructor(options = {}) {
        this.minAlphanumericChars = options.minAlphanumericChars ?? DEFAULT_MIN_ALPHANUMERIC_CHARS;
        this.pageMinScore = options.pageMinScore ?? DEFAULT_PAGE_MIN_SCORE;
        this.documentMinScore = options.documentMinScore ?? DEFAULT_DOCUMENT_MIN_SCORE;
        this.ambiguityMargin = options.ambiguityMargin ?? DEFAULT_AMBIGUITY_MARGIN;
        this.headerCharWindow = options.headerCharWindow ?? DEFAULT_HEADER_CHAR_WINDOW;
        this.pdfMaxSizeMB = options.pdfMaxSizeMB ?? DEFAULT_PDF_MAX_SIZE_MB;
    }

    /**
     * Clasifica un documento EXCLUSIVAMENTE a partir de su contenido textual
     * y metadatos físicos. Ignora explícitamente nombres de archivo o rutas.
     *
     * @param {Object} input
     * @param {Array<{pageNumber:number, text:string}>} [input.pages]
     * @param {string} [input.rawText]
     * @param {string|null} [input.hashFisico]
     * @param {number} [input.tamanoBytes]
     * @returns {Object} Resultado inmutable de clasificación determinista
     */
    classify(input = {}) {
        // Nota de invariante de seguridad/diseño:
        // Jamás se lee filename, fileName, path ni storageLocator.
        const hashFisico = typeof input.hashFisico === 'string' ? input.hashFisico : null;
        const tamanoBytes = typeof input.tamanoBytes === 'number' && input.tamanoBytes >= 0 ? input.tamanoBytes : 0;
        const excedeLimiteTamano = tamanoBytes > (this.pdfMaxSizeMB * 1024 * 1024);
        const extractionError = input.extractionError ? String(input.extractionError) : null;

        const normalizedPages = normalizeInputPages(input);
        const totalPages = normalizedPages.length;

        const securityFlagsSet = new Set();
        const securityDetections = [];
        const contradictions = [];
        const warnings = [];

        if (excedeLimiteTamano) {
            warnings.push(`FILE_EXCEEDS_MAX_SIZE_MB_${this.pdfMaxSizeMB}`);
        }

        // 0. Error técnico de extracción PDF: jamás confundir con documento escaneado (NEEDS_OCR)
        if (extractionError) {
            warnings.push('PDF_TEXT_EXTRACTION_ERROR');
            return Object.freeze({
                hashFisico,
                tamanoBytes,
                paginas: totalPages,
                excedeLimiteTamano,
                processingType: 'NONE',
                extractionStatus: 'EXTRACTION_ERROR',
                tipoDocumental: CODIGOS.DESCONOCIDO,
                tiposDetectadosSecundarios: Object.freeze([]),
                esDocumentoCompuesto: false,
                metodoClasificacion: 'WHITEBOX_RULES',
                scoreHeuristico: 0,
                confianzaClasificacion: 0,
                evidencias: Object.freeze([]),
                segmentosDetectados: Object.freeze([]),
                securityFlags: Object.freeze([]),
                securityDetections: Object.freeze([]),
                contradictions: Object.freeze([]),
                warnings: Object.freeze(warnings),
                errors: Object.freeze([extractionError])
            });
        }

        // 1. Sanitizar cada página y aislar líneas maliciosas antes de cualquier regla
        const processedPages = [];
        let totalAlphanumericChars = 0;

        for (const page of normalizedPages) {
            const { sanitized, safeText, excludedLinesCount } = buildSafeEvidenceText(page.text);

            for (const flag of sanitized.securityFlags) {
                securityFlagsSet.add(flag);
            }
            for (const det of sanitized.detections) {
                securityDetections.push(Object.freeze({
                    ...det,
                    pagina: page.pageNumber
                }));
            }
            for (const c of sanitized.contradictions) {
                contradictions.push(Object.freeze({
                    ...c,
                    pagina: page.pageNumber
                }));
            }
            if (excludedLinesCount > 0) {
                warnings.push(`MALICIOUS_LINES_EXCLUDED_FROM_EVIDENCE:page=${page.pageNumber}:count=${excludedLinesCount}`);
            }

            const alphaCount = sanitized.normalizedText.replace(/[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ]/g, '').length;
            totalAlphanumericChars += alphaCount;

            processedPages.push({
                pageNumber: page.pageNumber,
                originalText: sanitized.originalText,
                normalizedText: sanitized.normalizedText,
                safeText,
                alphaCount,
                hasSecurityRisk: sanitized.hasSecurityRisk
            });
        }

        // También ejecutar detección de contradicciones a nivel de documento completo (sobre texto seguro)
        const fullSafeText = processedPages.map(p => p.safeText).filter(Boolean).join('\n\n');
        const docLevelSanitized = DocumentTextSanitizer.sanitize(fullSafeText);
        for (const c of docLevelSanitized.contradictions) {
            const alreadyPresent = contradictions.some(
                existing => existing.type === c.type && JSON.stringify(existing.values) === JSON.stringify(c.values)
            );
            if (!alreadyPresent) {
                contradictions.push(Object.freeze({ ...c, pagina: null }));
                securityFlagsSet.add(SECURITY_FLAGS.DOCUMENT_CONTRADICTION_DETECTED);
            }
        }

        // 2. Detección estricta de documentos escaneados sin capa de texto -> NEEDS_OCR
        if (totalAlphanumericChars < this.minAlphanumericChars) {
            warnings.push('NO_EXTRACTABLE_NATIVE_TEXT_REQUIRES_OCR');
            return Object.freeze({
                hashFisico,
                tamanoBytes,
                paginas: totalPages,
                excedeLimiteTamano,
                processingType: 'NONE',
                extractionStatus: 'NEEDS_OCR',
                tipoDocumental: CODIGOS.INDETERMINADO_SIN_TEXTO,
                tiposDetectadosSecundarios: Object.freeze([]),
                esDocumentoCompuesto: false,
                metodoClasificacion: 'WHITEBOX_RULES',
                scoreHeuristico: 0,
                confianzaClasificacion: 0,
                evidencias: Object.freeze([
                    Object.freeze({
                        regla: 'NO_NATIVE_TEXT_LAYER',
                        pagina: 1,
                        peso: 0,
                        fragmento: `${totalAlphanumericChars} caracteres alfanuméricos detectados`
                    })
                ]),
                segmentosDetectados: Object.freeze([]),
                securityFlags: Object.freeze(Array.from(securityFlagsSet)),
                securityDetections: Object.freeze(securityDetections),
                contradictions: Object.freeze(contradictions),
                warnings: Object.freeze(warnings),
                errors: Object.freeze([])
            });
        }

        // 3. Evaluación multipágina con segmentación
        const pageEvaluations = [];
        const typeStats = new Map(); // tipo -> { pages: number[], maxScore, totalScore, firstPage, evidencias[] }

        for (const page of processedPages) {
            const evaluation = evaluateRulesOnText(page.safeText, page.pageNumber, this.headerCharWindow);
            const top = evaluation.ranked[0] || null;
            const second = evaluation.ranked[1] || null;
            const margin = top ? (second ? top.score - second.score : top.score) : 0;

            let pageTipo = null;
            let pageAmbiguous = false;

            if (top && top.score >= this.pageMinScore) {
                if (second && second.score >= this.pageMinScore && margin < this.ambiguityMargin) {
                    pageAmbiguous = true;
                    warnings.push(`AMBIGUOUS_PAGE_CLASSIFICATION:page=${page.pageNumber}:${top.tipo}(${top.score})_vs_${second.tipo}(${second.score})`);
                } else {
                    pageTipo = top.tipo;
                }
            }

            pageEvaluations.push({
                pageNumber: page.pageNumber,
                tipo: pageTipo,
                score: top ? top.score : 0,
                ambiguous: pageAmbiguous,
                evidencias: pageTipo ? top.evidencias : [],
                allRanked: evaluation.ranked
            });

            if (pageTipo) {
                if (!typeStats.has(pageTipo)) {
                    typeStats.set(pageTipo, {
                        tipo: pageTipo,
                        pages: [],
                        maxScore: 0,
                        totalScore: 0,
                        firstPage: page.pageNumber,
                        evidencias: []
                    });
                }
                const stat = typeStats.get(pageTipo);
                stat.pages.push(page.pageNumber);
                stat.maxScore = Math.max(stat.maxScore, top.score);
                stat.totalScore += top.score;
                stat.evidencias.push(...top.evidencias);
            }
        }

        // 4. Construir segmentos contiguos por tipo documental
        const segmentosDetectados = [];
        let currentSegment = null;
        for (const pe of pageEvaluations) {
            if (!pe.tipo) {
                if (currentSegment) {
                    segmentosDetectados.push(Object.freeze({
                        tipoDocumental: currentSegment.tipoDocumental,
                        paginaInicio: currentSegment.paginaInicio,
                        paginaFin: currentSegment.paginaFin,
                        paginasDetectadas: Object.freeze([...currentSegment.paginasDetectadas]),
                        scoreMaximo: currentSegment.scoreMaximo,
                        reglas: Object.freeze(Array.from(currentSegment.reglas))
                    }));
                    currentSegment = null;
                }
                continue;
            }

            if (currentSegment && currentSegment.tipoDocumental === pe.tipo && pe.pageNumber === currentSegment.paginaFin + 1) {
                currentSegment.paginaFin = pe.pageNumber;
                currentSegment.paginasDetectadas.push(pe.pageNumber);
                currentSegment.scoreMaximo = Math.max(currentSegment.scoreMaximo, pe.score);
                for (const ev of pe.evidencias) currentSegment.reglas.add(ev.regla);
            } else {
                if (currentSegment) {
                    segmentosDetectados.push(Object.freeze({
                        tipoDocumental: currentSegment.tipoDocumental,
                        paginaInicio: currentSegment.paginaInicio,
                        paginaFin: currentSegment.paginaFin,
                        paginasDetectadas: Object.freeze([...currentSegment.paginasDetectadas]),
                        scoreMaximo: currentSegment.scoreMaximo,
                        reglas: Object.freeze(Array.from(currentSegment.reglas))
                    }));
                }
                currentSegment = {
                    tipoDocumental: pe.tipo,
                    paginaInicio: pe.pageNumber,
                    paginaFin: pe.pageNumber,
                    paginasDetectadas: [pe.pageNumber],
                    scoreMaximo: pe.score,
                    reglas: new Set(pe.evidencias.map(ev => ev.regla))
                };
            }
        }
        if (currentSegment) {
            segmentosDetectados.push(Object.freeze({
                tipoDocumental: currentSegment.tipoDocumental,
                paginaInicio: currentSegment.paginaInicio,
                paginaFin: currentSegment.paginaFin,
                paginasDetectadas: Object.freeze([...currentSegment.paginasDetectadas]),
                scoreMaximo: currentSegment.scoreMaximo,
                reglas: Object.freeze(Array.from(currentSegment.reglas))
            }));
        }

        // 5. Selección determinista del tipo primario, secundarios o abstención (DESCONOCIDO)
        const distinctTypes = Array.from(typeStats.values());
        const hasAnySecurityRisk = securityDetections.length > 0;

        // Caso A: Ninguna página alcanzó el umbral individual -> intentar agregación a nivel de documento completo
        if (distinctTypes.length === 0) {
            const docAggScores = {};
            const docAggEvidences = {};
            for (const pe of pageEvaluations) {
                for (const candidate of pe.allRanked) {
                    docAggScores[candidate.tipo] = (docAggScores[candidate.tipo] || 0) + candidate.score;
                    if (!docAggEvidences[candidate.tipo]) docAggEvidences[candidate.tipo] = [];
                    docAggEvidences[candidate.tipo].push(...candidate.evidencias);
                }
            }
            const aggRanked = Object.keys(docAggScores)
                .map(tipo => ({ tipo, score: docAggScores[tipo], evidencias: docAggEvidences[tipo] }))
                .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.tipo.localeCompare(b.tipo)));

            const topAgg = aggRanked[0] || null;
            const secondAgg = aggRanked[1] || null;
            const marginAgg = topAgg ? (secondAgg ? topAgg.score - secondAgg.score : topAgg.score) : 0;

            if (!topAgg || topAgg.score < this.documentMinScore || (secondAgg && marginAgg < this.ambiguityMargin)) {
                if (!topAgg || topAgg.score === 0) {
                    warnings.push('UNKNOWN_DOCUMENT_TYPE_WITH_NATIVE_TEXT');
                } else {
                    warnings.push('INSUFFICIENT_OR_AMBIGUOUS_CLASSIFICATION_EVIDENCE');
                }
                warnings.push('ABSTENTION_INSUFFICIENT_OR_AMBIGUOUS_EVIDENCE');
                return Object.freeze({
                    hashFisico,
                    tamanoBytes,
                    paginas: totalPages,
                    excedeLimiteTamano,
                    processingType: 'NATIVE_TEXT',
                    extractionStatus: 'PARTIAL',
                    tipoDocumental: CODIGOS.DESCONOCIDO,
                    tiposDetectadosSecundarios: Object.freeze([]),
                    esDocumentoCompuesto: false,
                    metodoClasificacion: 'WHITEBOX_RULES',
                    scoreHeuristico: topAgg ? topAgg.score : 0,
                    confianzaClasificacion: 0,
                    evidencias: Object.freeze(topAgg ? topAgg.evidencias.slice(0, 10) : []),
                    segmentosDetectados: Object.freeze([]),
                    securityFlags: Object.freeze(Array.from(securityFlagsSet)),
                    securityDetections: Object.freeze(securityDetections),
                    contradictions: Object.freeze(contradictions),
                    warnings: Object.freeze(warnings),
                    errors: Object.freeze([])
                });
            }

            return Object.freeze({
                hashFisico,
                tamanoBytes,
                paginas: totalPages,
                excedeLimiteTamano,
                processingType: 'NATIVE_TEXT',
                extractionStatus: 'SUCCESS',
                tipoDocumental: topAgg.tipo,
                tiposDetectadosSecundarios: Object.freeze([]),
                esDocumentoCompuesto: false,
                metodoClasificacion: 'WHITEBOX_RULES',
                scoreHeuristico: topAgg.score,
                confianzaClasificacion: computeConfidence(topAgg.score, marginAgg, hasAnySecurityRisk, false),
                evidencias: Object.freeze(topAgg.evidencias.slice(0, 20)),
                segmentosDetectados: Object.freeze(segmentosDetectados),
                securityFlags: Object.freeze(Array.from(securityFlagsSet)),
                securityDetections: Object.freeze(securityDetections),
                contradictions: Object.freeze(contradictions),
                warnings: Object.freeze(warnings),
                errors: Object.freeze([])
            });
        }

        // Caso B: Un único tipo documental detectado (documento simple o multipágina homogéneo)
        if (distinctTypes.length === 1) {
            const winner = distinctTypes[0];
            // Calcular margen contra el mejor candidato alternativo en páginas del documento
            let bestRunnerUpScore = 0;
            for (const pe of pageEvaluations) {
                for (const c of pe.allRanked) {
                    if (c.tipo !== winner.tipo && c.score > bestRunnerUpScore) {
                        bestRunnerUpScore = c.score;
                    }
                }
            }
            const margin = winner.maxScore - bestRunnerUpScore;

            return Object.freeze({
                hashFisico,
                tamanoBytes,
                paginas: totalPages,
                excedeLimiteTamano,
                processingType: 'NATIVE_TEXT',
                extractionStatus: 'SUCCESS',
                tipoDocumental: winner.tipo,
                tiposDetectadosSecundarios: Object.freeze([]),
                esDocumentoCompuesto: false,
                metodoClasificacion: 'WHITEBOX_RULES',
                scoreHeuristico: winner.maxScore,
                confianzaClasificacion: computeConfidence(winner.maxScore, margin, hasAnySecurityRisk, false),
                evidencias: Object.freeze(winner.evidencias.slice(0, 25)),
                segmentosDetectados: Object.freeze(segmentosDetectados),
                securityFlags: Object.freeze(Array.from(securityFlagsSet)),
                securityDetections: Object.freeze(securityDetections),
                contradictions: Object.freeze(contradictions),
                warnings: Object.freeze(warnings),
                errors: Object.freeze([])
            });
        }

        // Caso C: Documento compuesto (múltiples tipos documentales detectados en distintas páginas)
        warnings.push(`COMPOSITE_DOCUMENT_DETECTED:${distinctTypes.map(d => d.tipo).sort().join(',')}`);

        const executionTypes = distinctTypes.filter(d => {
            const def = TipoDocumentalCatalog.obtenerDefinicion(d.tipo);
            return def && def.categoria === CATEGORIA_DOCUMENTAL.EJECUCION_CUENTA;
        });
        if (executionTypes.length > 1) {
            warnings.push(`COMPOSITE_MULTIPLE_EXECUTION_TYPES:${executionTypes.map(d => d.tipo).sort().join(',')}`);
        }

        const sortedCandidates = [...distinctTypes].sort((a, b) => {
            const defA = TipoDocumentalCatalog.obtenerDefinicion(a.tipo);
            const defB = TipoDocumentalCatalog.obtenerDefinicion(b.tipo);
            const prioA = defA ? (COMPOSITE_CATEGORY_PRIORITY[defA.categoria] || 0) : 0;
            const prioB = defB ? (COMPOSITE_CATEGORY_PRIORITY[defB.categoria] || 0) : 0;
            if (prioB !== prioA) return prioB - prioA;
            if (b.pages.length !== a.pages.length) return b.pages.length - a.pages.length;
            if (b.maxScore !== a.maxScore) return b.maxScore - a.maxScore;
            if (a.firstPage !== b.firstPage) return a.firstPage - b.firstPage;
            return a.tipo.localeCompare(b.tipo);
        });

        const primary = sortedCandidates[0];
        const secondaryTypes = sortedCandidates
            .slice(1)
            .sort((a, b) => (a.firstPage !== b.firstPage ? a.firstPage - b.firstPage : a.tipo.localeCompare(b.tipo)))
            .map(item => item.tipo);

        // Combinar evidencias del tipo primario primero + resumen de evidencias de segmentos secundarios
        const combinedEvidences = [
            ...primary.evidencias,
            ...sortedCandidates.slice(1).flatMap(item => item.evidencias.slice(0, 2))
        ].slice(0, 35);

        const compositeConfidence = computeConfidence(
            primary.maxScore,
            executionTypes.length > 1 ? 10 : 25,
            hasAnySecurityRisk,
            false
        );

        return Object.freeze({
            hashFisico,
            tamanoBytes,
            paginas: totalPages,
            excedeLimiteTamano,
            processingType: 'NATIVE_TEXT',
            extractionStatus: 'SUCCESS',
            tipoDocumental: primary.tipo,
            tiposDetectadosSecundarios: Object.freeze(secondaryTypes),
            esDocumentoCompuesto: true,
            metodoClasificacion: 'WHITEBOX_RULES',
            scoreHeuristico: primary.maxScore,
            confianzaClasificacion: compositeConfidence,
            evidencias: Object.freeze(combinedEvidences),
            segmentosDetectados: Object.freeze(segmentosDetectados),
            securityFlags: Object.freeze(Array.from(securityFlagsSet)),
            securityDetections: Object.freeze(securityDetections),
            contradictions: Object.freeze(contradictions),
            warnings: Object.freeze(warnings),
            errors: Object.freeze([])
        });
    }
}

module.exports = {
    RuleBasedDocumentClassifier,
    extractPagesFromPdfBuffer,
    buildSafeEvidenceText,
    PAGE_CLASSIFICATION_RULES
};
