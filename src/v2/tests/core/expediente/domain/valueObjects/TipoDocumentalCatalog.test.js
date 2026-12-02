const TipoDocumentalCatalog = require('../../../../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const TipoDocumental = require('../../../../../core/expediente/domain/valueObjects/TipoDocumental');
const ExpedienteSIA = require('../../../../../core/expediente/domain/ExpedienteSIA');

describe('TipoDocumentalCatalog (AGENT-01.1 — Taxonomía Canónica)', () => {
    it('debe exponer un catálogo cerrado, inmutable y con los 12 códigos canónicos', () => {
        expect(Object.isFrozen(TipoDocumentalCatalog)).toBe(true);
        expect(Object.isFrozen(TipoDocumentalCatalog.DEFINICIONES)).toBe(true);
        expect(TipoDocumentalCatalog.CODIGOS_VALIDOS).toHaveLength(12);

        expect(TipoDocumentalCatalog.CODIGOS_VALIDOS).toEqual(expect.arrayContaining([
            'CLAUSULADO_CONTRATO',
            'ACTA_INICIO',
            'INFORME_SUPERVISOR',
            'INFORME_CONTRATISTA',
            'COMPROBANTE_EGRESO',
            'REGISTRO_PRESUPUESTAL',
            'CDP',
            'CERTIFICADO_ARL',
            'DESIGNACION_SUPERVISION',
            'OTROSI_MODIFICACION',
            'DESCONOCIDO',
            'INDETERMINADO_SIN_TEXTO'
        ]));
    });

    it('debe diferenciar obligatorios, opcionales y excepciones no integrables', () => {
        expect(TipoDocumentalCatalog.OBLIGATORIOS_CUENTA_DEFAULT).toEqual([
            'CLAUSULADO_CONTRATO',
            'ACTA_INICIO',
            'INFORME_SUPERVISOR',
            'INFORME_CONTRATISTA',
            'COMPROBANTE_EGRESO'
        ]);

        expect(TipoDocumentalCatalog.EXCEPCIONES_NO_INTEGRABLES).toEqual(expect.arrayContaining([
            'DESCONOCIDO',
            'INDETERMINADO_SIN_TEXTO'
        ]));

        expect(TipoDocumentalCatalog.puedeCompletarSlot('INFORME_SUPERVISOR')).toBe(true);
        expect(TipoDocumentalCatalog.puedeCompletarSlot('DESCONOCIDO')).toBe(false);
        expect(TipoDocumentalCatalog.puedeCompletarSlot('INDETERMINADO_SIN_TEXTO')).toBe(false);
    });

    it('debe exigir pertinencia de cuenta en documentos recurrentes de ejecución y marcar impacto en cronograma en actas/otrosí', () => {
        expect(TipoDocumentalCatalog.requierePertinenciaCuenta('INFORME_SUPERVISOR')).toBe(true);
        expect(TipoDocumentalCatalog.requierePertinenciaCuenta('INFORME_CONTRATISTA')).toBe(true);
        expect(TipoDocumentalCatalog.requierePertinenciaCuenta('COMPROBANTE_EGRESO')).toBe(true);
        expect(TipoDocumentalCatalog.requierePertinenciaCuenta('CLAUSULADO_CONTRATO')).toBe(false);
        expect(TipoDocumentalCatalog.requierePertinenciaCuenta('ACTA_INICIO')).toBe(false);

        expect(TipoDocumentalCatalog.afectaCronogramaCuentas('OTROSI_MODIFICACION')).toBe(true);
        expect(TipoDocumentalCatalog.afectaCronogramaCuentas('ACTA_INICIO')).toBe(true);
        expect(TipoDocumentalCatalog.afectaCronogramaCuentas('CERTIFICADO_ARL')).toBe(false);
    });

    it('debe declarar política REQUIRES_REVIEW ante conflictos de versión en todos los documentos (sin auto-selección de última versión)', () => {
        for (const def of Object.values(TipoDocumentalCatalog.DEFINICIONES)) {
            expect(def.politicaConflictoVersion).toBe(TipoDocumentalCatalog.POLITICA_CONFLICTO_VERSION.REQUIRES_REVIEW);
        }
    });

    it('debe validar códigos contra el catálogo y rechazar tipos arbitrarios o no registrados', () => {
        expect(TipoDocumentalCatalog.esCodigoValido('CERTIFICADO_ARL')).toBe(true);
        expect(TipoDocumentalCatalog.esCodigoValido('DOCUMENTO_INVENTADO')).toBe(false);
        expect(TipoDocumentalCatalog.esCodigoValido('')).toBe(false);
        expect(TipoDocumentalCatalog.esCodigoValido(null)).toBe(false);

        const vo = TipoDocumentalCatalog.crearTipoDocumental('ACTA_INICIO');
        expect(vo).toBeInstanceOf(TipoDocumental);
        expect(vo.codigo).toBe('ACTA_INICIO');

        expect(() => TipoDocumentalCatalog.crearTipoDocumental('TIPO_INYECTADO')).toThrow('fuera del catálogo canónico');
    });

    it('debe producir un inventario base compatible directamente con ExpedienteSIA.inicializar()', () => {
        const inv = TipoDocumentalCatalog.crearInventarioBase('INV-SIA-2026-V1');
        const expediente = new ExpedienteSIA('EXP-SYN-001');
        expediente.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);

        expect(expediente.inventarioSnapshot.versionId).toBe('INV-SIA-2026-V1');
        expect(expediente.obtenerFaltantes()).toEqual(TipoDocumentalCatalog.OBLIGATORIOS_CUENTA_DEFAULT);
        expect(expediente.esCompleto()).toBe(false);
    });

    it('debe exponer taxonomía de pertinencia de cuenta y relaciones documentales', () => {
        expect(TipoDocumentalCatalog.PERTINENCIA_CUENTA_ORIGEN).toEqual({
            EXPLICIT: 'EXPLICIT',
            INFERRED: 'INFERRED',
            INDETERMINATE: 'INDETERMINATE'
        });

        expect(TipoDocumentalCatalog.RELACION_DOCUMENTAL).toEqual({
            DUPLICADO_FISICO: 'DUPLICADO_FISICO',
            VERSION_VARIANTE: 'VERSION_VARIANTE',
            CONTRADICCION: 'CONTRADICCION',
            CONTRATO_DISTINTO: 'CONTRATO_DISTINTO'
        });
    });
});
