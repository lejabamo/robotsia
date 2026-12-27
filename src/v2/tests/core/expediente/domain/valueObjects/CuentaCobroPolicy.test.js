const CuentaCobroPolicy = require('../../../../../core/expediente/domain/valueObjects/CuentaCobroPolicy');
const { CuentaPeriodoResolver } = require('../../../../../infrastructure/classification/CuentaPeriodoResolver');
const { RuleBasedDocumentClassifier } = require('../../../../../infrastructure/classification/RuleBasedDocumentClassifier');
const { ContractMetadataExtractor } = require('../../../../../infrastructure/extraction/ContractMetadataExtractor');
const { AnalizarExpedienteDocumentalUseCase } = require('../../../../../core/expediente/application/AnalizarExpedienteDocumentalUseCase');
const TipoDocumentalCatalog = require('../../../../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const { filtrarEnlacesPorPoliticaCuentas } = require('../../../../../../playwright/secop-download');

const { CODIGOS } = TipoDocumentalCatalog;
const {
    ESCENARIOS,
    parsearCuentasSolicitadas,
    calcularPlanCuentaCobro,
    seleccionarDocumentosSegunPolitica,
    construirResumenTramite
} = CuentaCobroPolicy;

function crearRepositorioMemoria() {
    const store = new Map();
    const decisiones = new Map();
    return {
        async buscarPorId(expedienteId) {
            return null;
        },
        async obtenerAnalisisPorSolicitud(solicitudId, numeroCuenta) {
            return store.get(`${solicitudId}:${numeroCuenta}`) || null;
        },
        async obtenerAnalisisPorExpedienteId(expedienteId) {
            return store.get(expedienteId) || null;
        },
        listarDecisionesHumanas(expedienteId) {
            return decisiones.get(expedienteId) || [];
        },
        registrarDecisionHumana(decision) {
            const list = decisiones.get(decision.expedienteId) || [];
            list.push(decision);
            decisiones.set(decision.expedienteId, list);
            return decision;
        },
        async guardarAnalisisAtomico({ expediente, analysisResult }) {
            const versionConcurrencia = 1;
            const record = { expediente, analysisSnapshot: analysisResult, versionConcurrencia, snapshotHash: 'snap-1' };
            store.set(expediente.id, record);
            return { versionConcurrencia, snapshotHash: 'snap-1' };
        }
    };
}

function makeDocEntrada(hash, text) {
    return {
        hashFisico: hash,
        storageLocator: `/tmp/${hash}.pdf`,
        tamanoBytes: 1024,
        pages: [{ pageNumber: 1, text }]
    };
}

describe('CuentaCobroPolicy - Reglas normativas de cuentas individuales y agrupadas', () => {
    test('parsearCuentasSolicitadas soporta individuales, listas y rangos sin confundir años', () => {
        expect(parsearCuentasSolicitadas(1)).toEqual([1]);
        expect(parsearCuentasSolicitadas('1 y 2')).toEqual([1, 2]);
        expect(parsearCuentasSolicitadas('1, 2 y 3')).toEqual([1, 2, 3]);
        expect(parsearCuentasSolicitadas('1, 2, 3 y 4')).toEqual([1, 2, 3, 4]);
        expect(parsearCuentasSolicitadas('Cuentas 5, 6 y 7 del contrato 4940-2026')).toEqual([5, 6, 7]);
        expect(parsearCuentasSolicitadas('5-7')).toEqual([5, 6, 7]);
        expect(parsearCuentasSolicitadas('8 al 10')).toEqual([8, 9, 10]);
    });

    test('Escenario A (Ejemplos 1, 2, 3 y tabla Caso A): comienza en 1 -> no exige CE y descarga informes del grupo solicitado', () => {
        const p1 = calcularPlanCuentaCobro('1');
        expect(p1.escenario).toBe(ESCENARIOS.PRIMERA_CUENTA);
        expect(p1.requiereComprobanteEgreso).toBe(false);
        expect(p1.cuentaComprobanteRequerida).toBeNull();
        expect(p1.cuentasInformesRequeridas).toEqual([1]);

        const p12 = calcularPlanCuentaCobro('1 y 2');
        expect(p12.escenario).toBe(ESCENARIOS.PRIMERA_CUENTA);
        expect(p12.requiereComprobanteEgreso).toBe(false);
        expect(p12.cuentasInformesRequeridas).toEqual([1, 2]);
        expect(p12.preferirInformeAgrupadoExacto).toBe(true);

        const p123 = calcularPlanCuentaCobro([1, 2, 3]);
        expect(p123.requiereComprobanteEgreso).toBe(false);
        expect(p123.cuentasInformesRequeridas).toEqual([1, 2, 3]);

        const p1234 = calcularPlanCuentaCobro('1, 2, 3 y 4');
        expect(p1234.requiereComprobanteEgreso).toBe(false);
        expect(p1234.cuentasInformesRequeridas).toEqual([1, 2, 3, 4]);
    });

    test('Escenario A (Ejemplo 2): si existe informe agrupado 1 y 2, descarga únicamente el agrupado y omite individuales 1 y 2', () => {
        const plan = calcularPlanCuentaCobro('1 y 2');
        const candidatosSup = [
            { id: 'sup-1', nombre: 'Informe Supervisor Cuenta 1.pdf' },
            { id: 'sup-2', nombre: 'Informe Supervisor Cuenta 2.pdf' },
            { id: 'sup-1-2', nombre: 'Informe Supervisor Cuentas 1 y 2.pdf' }
        ];

        const selSup = seleccionarDocumentosSegunPolitica(candidatosSup, plan, CODIGOS.INFORME_SUPERVISOR);
        expect(selSup.modoSeleccion).toBe('AGRUPADO_EXACTO');
        expect(selSup.requeridos.map(c => c.id)).toEqual(['sup-1-2']);
        expect(selSup.omitidos.map(c => c.id)).toEqual(['sup-1', 'sup-2']);

        const selCe = seleccionarDocumentosSegunPolitica(
            [{ id: 'ce-1', nombre: 'CE Cuenta 1.pdf' }],
            plan,
            CODIGOS.COMPROBANTE_EGRESO
        );
        expect(selCe.aplica).toBe(false);
        expect(selCe.requeridos).toEqual([]);
        expect(selCe.faltante).toBeNull();
    });

    test('Escenario B (Ejemplos 4, 5, 6 y tabla Caso B): cuenta > 1 exige CE e informes de (primeraCuenta - 1)', () => {
        const casos = [
            { input: '2', anterior: 1 },
            { input: '2 y 3', anterior: 1 },
            { input: '3', anterior: 2 },
            { input: '3 y 4', anterior: 2 },
            { input: '4 y 5', anterior: 3 },
            { input: '5, 6 y 7', anterior: 4 },
            { input: '8, 9 y 10', anterior: 7 }
        ];

        for (const c of casos) {
            const plan = calcularPlanCuentaCobro(c.input);
            expect(plan.escenario).toBe(ESCENARIOS.CUENTA_POSTERIOR);
            expect(plan.requiereComprobanteEgreso).toBe(true);
            expect(plan.cuentaComprobanteRequerida).toBe(c.anterior);
            expect(plan.cuentasInformesRequeridas).toEqual([c.anterior]);
        }
    });

    test('Regla 3: si falta el comprobante de egreso requerido, bloquea y no sustituye con otras cuentas', () => {
        const plan = calcularPlanCuentaCobro('3 y 4'); // requiere CE de cuenta 2
        const ceDisponibles = [
            { id: 'ce-1', nombre: 'Comprobante de Egreso Cuenta 1.pdf' },
            { id: 'ce-3', nombre: 'Comprobante de Egreso Cuenta 3.pdf' }
        ];

        const selCe = seleccionarDocumentosSegunPolitica(ceDisponibles, plan, CODIGOS.COMPROBANTE_EGRESO);
        expect(selCe.requeridos).toEqual([]);
        expect(selCe.faltante).not.toBeNull();
        expect(selCe.faltante.cuentaRequerida).toBe(2);
    });

    test('Regla Especial: solicitud de cuentas 3 y 4 acepta informe agrupado anterior 1 y 2 cuando no hay informe individual de la 2', () => {
        const plan = calcularPlanCuentaCobro('3 y 4'); // anterior = 2
        const informes = [
            { id: 'inf-1-2', nombre: 'Informe Supervisor Cuentas 1 y 2.pdf' },
            { id: 'inf-3-4', nombre: 'Informe Supervisor Cuentas 3 y 4.pdf' }
        ];

        const sel = seleccionarDocumentosSegunPolitica(informes, plan, CODIGOS.INFORME_SUPERVISOR);
        expect(sel.modoSeleccion).toBe('AGRUPADO_ANTERIOR_INCLUYE_CUENTA');
        expect(sel.requeridos.map(i => i.id)).toEqual(['inf-1-2']);
        expect(sel.faltante).toBeNull();

        // También funciona a través del helper de secop-download.js
        const filtrado = filtrarEnlacesPorPoliticaCuentas(informes, [3, 4], CODIGOS.INFORME_SUPERVISOR);
        expect(filtrado.requeridos.map(i => i.id)).toEqual(['inf-1-2']);
    });

    test('CuentaPeriodoResolver reconoce listas agrupadas de 3+ cuentas sin generar contradicción', () => {
        const resolver = new CuentaPeriodoResolver();
        const res = resolver.resolveDocument({
            tipoDocumental: CODIGOS.INFORME_SUPERVISOR,
            codigoContratoEsperado: '4940-2026',
            numeroCuentaSolicitada: 1,
            pages: [{
                pageNumber: 1,
                text: 'CONTRATO DE PRESTACION DE SERVICIOS No. 4940-2026\nINFORME DE SUPERVISION CUENTAS 1, 2 y 3\nPERIODO DEL INFORME: 01/01/2026 al 31/03/2026'
            }]
        });

        expect(res.coincideContrato).toBe(true);
        expect(res.esDocumentoAgrupado).toBe(true);
        expect(res.cuentasDetectadas).toEqual([1, 2, 3]);
        expect(res.numeroCuentaDetectada).toBe(1);
        expect(res.contradictions).toHaveLength(0);
    });

    test('UseCase: Escenario A (cuentas 1 y 2) no exige CE y selecciona informe agrupado 1 y 2', async () => {
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: crearRepositorioMemoria(),
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        const res = await useCase.ejecutar({
            solicitudId: 501,
            codigoContrato: '4940-2026',
            cuentasSolicitadas: [1, 2],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada('h-sup-1', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTA No. 1'),
                makeDocEntrada('h-sup-12', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTAS 1 y 2'),
                makeDocEntrada('h-con-12', 'GC-F04 INFORME DE CONTRATISTA CONTRATO 4940-2026 CUENTAS 1 y 2')
            ]
        });

        expect(res.politicaCuentaCobro.escenario).toBe(ESCENARIOS.PRIMERA_CUENTA);
        expect(res.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_1'].estadoSlot).toBe('NOT_APPLICABLE');
        expect(res.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_1'].esObligatorio).toBe(false);
        expect(res.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_1_2'].estadoSlot).toBe('PERTINENT_OK');
        expect(res.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_1_2'].activo.hashFisico).toBe('h-sup-12');
        expect(res.seleccionActivaPorSlot['INFORME_CONTRATISTA::CUENTA_1_2'].estadoSlot).toBe('PERTINENT_OK');
    });

    test('UseCase: Escenario B (cuentas 3 y 4) exige CE de cuenta 2 y acepta informe agrupado anterior 1 y 2', async () => {
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: crearRepositorioMemoria(),
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        // Sin CE de cuenta 2 -> bloquea en COMPROBANTE_EGRESO::CUENTA_2 aunque exista CE de cuenta 3
        const sinCe2 = await useCase.ejecutar({
            solicitudId: 502,
            codigoContrato: '4940-2026',
            cuentasSolicitadas: [3, 4],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada('h-ce-3', 'COMPROBANTE DE EGRESO No. 9903 CONTRATO 4940-2026 CUENTA No. 3'),
                makeDocEntrada('h-sup-12', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTAS 1 y 2'),
                makeDocEntrada('h-con-12', 'GC-F04 INFORME DE CONTRATISTA CONTRATO 4940-2026 CUENTAS 1 y 2')
            ]
        });

        expect(sinCe2.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_2'].estadoSlot).toBe('MISSING');
        expect(sinCe2.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_2'].motivoBloqueo).toBe('MISSING_MANDATORY_DOCUMENT:COMPROBANTE_EGRESO::CUENTA_2');
        expect(sinCe2.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_2'].estadoSlot).toBe('PERTINENT_OK');
        expect(sinCe2.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_2'].activo.hashFisico).toBe('h-sup-12');
        expect(sinCe2.seleccionActivaPorSlot['INFORME_CONTRATISTA::CUENTA_2'].estadoSlot).toBe('PERTINENT_OK');

        // Con CE de cuenta 2 -> COMPROBANTE_EGRESO::CUENTA_2 pasa a PERTINENT_OK
        const conCe2 = await useCase.ejecutar({
            solicitudId: 503,
            codigoContrato: '4940-2026',
            cuentasSolicitadas: [3, 4],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada('h-ce-2', 'COMPROBANTE DE EGRESO No. 9902 CONTRATO 4940-2026 CUENTA No. 2'),
                makeDocEntrada('h-sup-12', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTAS 1 y 2'),
                makeDocEntrada('h-con-12', 'GC-F04 INFORME DE CONTRATISTA CONTRATO 4940-2026 CUENTAS 1 y 2')
            ]
        });

        expect(conCe2.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_2'].estadoSlot).toBe('PERTINENT_OK');
        expect(conCe2.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_2'].activo.hashFisico).toBe('h-ce-2');
    });

    test('UseCase: conflicto en OTROSI_MODIFICACION::GLOBAL (SOPORTE_COMPLEMENTARIO_MULTIPLE) se resuelve con decisión humana y queda en 0 conflictos', async () => {
        const repo = crearRepositorioMemoria();
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: repo,
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        const docs = [
            makeDocEntrada('h-otr-sol', 'OTROSI No. 01 AL CONTRATO 4276-2026 SOLICITUD MODIFICATORIA'),
            makeDocEntrada('h-otr-fir', 'OTROSI No. 01 AL CONTRATO 4276-2026 FIRMADO POR LAS PARTES')
        ];

        const inicial = await useCase.ejecutar({
            solicitudId: 504,
            codigoContrato: '4276-2026',
            cuentasSolicitadas: [2],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: docs
        });

        expect(inicial.seleccionActivaPorSlot['OTROSI_MODIFICACION::GLOBAL'].estadoSlot).toBe('VERSION_CONFLICT_REQUIRES_REVIEW');
        expect(inicial.evaluacionEstado.conflictosPendientes.some(c => c.slotKey === 'OTROSI_MODIFICACION::GLOBAL')).toBe(true);

        repo.registrarDecisionHumana({
            decisionId: 'RES-504-OTROSI',
            expedienteId: inicial.expedienteId,
            tipoDecision: 'RESOLUCION_CONFLICTO_VERSION',
            responsable: 'estivenmendezr@gmail.com',
            fechaDecision: new Date().toISOString(),
            motivo: 'Se selecciona el Otrosí firmado como versión oficial',
            objetivoSlotOConflicto: 'OTROSI_MODIFICACION::GLOBAL',
            resolucion: {
                hashSeleccionado: 'h-otr-fir',
                hashesEvaluados: ['h-otr-fir', 'h-otr-sol']
            }
        });

        const reanalizado = await useCase.ejecutar({
            solicitudId: 504,
            codigoContrato: '4276-2026',
            cuentasSolicitadas: [2],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: docs
        });

        expect(reanalizado.seleccionActivaPorSlot['OTROSI_MODIFICACION::GLOBAL'].estadoSlot).toBe('HUMAN_RESOLVED_OK');
        expect(reanalizado.seleccionActivaPorSlot['OTROSI_MODIFICACION::GLOBAL'].activo.hashFisico).toBe('h-otr-fir');
        expect(reanalizado.evaluacionEstado.conflictosPendientes).toHaveLength(0);
    });

    test('UseCase: motivosBloqueo en Escenario A (cuenta 1) no bloquea por COMPROBANTE_EGRESO (NOT_APPLICABLE)', async () => {
        const repo = crearRepositorioMemoria();
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: repo,
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        const res = await useCase.ejecutar({
            solicitudId: 505,
            codigoContrato: '4940-2026',
            cuentasSolicitadas: [1],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada('h-sup-1', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTA No. 1'),
                makeDocEntrada('h-con-1', 'GC-F04 INFORME DE CONTRATISTA CONTRATO 4940-2026 CUENTA No. 1')
            ]
        });

        expect(res.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_1'].estadoSlot).toBe('NOT_APPLICABLE');
        const motivos = res.evaluacionEstado.completitudFinal.motivosBloqueo;
        expect(motivos.some(m => m.includes('COMPROBANTE_EGRESO'))).toBe(false);
    });

    test('UseCase: motivosBloqueo en Escenario B (cuenta 2) evalúa CUENTA_1 y no genera falsos bloqueos ::CUENTA_2', async () => {
        const repo = crearRepositorioMemoria();
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: repo,
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        const res = await useCase.ejecutar({
            solicitudId: 506,
            codigoContrato: '4940-2026',
            cuentasSolicitadas: [2],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada('h-ce-1', 'COMPROBANTE DE EGRESO No. 101 CONTRATO 4940-2026 CUENTA No. 1'),
                makeDocEntrada('h-sup-1', 'GC-F05 INFORME DE SUPERVISION CONTRATO 4940-2026 CUENTA No. 1'),
                makeDocEntrada('h-con-1', 'GC-F04 INFORME DE CONTRATISTA CONTRATO 4940-2026 CUENTA No. 1')
            ]
        });

        expect(res.seleccionActivaPorSlot['COMPROBANTE_EGRESO::CUENTA_1'].estadoSlot).toBe('PERTINENT_OK');
        expect(res.seleccionActivaPorSlot['INFORME_SUPERVISOR::CUENTA_1'].estadoSlot).toBe('PERTINENT_OK');
        expect(res.seleccionActivaPorSlot['INFORME_CONTRATISTA::CUENTA_1'].estadoSlot).toBe('PERTINENT_OK');

        const motivos = res.evaluacionEstado.completitudFinal.motivosBloqueo;
        expect(motivos.some(m => m.includes('::CUENTA_2'))).toBe(false);
        expect(motivos.some(m => m.includes('COMPROBANTE_EGRESO::CUENTA_1'))).toBe(false);
        expect(motivos.some(m => m.includes('INFORME_SUPERVISOR::CUENTA_1'))).toBe(false);
        expect(motivos.some(m => m.includes('INFORME_CONTRATISTA::CUENTA_1'))).toBe(false);
    });

    test('construirResumenTramite: Ejemplo 1 y 2 (Primera cuenta individual y agrupada) -> No requerido y Listo para validación', () => {
        const ej1 = construirResumenTramite({
            codigoContrato: 'CPS-2026-001',
            contratista: 'Juan Carlos Pérez Gómez',
            contratistaVerificado: true,
            cuentasSolicitadas: '1'
        });
        expect(ej1.titulo).toBe('PRIMERA CUENTA DE COBRO');
        expect(ej1.cuentasLabel).toBe('1');
        expect(ej1.tipoSolicitud).toBe('Primera cuenta');
        expect(ej1.comprobanteEgresoEtiqueta).toBe('Comprobante de egreso anterior');
        expect(ej1.comprobanteEgresoValor).toBe('No requerido');
        expect(ej1.estadoValidacion).toBe('Listo para validación documental');
        expect(ej1.contratistaEncontrado).toBe(true);

        const ej2 = construirResumenTramite({
            codigoContrato: 'CPS-2026-002',
            contratista: 'María Fernanda López',
            cuentasSolicitadas: '1 y 2'
        });
        expect(ej2.titulo).toBe('PRIMERA SOLICITUD DE COBRO');
        expect(ej2.cuentasLabel).toBe('1 y 2');
        expect(ej2.tipoSolicitud).toBe('Primera solicitud agrupada');
        expect(ej2.comprobanteEgresoValor).toBe('No requerido');
        expect(ej2.estadoValidacion).toBe('Listo para validación documental');
    });

    test('construirResumenTramite: Ejemplo 3 y 4 (Cuentas posteriores 3 y 4; 5, 6 y 7) -> CE Cuenta 2 / Cuenta 4', () => {
        const ej3 = construirResumenTramite({
            codigoContrato: 'CPS-2026-003',
            contratista: 'Carlos Andrés Martínez',
            cuentasSolicitadas: '3 y 4'
        });
        expect(ej3.titulo).toBe('CUENTAS DE COBRO POR TRAMITAR');
        expect(ej3.cuentasLabel).toBe('3 y 4');
        expect(ej3.tipoSolicitud).toBe('Cuentas posteriores agrupadas');
        expect(ej3.comprobanteEgresoEtiqueta).toBe('Comprobante de egreso requerido');
        expect(ej3.comprobanteEgresoValor).toBe('Cuenta 2');
        expect(ej3.informesValidacionLabel).toBe('Cuenta 2 (anterior)');
        expect(ej3.estadoValidacion).toBe('Pendiente de validación documental');

        const ej4 = construirResumenTramite({
            codigoContrato: 'CPS-2026-004',
            contratista: 'Ana Lucía Rodríguez',
            cuentasSolicitadas: '5, 6 y 7'
        });
        expect(ej4.cuentasLabel).toBe('5, 6 y 7');
        expect(ej4.comprobanteEgresoValor).toBe('Cuenta 4');
    });

    test('construirResumenTramite: contratista ausente o placeholder (NO_ENCONTRADO) genera advertencia y null', () => {
        const res = construirResumenTramite({
            codigoContrato: 'CPS-2026-999',
            contratista: 'NO_ENCONTRADO',
            cuentasSolicitadas: '2'
        });
        expect(res.contratista).toBeNull();
        expect(res.contratistaEncontrado).toBe(false);
        expect(res.advertenciaContratista).toMatch(/No se encontró/i);
    });

    test('parsearCuentasSolicitadas y extraerDatosCorreoLocal soportan conectores pegados (1y2, 3y4) y agrupados', () => {
        expect(parsearCuentasSolicitadas('1y2')).toEqual([1, 2]);
        expect(parsearCuentasSolicitadas('3y4')).toEqual([3, 4]);
        expect(parsearCuentasSolicitadas('1,2y3')).toEqual([1, 2, 3]);

        const { extraerDatosCorreoDeterminista } = require('../../../../../../ai/extractor');
        const e1 = extraerDatosCorreoDeterminista('CONTRATO 4940-2026 - CUENTA 1y2', 'Adjunto documentos', 'user@test.com');
        expect(e1.contrato).toBe('4940-2026');
        expect(e1.numeroPago).toBe('1 y 2');
        expect(e1.ambiguo).toBe(false);

        const e2 = extraerDatosCorreoDeterminista('CONTRATO 4379-2026 - CUENTA 3y4', '', 'user@test.com');
        expect(e2.contrato).toBe('4379-2026');
        expect(e2.numeroPago).toBe('3 y 4');
        expect(e2.ambiguo).toBe(false);

        const e3 = extraerDatosCorreoDeterminista('CONTRATO 4275-2026 - CUENTAS 5, 6 y 7', '', 'user@test.com');
        expect(e3.contrato).toBe('4275-2026');
        expect(e3.numeroPago).toBe('5, 6 y 7');
        expect(e3.ambiguo).toBe(false);
    });

    test('Escenario A cuenta individual 1 acepta informe agrupado 1 y 2 como fallback (AGRUPADO_INCLUYE_CUENTA_1)', () => {
        const plan = calcularPlanCuentaCobro('1');
        const informes = [{ id: 'inf-1-2', nombre: 'GC-F05 INFORME DE SUPERVISION CUENTAS 1 y 2.pdf' }];
        const sel = seleccionarDocumentosSegunPolitica(informes, plan, CODIGOS.INFORME_SUPERVISOR);
        expect(sel.modoSeleccion).toBe('AGRUPADO_INCLUYE_CUENTA_1');
        expect(sel.requeridos.map(i => i.id)).toEqual(['inf-1-2']);
        expect(sel.faltante).toBeNull();
    });

    test('UseCase integral: corroboración OCR con ruido (CC 34:320.981 / 4941-2026), COMPLEMENTARY_SUPPORTS_OK y ruido en contratista', async () => {
        const repo = crearRepositorioMemoria();
        const useCase = new AnalizarExpedienteDocumentalUseCase({
            expedienteRepository: repo,
            classifier: new RuleBasedDocumentClassifier(),
            periodResolver: new CuentaPeriodoResolver(),
            metadataExtractor: new ContractMetadataExtractor()
        });

        const res = await useCase.ejecutar({
            solicitudId: 510,
            codigoContrato: '4941-2026',
            cuentasSolicitadas: [1],
            aplicarPoliticaCuentasCobro: true,
            documentosEntrada: [
                makeDocEntrada(
                    'h-claus',
                    'CLAUSULADO COMPLEMENTARIO AL CONTRATO DE PRESTACIÓN DE SERVICIOS No. 4941-2026\n'
                    + 'CONTRATISTA: ADRIANA ISABEL BRAVO BAOS\n'
                    + 'DOCUMENTO DE IDENTIDAD: C.C. 34.320.981\n'
                    + 'OBJETO: PRESTAR SERVICIOS PROFESIONALES DE APOYO TÉCNICO OPERATIVO.'
                ),
                makeDocEntrada(
                    'h-acta',
                    'ACTA DE INICIO F05-01-GJ CONTRATO DE PRESTACIÓN DE SERVICIOS No. 4941-2026\n'
                    + 'CONTRATISTA: ADRIANA ISABEL BRAVO BAOS No. DE .\n'
                    + 'FECHA DE INICIO: 13/11/2026\nPLAZO: 2 MESES'
                ),
                makeDocEntrada(
                    'h-desig',
                    'Gobernación del Cauca\nAsunto: Designación Supervisión de contratos\n'
                    + 'ADRIANA ISABEL BRAVO BAOS CC 34:320.981 de Popayán\nSISTEMAS DE 4941-2026'
                ),
                makeDocEntrada('h-rp1', 'REGISTRO PRESUPUESTAL DE COMPROMISO\nRegistro No. 1001\nVigencia Fiscal: 2026\nCONTRATO No. 4941-2026'),
                makeDocEntrada('h-rp2', 'REGISTRO PRESUPUESTAL DE COMPROMISO\nRegistro No. 1002\nVigencia Fiscal: 2026\nCONTRATO No. 4941-2026')
            ]
        });

        expect(res.seleccionActivaPorSlot['DESIGNACION_SUPERVISION::GLOBAL'].estadoSlot).toBe('PERTINENT_OK');
        expect(res.seleccionActivaPorSlot['REGISTRO_PRESUPUESTAL::GLOBAL'].estadoSlot).toBe('COMPLEMENTARY_SUPPORTS_OK');
        expect(res.datosContratoConsolidados.campos.contratista.estadoValidacion).toBe('VERIFIED');
        expect(res.datosContratoConsolidados.campos.contratista.valorNormalizado).toBe('ADRIANA ISABEL BRAVO BAOS');

        const motivos = res.evaluacionEstado.completitudFinal.motivosBloqueo;
        expect(motivos.some(m => m.includes('DESIGNACION_SUPERVISION'))).toBe(false);
        expect(motivos.some(m => m.includes('REGISTRO_PRESUPUESTAL'))).toBe(false);
        expect(motivos.some(m => m.includes('CONTRADICTION:CLAUSULADO_CONTRATO'))).toBe(false);
    });
});
