const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ExpedienteSIA = require('../../../core/expediente/domain/ExpedienteSIA');
const OrigenDocumento = require('../../../core/expediente/domain/valueObjects/OrigenDocumento');
const TipoDocumentalCatalog = require('../../../core/expediente/domain/valueObjects/TipoDocumentalCatalog');
const {
    SqliteExpedienteRepository,
    OptimisticConcurrencyError,
    SCHEMA_VERSION
} = require('../../../infrastructure/persistence/SqliteExpedienteRepository');

function sha(seed) {
    return crypto.createHash('sha256').update(seed).digest('hex');
}

describe('AGENT-01.4 — SqliteExpedienteRepository (Persistencia Atómica, Hidratación y Concurrencia)', () => {
    let tempDir;
    let dbPath;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-sqlite-test-'));
        dbPath = path.join(tempDir, 'expedientes-test.db');
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('1. Migración aditiva ejecutada repetidamente es 100% idempotente y reporta versión de esquema', () => {
        const repo = new SqliteExpedienteRepository({ dbPath });
        expect(repo.obtenerVersionEsquema()).toBe(SCHEMA_VERSION);
        expect(repo.runMigrations()).toBe(SCHEMA_VERSION);
        expect(repo.runMigrations()).toBe(SCHEMA_VERSION);
        repo.close();
    });

    test('2. Persistencia e hidratación fiel del agregado ExpedienteSIA preservando versiones VIGENTE/OBSOLETO tras reinicio', async () => {
        const repo1 = new SqliteExpedienteRepository({ dbPath });
        const inv = TipoDocumentalCatalog.crearInventarioBase();
        const exp = new ExpedienteSIA('EXP-TEST-001');
        exp.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);

        const h1 = sha('clausulado-v1');
        const h2 = sha('clausulado-v2');
        exp.integrarDocumento(h1, 'local://doc-v1.pdf', 'CLAUSULADO_CONTRATO', OrigenDocumento.MAQUINA.valor);
        exp.integrarDocumento(h2, 'local://doc-v2.pdf', 'CLAUSULADO_CONTRATO', OrigenDocumento.HUMANO.valor);
        exp.adjuntarEvidencia('local://evidencia-1.png', 'Captura validación');
        exp.registrarAnomalia('ACTA_INICIO', 'Pendiente verificación');

        await repo1.guardar(exp, { solicitudId: 'SOL-10', codigoContrato: '4502-2026', numeroCuenta: 2 });
        repo1.close();

        // Simular reinicio completo de proceso abriendo una nueva instancia SQLite
        const repo2 = new SqliteExpedienteRepository({ dbPath });
        const hydrated = await repo2.buscarPorId('EXP-TEST-001');

        expect(hydrated).toBeInstanceOf(ExpedienteSIA);
        expect(hydrated.id).toBe('EXP-TEST-001');
        expect(hydrated.bloqueado).toBe(true);
        expect(hydrated.inventarioSnapshot.versionId).toBe(inv.versionId);
        expect(hydrated.documentos).toHaveLength(2);
        expect(hydrated.documentos[0].esVigente()).toBe(false); // OBSOLETO preservado
        expect(hydrated.documentos[1].esVigente()).toBe(true);  // VIGENTE preservado
        expect(hydrated.documentos[0].hashFisico.valor).toBe(h1);
        expect(hydrated.documentos[1].hashFisico.valor).toBe(h2);
        expect(hydrated.evidencias).toHaveLength(1);
        expect(hydrated.anomalias).toHaveLength(1);
        expect(hydrated.domainEvents).toEqual([]); // Hidratación nunca emite eventos duplicados

        const storedEvents = repo2.listarEventosDominio('EXP-TEST-001');
        expect(storedEvents.length).toBeGreaterThanOrEqual(4);
        repo2.close();
    });

    test('3. Rollback atómico ante fallo intermedio: cero registros parciales persistidos', async () => {
        const repo = new SqliteExpedienteRepository({ dbPath });
        const inv = TipoDocumentalCatalog.crearInventarioBase();
        const exp = new ExpedienteSIA('EXP-ROLLBACK-001');
        exp.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);
        exp.integrarDocumento(sha('doc-rb'), 'local://rb.pdf', 'CLAUSULADO_CONTRATO', OrigenDocumento.MAQUINA.valor);

        await expect(
            repo.guardar(exp, {
                solicitudId: 'SOL-RB',
                codigoContrato: '4502-2026',
                numeroCuenta: 1,
                _testFailAfterStep: 'AFTER_AGGREGATE_DOCS'
            })
        ).rejects.toThrow('SIMULATED_MID_TRANSACTION_FAILURE');

        const hydrated = await repo.buscarPorId('EXP-ROLLBACK-001');
        expect(hydrated).toBeNull();
        expect(repo.listarEventosDominio('EXP-ROLLBACK-001')).toEqual([]);
        repo.close();
    });

    test('4. Reintento idempotente no genera eventos duplicados ni incrementa innecesariamente la versión', async () => {
        const repo = new SqliteExpedienteRepository({ dbPath });
        const inv = TipoDocumentalCatalog.crearInventarioBase();
        const exp = new ExpedienteSIA('EXP-IDEMP-001');
        exp.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);
        exp.integrarDocumento(sha('doc-idemp'), 'local://idemp.pdf', 'ACTA_INICIO', OrigenDocumento.MAQUINA.valor);

        const r1 = await repo.guardar(exp, { solicitudId: 'SOL-IDEMP', codigoContrato: '4502-2026', numeroCuenta: 1 });
        const eventsCount1 = repo.listarEventosDominio('EXP-IDEMP-001').length;

        const r2 = await repo.guardar(exp, { solicitudId: 'SOL-IDEMP', codigoContrato: '4502-2026', numeroCuenta: 1 });
        const eventsCount2 = repo.listarEventosDominio('EXP-IDEMP-001').length;

        expect(r1.versionConcurrencia).toBe(1);
        expect(r2.idempotentNoOp).toBe(true);
        expect(r2.versionConcurrencia).toBe(1);
        expect(eventsCount2).toBe(eventsCount1);
        repo.close();
    });

    test('5. Control de concurrencia optimista evita actualizaciones perdidas en escrituras concurrentes', async () => {
        const repo = new SqliteExpedienteRepository({ dbPath });
        const inv = TipoDocumentalCatalog.crearInventarioBase();

        const exp = new ExpedienteSIA('EXP-CONC-001');
        exp.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);
        await repo.guardar(exp, { solicitudId: 'SOL-CONC', codigoContrato: '4502-2026', numeroCuenta: 1 });

        // Dos trabajadores hidratan simultáneamente la versión 1
        const workerA = await repo.buscarPorId('EXP-CONC-001');
        const workerB = await repo.buscarPorId('EXP-CONC-001');
        expect(workerA.versionConcurrencia).toBe(1);
        expect(workerB.versionConcurrencia).toBe(1);

        // Worker A guarda primero -> pasa a versión 2
        workerA.integrarDocumento(sha('doc-a'), 'local://a.pdf', 'ACTA_INICIO', OrigenDocumento.MAQUINA.valor);
        const resA = await repo.guardar(workerA, { expectedVersion: 1 });
        expect(resA.versionConcurrencia).toBe(2);

        // Worker B intenta guardar con expectedVersion=1 -> rechazado con OptimisticConcurrencyError
        workerB.integrarDocumento(sha('doc-b'), 'local://b.pdf', 'CLAUSULADO_CONTRATO', OrigenDocumento.MAQUINA.valor);
        await expect(repo.guardar(workerB, { expectedVersion: 1 })).rejects.toThrow(OptimisticConcurrencyError);

        // El estado guardado corresponde íntegramente a Worker A (cero pérdida de datos)
        const reloaded = await repo.buscarPorId('EXP-CONC-001');
        expect(reloaded.documentos).toHaveLength(1);
        expect(reloaded.documentos[0].tipoDocumental.codigo).toBe('ACTA_INICIO');
        repo.close();
    });

    test('6. Aislamiento estricto entre solicitudes y entre cuentas del mismo contrato + contrato de decisión humana', async () => {
        const repo = new SqliteExpedienteRepository({ dbPath });
        const inv = TipoDocumentalCatalog.crearInventarioBase();

        const expC5 = new ExpedienteSIA('EXP:SOL-50:4502-2026:C5');
        expC5.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);
        await repo.guardar(expC5, { solicitudId: 'SOL-50', codigoContrato: '4502-2026', numeroCuenta: 5 });

        const expC6 = new ExpedienteSIA('EXP:SOL-50:4502-2026:C6');
        expC6.inicializar(inv.versionId, inv.obligatorios, inv.opcionales);
        await repo.guardar(expC6, { solicitudId: 'SOL-50', codigoContrato: '4502-2026', numeroCuenta: 6 });

        const loadedC5 = await repo.obtenerAnalisisPorSolicitud('SOL-50', 5);
        const loadedC6 = await repo.obtenerAnalisisPorSolicitud('SOL-50', 6);
        expect(loadedC5.expediente.id).toBe('EXP:SOL-50:4502-2026:C5');
        expect(loadedC6.expediente.id).toBe('EXP:SOL-50:4502-2026:C6');

        // Contrato de decisión humana valida campos obligatorios (no se simula automáticamente)
        expect(() => repo.registrarDecisionHumana({ decisionId: 'DEC-1', expedienteId: expC5.id })).toThrow(/falta campo obligatorio/);

        repo.registrarDecisionHumana({
            decisionId: 'DEC-001',
            expedienteId: expC5.id,
            tipoDecision: 'RESOLVER_CONFLICTO_VERSION',
            responsable: 'supervisor.institucional@demo.gov.co',
            fechaDecision: '2026-12-03T10:00:00Z',
            motivo: 'Verificación manual de firma en variante oficial',
            evidencia: { hashSeleccionado: sha('v1') },
            versionAfectada: 1,
            objetivoSlotOConflicto: 'INFORME_SUPERVISOR::CUENTA_5',
            resolucion: { accion: 'SELECCIONAR_VARIANTE' }
        });

        const decisiones = repo.listarDecisionesHumanas(expC5.id);
        expect(decisiones).toHaveLength(1);
        expect(decisiones[0].responsable).toBe('supervisor.institucional@demo.gov.co');
        expect(repo.listarDecisionesHumanas(expC6.id)).toHaveLength(0);
        repo.close();
    });
});
