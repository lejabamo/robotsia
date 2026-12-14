const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const IExpedienteRepository = require('../../core/expediente/domain/IExpedienteRepository');
const ExpedienteSIA = require('../../core/expediente/domain/ExpedienteSIA');

const SCHEMA_VERSION = 2;
const SCHEMA_MIGRATION_NAME = '001_v2_expediente_document_brain_unified';
const SCHEMA_MIGRATION_V2_NAME = '002_v2_derived_files_and_upload_idempotency';

class OptimisticConcurrencyError extends Error {
    constructor(expedienteId, expectedVersion, actualVersion) {
        super(`CONCURRENT_MODIFICATION_DETECTED: expediente=${expedienteId} expectedVersion=${expectedVersion} actualVersion=${actualVersion}`);
        this.name = 'OptimisticConcurrencyError';
        this.code = 'CONCURRENT_MODIFICATION_DETECTED';
        this.expedienteId = expedienteId;
        this.expectedVersion = expectedVersion;
        this.actualVersion = actualVersion;
    }
}

/**
 * Esquema DDL unificado aditivo y no destructivo (alineado a src/config/database.js).
 * Única fuente de verdad para Core V2 y futuros adaptadores de workers V1.
 */
const DDL_STATEMENTS = `
CREATE TABLE IF NOT EXISTS v2_schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS expedientes_sia (
    expediente_id TEXT PRIMARY KEY,
    solicitud_id TEXT,
    codigo_contrato TEXT,
    numero_cuenta INTEGER,
    inventario_version TEXT NOT NULL,
    inventario_obligatorios_json TEXT NOT NULL,
    inventario_opcionales_json TEXT NOT NULL,
    estado_agregado TEXT NOT NULL CHECK(estado_agregado IN ('INICIALIZADO','EN_ANALISIS','BLOQUEADO','COMPLETO')),
    completo INTEGER NOT NULL DEFAULT 0,
    bloqueado INTEGER NOT NULL DEFAULT 0,
    apto_carga_sia INTEGER NOT NULL DEFAULT 0,
    version_concurrencia INTEGER NOT NULL DEFAULT 1,
    snapshot_hash TEXT,
    resumen_json TEXT,
    completitud_json TEXT,
    analysis_snapshot_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_expedientes_solicitud_cuenta_uniq
    ON expedientes_sia(solicitud_id, numero_cuenta)
    WHERE solicitud_id IS NOT NULL AND numero_cuenta IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_expedientes_contrato_cuenta
    ON expedientes_sia(codigo_contrato, numero_cuenta);

CREATE INDEX IF NOT EXISTS idx_expedientes_estado
    ON expedientes_sia(estado_agregado);

CREATE TABLE IF NOT EXISTS expediente_documentos_agregado (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    hash_fisico TEXT NOT NULL,
    storage_locator TEXT NOT NULL,
    tipo_documental TEXT NOT NULL,
    origen TEXT NOT NULL,
    estado_vigencia TEXT NOT NULL CHECK(estado_vigencia IN ('VIGENTE','OBSOLETO')),
    fecha_integracion TEXT NOT NULL,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, hash_fisico)
);

CREATE INDEX IF NOT EXISTS idx_exp_docs_agregado_tipo
    ON expediente_documentos_agregado(expediente_id, tipo_documental, estado_vigencia);

CREATE TABLE IF NOT EXISTS expediente_evidencias_agregado (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    storage_locator TEXT NOT NULL,
    descripcion TEXT NOT NULL,
    fecha_generacion TEXT NOT NULL,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, storage_locator, descripcion)
);

CREATE TABLE IF NOT EXISTS expediente_archivos_fisicos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    hash_fisico TEXT NOT NULL,
    storage_locator TEXT NOT NULL,
    tamano_bytes INTEGER NOT NULL DEFAULT 0,
    paginas INTEGER NOT NULL DEFAULT 0,
    excede_limite_tamano INTEGER NOT NULL DEFAULT 0,
    processing_type TEXT NOT NULL,
    extraction_status TEXT NOT NULL,
    tipo_primario TEXT NOT NULL,
    es_compuesto INTEGER NOT NULL DEFAULT 0,
    score_heuristico REAL NOT NULL DEFAULT 0,
    es_duplicado_fisico INTEGER NOT NULL DEFAULT 0,
    security_flags_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, hash_fisico, storage_locator)
);

CREATE INDEX IF NOT EXISTS idx_exp_archivos_hash
    ON expediente_archivos_fisicos(expediente_id, hash_fisico);

CREATE TABLE IF NOT EXISTS expediente_segmentos_logicos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    segment_id TEXT NOT NULL,
    hash_fisico TEXT NOT NULL,
    tipo_documental TEXT NOT NULL,
    es_segmento_primario INTEGER NOT NULL DEFAULT 0,
    pagina_inicio INTEGER,
    pagina_fin INTEGER,
    limites_determinados INTEGER NOT NULL DEFAULT 1,
    numero_soporte TEXT,
    identidad_contractual TEXT NOT NULL CHECK(identidad_contractual IN ('VERIFIED','UNVERIFIED','MISMATCH')),
    codigo_contrato_detectado TEXT,
    numero_cuenta_detectada INTEGER,
    origen_pertinencia_cuenta TEXT,
    periodo_desde TEXT,
    periodo_hasta TEXT,
    acreditado_para_requisito INTEGER NOT NULL DEFAULT 0,
    evidencias_json TEXT NOT NULL,
    contradicciones_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, segment_id)
);

CREATE INDEX IF NOT EXISTS idx_exp_segmentos_tipo_identidad
    ON expediente_segmentos_logicos(expediente_id, tipo_documental, identidad_contractual);

CREATE TABLE IF NOT EXISTS expediente_campos_consolidados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    campo TEXT NOT NULL,
    valor_original TEXT,
    valor_normalizado_json TEXT,
    estado_validacion TEXT NOT NULL,
    fuente_primaria_json TEXT,
    fuentes_corroborantes_json TEXT NOT NULL,
    regla_consolidacion TEXT NOT NULL,
    evidencia TEXT,
    discrepancias_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, campo)
);

CREATE TABLE IF NOT EXISTS expediente_anomalias_conflictos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    clave_idempotencia TEXT NOT NULL,
    categoria TEXT NOT NULL,
    tipo_documental TEXT,
    descripcion TEXT NOT NULL,
    bloqueante INTEGER NOT NULL DEFAULT 1,
    estado TEXT NOT NULL DEFAULT 'ABIERTA' CHECK(estado IN ('ABIERTA','RESUELTA','DESCARTADA')),
    metadata_json TEXT,
    fecha_registro TEXT NOT NULL,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, clave_idempotencia)
);

CREATE INDEX IF NOT EXISTS idx_exp_anomalias_estado
    ON expediente_anomalias_conflictos(expediente_id, estado, bloqueante);

CREATE TABLE IF NOT EXISTS expediente_seleccion_activa (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    tipo_documental TEXT NOT NULL,
    cardinalidad TEXT NOT NULL,
    estado_slot TEXT NOT NULL,
    hash_fisico_activo TEXT,
    segment_id_activo TEXT,
    storage_locator_activo TEXT,
    candidatos_json TEXT NOT NULL,
    motivo_bloqueo TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, slot_key)
);

CREATE TABLE IF NOT EXISTS expediente_eventos_dominio (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    event_name TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    occurred_on TEXT NOT NULL,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_exp_eventos_expediente
    ON expediente_eventos_dominio(expediente_id, id);

CREATE TABLE IF NOT EXISTS expediente_decisiones_humanas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    decision_id TEXT NOT NULL UNIQUE,
    tipo_decision TEXT NOT NULL,
    responsable TEXT NOT NULL,
    fecha_decision TEXT NOT NULL,
    motivo TEXT NOT NULL,
    evidencia_json TEXT NOT NULL,
    version_afectada INTEGER NOT NULL,
    objetivo_slot_o_conflicto TEXT NOT NULL,
    resolucion_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exp_decisiones_expediente
    ON expediente_decisiones_humanas(expediente_id, fecha_decision);

CREATE TABLE IF NOT EXISTS expediente_archivos_derivados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    hash_original TEXT NOT NULL,
    ruta_original TEXT NOT NULL,
    hash_derivado TEXT NOT NULL,
    ruta_derivado TEXT NOT NULL,
    metodo_transformacion TEXT NOT NULL,
    tamano_original_bytes INTEGER NOT NULL DEFAULT 0,
    tamano_derivado_bytes INTEGER NOT NULL DEFAULT 0,
    integridad_ok INTEGER NOT NULL DEFAULT 1,
    cumple_limite_tamano INTEGER NOT NULL DEFAULT 1,
    paginas_original INTEGER,
    paginas_derivado INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, hash_original)
);

CREATE INDEX IF NOT EXISTS idx_exp_derivados_hash
    ON expediente_archivos_derivados(expediente_id, hash_original, hash_derivado);

CREATE TABLE IF NOT EXISTS expediente_operaciones_carga (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expediente_id TEXT NOT NULL,
    version_concurrencia INTEGER NOT NULL,
    clave_idempotencia TEXT NOT NULL,
    estado_operacion TEXT NOT NULL CHECK(estado_operacion IN ('EN_CURSO','COMPLETADA','BLOQUEADA','ERROR','AMBIGUA_REQUIERE_VERIFICACION','DRY_RUN_SOLO_LECTURA')),
    resultado_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
    UNIQUE(expediente_id, version_concurrencia, clave_idempotencia)
);
`;

function computeStableHash(obj) {
    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function serializeDomainEvent(ev) {
    const eventName = ev?.constructor?.name || ev?.eventName || 'DomainEvent';
    const occurredOn = ev?.occurredOn instanceof Date
        ? ev.occurredOn.toISOString()
        : (typeof ev?.occurredOn === 'string' ? ev.occurredOn : new Date().toISOString());

    // Construir payload semántico estable (sin incluir timestamps volátiles en event_key)
    const semanticPayload = {};
    for (const [k, v] of Object.entries(ev || {})) {
        if (k === 'occurredOn') continue;
        if (v && typeof v === 'object' && v.hashFisico && v.tipoDocumental) {
            semanticPayload[k] = {
                hashFisico: v.hashFisico.valor || v.hashFisico,
                tipoDocumental: v.tipoDocumental.codigo || v.tipoDocumental,
                storageLocator: v.storageLocator?.uri || v.storageLocator?.valor || v.storageLocator
            };
        } else if (v && typeof v === 'object' && v.descripcion !== undefined) {
            semanticPayload[k] = {
                tipoDocumentalAfectado: v.tipoDocumentalAfectado?.codigo || v.tipoDocumentalAfectado || null,
                descripcion: v.descripcion
            };
        } else {
            semanticPayload[k] = v;
        }
    }

    const eventKey = computeStableHash({ eventName, semanticPayload });
    return {
        eventKey,
        eventName,
        payloadJson: JSON.stringify(semanticPayload),
        occurredOn
    };
}

function determineAggregateState(expediente, analysisResult = null) {
    if (analysisResult?.evaluacionEstado?.completitudFinal) {
        const cf = analysisResult.evaluacionEstado.completitudFinal;
        if (cf.bloqueado) return 'BLOQUEADO';
        if (cf.completo) return 'COMPLETO';
        return 'EN_ANALISIS';
    }
    if (expediente.bloqueado) return 'BLOQUEADO';
    if (expediente.esCompleto()) return 'COMPLETO';
    if (expediente.inventarioSnapshot) return 'INICIALIZADO';
    return 'INICIALIZADO';
}

class SqliteExpedienteRepository extends IExpedienteRepository {
    constructor({ db = null, dbPath = null } = {}) {
        super();
        if (db) {
            this.db = db;
            this._ownsConnection = false;
        } else {
            const targetPath = dbPath || ':memory:';
            if (targetPath !== ':memory:') {
                fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            }
            this.db = new Database(targetPath);
            this._ownsConnection = true;
        }

        this.db.pragma('journal_mode = WAL');
        this.db.pragma('foreign_keys = ON');
        this.db.pragma('busy_timeout = 5000');

        this.runMigrations();
    }

    /**
     * Ejecuta migraciones aditivas idempotentes. Seguro para múltiples ejecuciones repetidas.
     */
    runMigrations() {
        const tx = this.db.transaction(() => {
            this.db.exec(DDL_STATEMENTS);
            this.db.prepare(`
                INSERT OR IGNORE INTO v2_schema_migrations (version, name)
                VALUES (?, ?)
            `).run(1, SCHEMA_MIGRATION_NAME);
            this.db.prepare(`
                INSERT OR IGNORE INTO v2_schema_migrations (version, name)
                VALUES (?, ?)
            `).run(SCHEMA_VERSION, SCHEMA_MIGRATION_V2_NAME);

            // Migración no destructiva de CHECK constraint en expediente_operaciones_carga (bases existentes)
            const opTbl = this.db.prepare(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='expediente_operaciones_carga'"
            ).get();
            if (opTbl && opTbl.sql && !opTbl.sql.includes('AMBIGUA_REQUIERE_VERIFICACION')) {
                this.db.exec(`
                    CREATE TABLE expediente_operaciones_carga_rc3 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        expediente_id TEXT NOT NULL,
                        version_concurrencia INTEGER NOT NULL,
                        clave_idempotencia TEXT NOT NULL,
                        estado_operacion TEXT NOT NULL CHECK(estado_operacion IN ('EN_CURSO','COMPLETADA','BLOQUEADA','ERROR','AMBIGUA_REQUIERE_VERIFICACION','DRY_RUN_SOLO_LECTURA')),
                        resultado_json TEXT,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY (expediente_id) REFERENCES expedientes_sia(expediente_id) ON DELETE CASCADE,
                        UNIQUE(expediente_id, version_concurrencia, clave_idempotencia)
                    );
                    INSERT INTO expediente_operaciones_carga_rc3 (id, expediente_id, version_concurrencia, clave_idempotencia, estado_operacion, resultado_json, created_at)
                    SELECT id, expediente_id, version_concurrencia, clave_idempotencia, estado_operacion, resultado_json, created_at
                    FROM expediente_operaciones_carga;
                    DROP TABLE expediente_operaciones_carga;
                    ALTER TABLE expediente_operaciones_carga_rc3 RENAME TO expediente_operaciones_carga;
                `);
            }
        });
        tx();
        return this.obtenerVersionEsquema();
    }

    obtenerVersionEsquema() {
        const row = this.db.prepare('SELECT MAX(version) as version FROM v2_schema_migrations').get();
        return row?.version || 0;
    }

    obtenerVersionConcurrencia(expedienteId) {
        const row = this.db.prepare('SELECT version_concurrencia FROM expedientes_sia WHERE expediente_id = ?').get(expedienteId);
        return row ? row.version_concurrencia : 0;
    }

    /**
     * Implementación del puerto IExpedienteRepository.guardar(expediente).
     * Persiste el agregado de forma atómica preservando versiones VIGENTE/OBSOLETO y eventos.
     */
    async guardar(expediente, options = {}) {
        return this.guardarAnalisisAtomico({
            expediente,
            analysisResult: options.analysisResult || null,
            solicitudId: options.solicitudId ?? null,
            codigoContrato: options.codigoContrato ?? null,
            numeroCuenta: options.numeroCuenta ?? null,
            expectedVersion: options.expectedVersion ?? null,
            _testFailAfterStep: options._testFailAfterStep || null
        });
    }

    /**
     * Persiste atómicamente el agregado ExpedienteSIA y el resultado completo del análisis
     * (archivos físicos, segmentos lógicos, campos consolidados, anomalías/conflictos,
     * selección activa y eventos de dominio deduplicados).
     */
    guardarAnalisisAtomico({
        expediente,
        analysisResult = null,
        solicitudId = null,
        codigoContrato = null,
        numeroCuenta = null,
        expectedVersion = null,
        _testFailAfterStep = null
    }) {
        if (!expediente || !expediente.id) {
            throw new Error('guardarAnalisisAtomico requiere una instancia válida de ExpedienteSIA');
        }

        const expedienteId = expediente.id;
        const effectiveSolicitudId = solicitudId !== null && solicitudId !== undefined
            ? String(solicitudId)
            : (analysisResult?.solicitudId !== undefined && analysisResult?.solicitudId !== null
                ? String(analysisResult.solicitudId)
                : null);
        const effectiveContrato = codigoContrato || analysisResult?.codigoContrato || null;
        const effectiveCuenta = typeof numeroCuenta === 'number'
            ? numeroCuenta
            : (typeof analysisResult?.numeroCuentaSolicitada === 'number' ? analysisResult.numeroCuentaSolicitada : null);

        const inv = expediente.inventarioSnapshot;
        const invVersion = inv ? inv.versionId : (analysisResult?.inventarioVersion || 'UNINITIALIZED');
        const invObl = inv ? inv.obligatorios : [];
        const invOpc = inv ? inv.opcionales : [];

        const estadoAgregado = determineAggregateState(expediente, analysisResult);
        const completoInt = analysisResult?.evaluacionEstado?.completitudFinal
            ? (analysisResult.evaluacionEstado.completitudFinal.completo ? 1 : 0)
            : (expediente.esCompleto() ? 1 : 0);
        const bloqueadoInt = analysisResult?.evaluacionEstado?.completitudFinal
            ? (analysisResult.evaluacionEstado.completitudFinal.bloqueado ? 1 : 0)
            : (expediente.bloqueado ? 1 : 0);
        const aptoSiaInt = analysisResult?.evaluacionEstado?.aptitudCargaSia?.aptoTecnicoParaCarga ? 1 : 0;

        // Snapshot hash determinista (sin timestamps) para detectar reintentos 100% idempotentes
        const snapshotPayloadForHash = {
            expedienteId,
            solicitudId: effectiveSolicitudId,
            codigoContrato: effectiveContrato,
            numeroCuenta: effectiveCuenta,
            invVersion,
            invObl,
            invOpc,
            estadoAgregado,
            completoInt,
            bloqueadoInt,
            aptoSiaInt,
            documentosAgregado: expediente.documentos.map(d => ({
                hash: d.hashFisico.valor,
                tipo: d.tipoDocumental.codigo,
                vigencia: d.estadoVigencia?.valor || String(d.estadoVigencia)
            })),
            anomaliasAgregado: expediente.anomalias.map(a => ({
                tipo: a.tipoDocumentalAfectado?.codigo || null,
                desc: a.descripcion
            })),
            analysisSummary: analysisResult ? {
                resumen: analysisResult.resumen,
                evaluacionEstado: analysisResult.evaluacionEstado,
                seleccionActivaPorSlot: analysisResult.seleccionActivaPorSlot,
                datosContratoConsolidados: analysisResult.datosContratoConsolidados
            } : null
        };
        const snapshotHash = computeStableHash(snapshotPayloadForHash);

        const tx = this.db.transaction(() => {
            const existing = this.db.prepare(`
                SELECT version_concurrencia, snapshot_hash
                FROM expedientes_sia
                WHERE expediente_id = ?
            `).get(expedienteId);

            if (expectedVersion !== null && expectedVersion !== undefined) {
                const actualVersion = existing ? existing.version_concurrencia : 0;
                if (actualVersion !== expectedVersion) {
                    throw new OptimisticConcurrencyError(expedienteId, expectedVersion, actualVersion);
                }
            }

            // Reintento 100% idempotente si el snapshot no cambió y no hay nuevos eventos sin persistir
            const isExactIdempotentRepeat = Boolean(existing && existing.snapshot_hash === snapshotHash);
            const nextVersion = existing
                ? (isExactIdempotentRepeat ? existing.version_concurrencia : existing.version_concurrencia + 1)
                : 1;

            const resumenJson = analysisResult ? JSON.stringify(analysisResult.resumen || {}) : null;
            const completitudJson = analysisResult ? JSON.stringify(analysisResult.evaluacionEstado || {}) : null;
            const analysisSnapshotJson = analysisResult ? JSON.stringify(analysisResult) : null;

            if (!existing) {
                this.db.prepare(`
                    INSERT INTO expedientes_sia (
                        expediente_id, solicitud_id, codigo_contrato, numero_cuenta,
                        inventario_version, inventario_obligatorios_json, inventario_opcionales_json,
                        estado_agregado, completo, bloqueado, apto_carga_sia,
                        version_concurrencia, snapshot_hash, resumen_json, completitud_json, analysis_snapshot_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    expedienteId, effectiveSolicitudId, effectiveContrato, effectiveCuenta,
                    invVersion, JSON.stringify(invObl), JSON.stringify(invOpc),
                    estadoAgregado, completoInt, bloqueadoInt, aptoSiaInt,
                    nextVersion, snapshotHash, resumenJson, completitudJson, analysisSnapshotJson
                );
            } else if (!isExactIdempotentRepeat) {
                const updateRes = this.db.prepare(`
                    UPDATE expedientes_sia
                    SET solicitud_id = COALESCE(?, solicitud_id),
                        codigo_contrato = COALESCE(?, codigo_contrato),
                        numero_cuenta = COALESCE(?, numero_cuenta),
                        inventario_version = ?,
                        inventario_obligatorios_json = ?,
                        inventario_opcionales_json = ?,
                        estado_agregado = ?,
                        completo = ?,
                        bloqueado = ?,
                        apto_carga_sia = ?,
                        version_concurrencia = ?,
                        snapshot_hash = ?,
                        resumen_json = ?,
                        completitud_json = ?,
                        analysis_snapshot_json = ?,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE expediente_id = ? AND version_concurrencia = ?
                `).run(
                    effectiveSolicitudId, effectiveContrato, effectiveCuenta,
                    invVersion, JSON.stringify(invObl), JSON.stringify(invOpc),
                    estadoAgregado, completoInt, bloqueadoInt, aptoSiaInt,
                    nextVersion, snapshotHash, resumenJson, completitudJson, analysisSnapshotJson,
                    expedienteId, existing.version_concurrencia
                );

                if (updateRes.changes !== 1) {
                    throw new OptimisticConcurrencyError(expedienteId, existing.version_concurrencia, -1);
                }
            }

            // 1. Documentos del agregado (preserva historial VIGENTE y OBSOLETO sin borrado destructivo)
            const upsertDocAgg = this.db.prepare(`
                INSERT INTO expediente_documentos_agregado (
                    expediente_id, hash_fisico, storage_locator, tipo_documental, origen, estado_vigencia, fecha_integracion
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(expediente_id, hash_fisico) DO UPDATE SET
                    estado_vigencia = excluded.estado_vigencia
            `);
            for (const doc of expediente.documentos) {
                const fechaIso = doc.fechaIntegracion instanceof Date
                    ? doc.fechaIntegracion.toISOString()
                    : String(doc.fechaIntegracion);
                const estadoVigenciaStr = doc.estadoVigencia?.valor || String(doc.estadoVigencia);
                const storageUri = doc.storageLocator?.uri || doc.storageLocator?.valor || String(doc.storageLocator);
                upsertDocAgg.run(
                    expedienteId,
                    doc.hashFisico.valor,
                    storageUri,
                    doc.tipoDocumental.codigo,
                    doc.origen.valor,
                    estadoVigenciaStr,
                    fechaIso
                );
            }

            // 2. Evidencias del agregado
            const insertEvAgg = this.db.prepare(`
                INSERT OR IGNORE INTO expediente_evidencias_agregado (
                    expediente_id, storage_locator, descripcion, fecha_generacion
                ) VALUES (?, ?, ?, ?)
            `);
            for (const ev of expediente.evidencias) {
                const fechaIso = ev.fechaGeneracion instanceof Date
                    ? ev.fechaGeneracion.toISOString()
                    : String(ev.fechaGeneracion);
                const evUri = ev.storageLocator?.uri || ev.storageLocator?.valor || String(ev.storageLocator);
                insertEvAgg.run(expedienteId, evUri, ev.descripcion, fechaIso);
            }

            if (_testFailAfterStep === 'AFTER_AGGREGATE_DOCS') {
                throw new Error('SIMULATED_MID_TRANSACTION_FAILURE');
            }

            // 3. Anomalías del agregado (si no vienen ya incluidas en analysisResult)
            const insertAnomalia = this.db.prepare(`
                INSERT OR IGNORE INTO expediente_anomalias_conflictos (
                    expediente_id, clave_idempotencia, categoria, tipo_documental, descripcion, bloqueante, estado, metadata_json, fecha_registro
                ) VALUES (?, ?, ?, ?, ?, ?, 'ABIERTA', ?, ?)
            `);
            for (const an of expediente.anomalias) {
                const tipoCod = an.tipoDocumentalAfectado ? an.tipoDocumentalAfectado.codigo : null;
                const clave = computeStableHash({ cat: 'ANOMALIA_DOMINIO', tipoCod, desc: an.descripcion });
                const fechaIso = an.fechaRegistro instanceof Date
                    ? an.fechaRegistro.toISOString()
                    : String(an.fechaRegistro);
                insertAnomalia.run(expedienteId, clave, 'ANOMALIA_DOMINIO', tipoCod, an.descripcion, 1, null, fechaIso);
            }

            // 4. Proyecciones estructuradas del análisis (si se proporcionó analysisResult)
            if (analysisResult) {
                // 4a. Inventario físico (aditivo / idempotente)
                const upsertArchivo = this.db.prepare(`
                    INSERT INTO expediente_archivos_fisicos (
                        expediente_id, hash_fisico, storage_locator, tamano_bytes, paginas,
                        excede_limite_tamano, processing_type, extraction_status, tipo_primario,
                        es_compuesto, score_heuristico, es_duplicado_fisico, security_flags_json, warnings_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(expediente_id, hash_fisico, storage_locator) DO UPDATE SET
                        processing_type = excluded.processing_type,
                        extraction_status = excluded.extraction_status,
                        tipo_primario = excluded.tipo_primario,
                        es_compuesto = excluded.es_compuesto,
                        score_heuristico = excluded.score_heuristico,
                        es_duplicado_fisico = excluded.es_duplicado_fisico,
                        security_flags_json = excluded.security_flags_json,
                        warnings_json = excluded.warnings_json
                `);
                for (const arch of (analysisResult.archivosFisicos || [])) {
                    upsertArchivo.run(
                        expedienteId,
                        arch.hashFisico,
                        arch.storageLocator,
                        arch.tamanoBytes || 0,
                        arch.paginas || 0,
                        arch.excedeLimiteTamano ? 1 : 0,
                        arch.processingType || 'NONE',
                        arch.extractionStatus || 'PARTIAL',
                        arch.tipoPrimario || 'DESCONOCIDO',
                        arch.esDocumentoCompuesto ? 1 : 0,
                        arch.scoreHeuristico || 0,
                        arch.esDuplicadoFisico ? 1 : 0,
                        JSON.stringify(arch.securityFlags || []),
                        JSON.stringify(arch.warnings || [])
                    );
                }

                // 4b. Segmentos lógicos
                const upsertSegmento = this.db.prepare(`
                    INSERT INTO expediente_segmentos_logicos (
                        expediente_id, segment_id, hash_fisico, tipo_documental, es_segmento_primario,
                        pagina_inicio, pagina_fin, limites_determinados, numero_soporte,
                        identidad_contractual, codigo_contrato_detectado, numero_cuenta_detectada,
                        origen_pertinencia_cuenta, periodo_desde, periodo_hasta,
                        acreditado_para_requisito, evidencias_json, contradicciones_json, warnings_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(expediente_id, segment_id) DO UPDATE SET
                        identidad_contractual = excluded.identidad_contractual,
                        codigo_contrato_detectado = excluded.codigo_contrato_detectado,
                        numero_cuenta_detectada = excluded.numero_cuenta_detectada,
                        origen_pertinencia_cuenta = excluded.origen_pertinencia_cuenta,
                        acreditado_para_requisito = excluded.acreditado_para_requisito,
                        evidencias_json = excluded.evidencias_json,
                        contradicciones_json = excluded.contradicciones_json,
                        warnings_json = excluded.warnings_json
                `);
                for (const seg of (analysisResult.segmentosLogicos || [])) {
                    upsertSegmento.run(
                        expedienteId,
                        seg.segmentId,
                        seg.hashFisico,
                        seg.tipoDocumental,
                        seg.esSegmentoPrimario ? 1 : 0,
                        seg.paginaInicio ?? null,
                        seg.paginaFin ?? null,
                        seg.limitesDeterminados ? 1 : 0,
                        seg.numeroSoporte ?? null,
                        seg.identidadContractual || 'UNVERIFIED',
                        seg.codigoContratoDetectado ?? null,
                        seg.numeroCuentaDetectada ?? null,
                        seg.origenPertinenciaCuenta ?? null,
                        seg.periodoDesde ?? null,
                        seg.periodoHasta ?? null,
                        seg.acreditadoParaRequisito ? 1 : 0,
                        JSON.stringify(seg.evidencias || []),
                        JSON.stringify(seg.contradicciones || []),
                        JSON.stringify(seg.warnings || [])
                    );
                }

                // 4c. Campos consolidados
                const upsertCampo = this.db.prepare(`
                    INSERT INTO expediente_campos_consolidados (
                        expediente_id, campo, valor_original, valor_normalizado_json, estado_validacion,
                        fuente_primaria_json, fuentes_corroborantes_json, regla_consolidacion, evidencia, discrepancias_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(expediente_id, campo) DO UPDATE SET
                        valor_original = excluded.valor_original,
                        valor_normalizado_json = excluded.valor_normalizado_json,
                        estado_validacion = excluded.estado_validacion,
                        fuente_primaria_json = excluded.fuente_primaria_json,
                        fuentes_corroborantes_json = excluded.fuentes_corroborantes_json,
                        regla_consolidacion = excluded.regla_consolidacion,
                        evidencia = excluded.evidencia,
                        discrepancias_json = excluded.discrepancias_json,
                        updated_at = CURRENT_TIMESTAMP
                `);
                const camposConsolidados = analysisResult.datosContratoConsolidados?.campos || {};
                for (const [campo, info] of Object.entries(camposConsolidados)) {
                    upsertCampo.run(
                        expedienteId,
                        campo,
                        info.valorOriginal !== undefined && info.valorOriginal !== null ? String(info.valorOriginal) : null,
                        JSON.stringify(info.valorNormalizado ?? null),
                        info.estadoValidacion || 'MISSING',
                        JSON.stringify(info.fuentePrimaria ?? null),
                        JSON.stringify(info.fuentesCorroborantes || []),
                        info.reglaConsolidacion || 'NONE',
                        info.evidencia ?? null,
                        JSON.stringify(info.discrepancias || [])
                    );
                }

                // 4d. Anomalías y conflictos estructurados del análisis (marcar resueltas las que desaparecen sin borrar historial)
                const activeAnomaliaKeys = new Set();
                for (const an of expediente.anomalias) {
                    const tipoCod = an.tipoDocumentalAfectado ? an.tipoDocumentalAfectado.codigo : null;
                    activeAnomaliaKeys.add(computeStableHash({ cat: 'ANOMALIA_DOMINIO', tipoCod, desc: an.descripcion }));
                }
                const upsertAnomaliaAnalisis = this.db.prepare(`
                    INSERT INTO expediente_anomalias_conflictos (
                        expediente_id, clave_idempotencia, categoria, tipo_documental, descripcion, bloqueante, estado, metadata_json, fecha_registro
                    ) VALUES (?, ?, ?, ?, ?, ?, 'ABIERTA', ?, ?)
                    ON CONFLICT(expediente_id, clave_idempotencia) DO UPDATE SET
                        estado = 'ABIERTA',
                        bloqueante = excluded.bloqueante,
                        metadata_json = excluded.metadata_json
                `);
                for (const item of (analysisResult.anomaliasYConflictos || [])) {
                    const clave = item.claveIdempotencia || computeStableHash({
                        cat: item.categoria,
                        tipo: item.tipoDocumental || null,
                        desc: item.descripcion
                    });
                    activeAnomaliaKeys.add(clave);
                    upsertAnomaliaAnalisis.run(
                        expedienteId,
                        clave,
                        item.categoria || 'ANOMALIA_DOMINIO',
                        item.tipoDocumental || null,
                        item.descripcion,
                        item.bloqueante ? 1 : 0,
                        JSON.stringify(item.metadata || null),
                        item.fechaRegistro || new Date().toISOString()
                    );
                }
                const existingOpenAnomalias = this.db.prepare(`
                    SELECT id, clave_idempotencia FROM expediente_anomalias_conflictos
                    WHERE expediente_id = ? AND estado = 'ABIERTA'
                `).all(expedienteId);
                const markResolvedStmt = this.db.prepare(`
                    UPDATE expediente_anomalias_conflictos SET estado = 'RESUELTA' WHERE id = ?
                `);
                for (const openRow of existingOpenAnomalias) {
                    if (!activeAnomaliaKeys.has(openRow.clave_idempotencia)) {
                        markResolvedStmt.run(openRow.id);
                    }
                }

                // 4e. Selección activa por slot (única fuente de verdad para futuros workers)
                const upsertSlot = this.db.prepare(`
                    INSERT INTO expediente_seleccion_activa (
                        expediente_id, slot_key, tipo_documental, cardinalidad, estado_slot,
                        hash_fisico_activo, segment_id_activo, storage_locator_activo, candidatos_json, motivo_bloqueo
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(expediente_id, slot_key) DO UPDATE SET
                        estado_slot = excluded.estado_slot,
                        hash_fisico_activo = excluded.hash_fisico_activo,
                        segment_id_activo = excluded.segment_id_activo,
                        storage_locator_activo = excluded.storage_locator_activo,
                        candidatos_json = excluded.candidatos_json,
                        motivo_bloqueo = excluded.motivo_bloqueo,
                        updated_at = CURRENT_TIMESTAMP
                `);
                for (const [slotKey, slotInfo] of Object.entries(analysisResult.seleccionActivaPorSlot || {})) {
                    upsertSlot.run(
                        expedienteId,
                        slotKey,
                        slotInfo.tipoDocumental,
                        slotInfo.cardinalidad,
                        slotInfo.estadoSlot,
                        slotInfo.activo?.hashFisico || null,
                        slotInfo.activo?.segmentId || null,
                        slotInfo.activo?.storageLocator || null,
                        JSON.stringify(slotInfo.candidatos || []),
                        slotInfo.motivoBloqueo || null
                    );
                }
            }

            if (_testFailAfterStep === 'AFTER_ANALYSIS_TABLES') {
                throw new Error('SIMULATED_LATE_TRANSACTION_FAILURE');
            }

            // 5. Eventos de dominio append-only deduplicados (0 duplicados en reintentos)
            const insertEvent = this.db.prepare(`
                INSERT OR IGNORE INTO expediente_eventos_dominio (
                    expediente_id, event_key, event_name, payload_json, occurred_on
                ) VALUES (?, ?, ?, ?, ?)
            `);
            let insertedEventsCount = 0;
            for (const ev of (expediente.domainEvents || [])) {
                const ser = serializeDomainEvent(ev);
                const r = insertEvent.run(expedienteId, ser.eventKey, ser.eventName, ser.payloadJson, ser.occurredOn);
                insertedEventsCount += r.changes;
            }

            return {
                expedienteId,
                versionConcurrencia: nextVersion,
                snapshotHash,
                idempotentNoOp: isExactIdempotentRepeat,
                insertedEventsCount
            };
        });

        return tx();
    }

    /**
     * Implementación de IExpedienteRepository.buscarPorId(id).
     * Hidrata fielmente el Aggregate ExpedienteSIA (Data Mapper / ADR-03).
     */
    async buscarPorId(expedienteId) {
        const header = this.db.prepare('SELECT * FROM expedientes_sia WHERE expediente_id = ?').get(expedienteId);
        if (!header) return null;

        const docs = this.db.prepare(`
            SELECT hash_fisico, storage_locator, tipo_documental, origen, estado_vigencia, fecha_integracion
            FROM expediente_documentos_agregado
            WHERE expediente_id = ?
            ORDER BY id ASC
        `).all(expedienteId);

        const evidencias = this.db.prepare(`
            SELECT storage_locator, descripcion, fecha_generacion
            FROM expediente_evidencias_agregado
            WHERE expediente_id = ?
            ORDER BY id ASC
        `).all(expedienteId);

        const anomalias = this.db.prepare(`
            SELECT tipo_documental, descripcion, fecha_registro
            FROM expediente_anomalias_conflictos
            WHERE expediente_id = ? AND categoria = 'ANOMALIA_DOMINIO'
            ORDER BY id ASC
        `).all(expedienteId);

        const hasInventario = header.inventario_version && header.inventario_version !== 'UNINITIALIZED';
        const inventarioSnapshot = hasInventario
            ? {
                versionId: header.inventario_version,
                obligatorios: JSON.parse(header.inventario_obligatorios_json),
                opcionales: JSON.parse(header.inventario_opcionales_json)
            }
            : null;

        const expediente = ExpedienteSIA.rehidratar({
            id: header.expediente_id,
            inventarioSnapshot,
            documentos: docs.map(d => ({
                hashFisico: d.hash_fisico,
                storageLocator: d.storage_locator,
                tipoDocumental: d.tipo_documental,
                origen: d.origen,
                estadoVigencia: d.estado_vigencia,
                fechaIntegracion: d.fecha_integracion
            })),
            evidencias: evidencias.map(e => ({
                storageLocator: e.storage_locator,
                descripcion: e.descripcion,
                fechaGeneracion: e.fecha_generacion
            })),
            anomalias: anomalias.map(a => ({
                tipoDocumentalAfectado: a.tipo_documental,
                descripcion: a.descripcion,
                fechaRegistro: a.fecha_registro
            })),
            bloqueado: Boolean(header.bloqueado)
        });

        expediente.versionConcurrencia = header.version_concurrencia;
        return expediente;
    }

    async obtenerAnalisisPorExpedienteId(expedienteId) {
        const header = this.db.prepare('SELECT * FROM expedientes_sia WHERE expediente_id = ?').get(expedienteId);
        if (!header) return null;

        const expediente = await this.buscarPorId(expedienteId);
        const archivosFisicos = this.db.prepare('SELECT * FROM expediente_archivos_fisicos WHERE expediente_id = ? ORDER BY id ASC').all(expedienteId);
        const segmentosLogicos = this.db.prepare('SELECT * FROM expediente_segmentos_logicos WHERE expediente_id = ? ORDER BY id ASC').all(expedienteId);
        const camposConsolidados = this.db.prepare('SELECT * FROM expediente_campos_consolidados WHERE expediente_id = ? ORDER BY campo ASC').all(expedienteId);
        const anomaliasYConflictos = this.db.prepare('SELECT * FROM expediente_anomalias_conflictos WHERE expediente_id = ? ORDER BY id ASC').all(expedienteId);
        const seleccionActiva = this.db.prepare('SELECT * FROM expediente_seleccion_activa WHERE expediente_id = ? ORDER BY slot_key ASC').all(expedienteId);
        const eventosDominio = this.listarEventosDominio(expedienteId);
        const decisionesHumanas = this.listarDecisionesHumanas(expedienteId);

        return {
            expediente,
            versionConcurrencia: header.version_concurrencia,
            snapshotHash: header.snapshot_hash,
            estadoAgregado: header.estado_agregado,
            solicitudId: header.solicitud_id,
            codigoContrato: header.codigo_contrato,
            numeroCuenta: header.numero_cuenta,
            completo: Boolean(header.completo),
            bloqueado: Boolean(header.bloqueado),
            aptoCargaSia: Boolean(header.apto_carga_sia),
            analysisSnapshot: header.analysis_snapshot_json ? JSON.parse(header.analysis_snapshot_json) : null,
            archivosFisicos,
            segmentosLogicos,
            camposConsolidados,
            anomaliasYConflictos,
            seleccionActiva,
            eventosDominio,
            decisionesHumanas,
            archivosDerivados: this.listarArchivosDerivados(expedienteId)
        };
    }

    registrarArchivosDerivados(expedienteId, derivados = []) {
        if (!Array.isArray(derivados) || derivados.length === 0) return 0;
        const tx = this.db.transaction(() => {
            const upsert = this.db.prepare(`
                INSERT INTO expediente_archivos_derivados (
                    expediente_id, hash_original, ruta_original, hash_derivado, ruta_derivado,
                    metodo_transformacion, tamano_original_bytes, tamano_derivado_bytes,
                    integridad_ok, cumple_limite_tamano, paginas_original, paginas_derivado
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(expediente_id, hash_original) DO UPDATE SET
                    hash_derivado = excluded.hash_derivado,
                    ruta_derivado = excluded.ruta_derivado,
                    metodo_transformacion = excluded.metodo_transformacion,
                    tamano_derivado_bytes = excluded.tamano_derivado_bytes,
                    integridad_ok = excluded.integridad_ok,
                    cumple_limite_tamano = excluded.cumple_limite_tamano,
                    paginas_original = excluded.paginas_original,
                    paginas_derivado = excluded.paginas_derivado
            `);
            let count = 0;
            for (const d of derivados) {
                if (!d.hashOriginal || !d.hashDerivado) continue;
                upsert.run(
                    expedienteId,
                    d.hashOriginal,
                    d.rutaOriginal || '',
                    d.hashDerivado,
                    d.rutaDerivado || d.rutaOriginal || '',
                    d.metodoTransformacion || 'NONE',
                    d.tamanoOriginalBytes || 0,
                    d.tamanoDerivadoBytes || d.tamanoOriginalBytes || 0,
                    d.integridadDerivadoOk === false ? 0 : 1,
                    d.cumpleLimiteTamano === false ? 0 : 1,
                    d.paginasOriginal ?? null,
                    d.paginasDerivado ?? null
                );
                count++;
            }
            return count;
        });
        return tx();
    }

    listarArchivosDerivados(expedienteId) {
        return this.db.prepare(`
            SELECT * FROM expediente_archivos_derivados
            WHERE expediente_id = ?
            ORDER BY id ASC
        `).all(expedienteId).map(r => ({
            hashOriginal: r.hash_original,
            rutaOriginal: r.ruta_original,
            hashDerivado: r.hash_derivado,
            rutaDerivado: r.ruta_derivado,
            metodoTransformacion: r.metodo_transformacion,
            tamanoOriginalBytes: r.tamano_original_bytes,
            tamanoDerivadoBytes: r.tamano_derivado_bytes,
            integridadDerivadoOk: Boolean(r.integridad_ok),
            cumpleLimiteTamano: Boolean(r.cumple_limite_tamano),
            paginasOriginal: r.paginas_original,
            paginasDerivado: r.paginas_derivado
        }));
    }

    obtenerOperacionCarga(expedienteId, versionConcurrencia, claveIdempotencia) {
        const row = this.db.prepare(`
            SELECT * FROM expediente_operaciones_carga
            WHERE expediente_id = ? AND version_concurrencia = ? AND clave_idempotencia = ?
        `).get(expedienteId, versionConcurrencia, claveIdempotencia);
        if (!row) return null;
        return {
            expedienteId: row.expediente_id,
            versionConcurrencia: row.version_concurrencia,
            claveIdempotencia: row.clave_idempotencia,
            estadoOperacion: row.estado_operacion,
            resultado: row.resultado_json ? JSON.parse(row.resultado_json) : null,
            createdAt: row.created_at
        };
    }

    registrarOperacionCarga({ expedienteId, versionConcurrencia, claveIdempotencia, estadoOperacion, resultado = null }) {
        const res = this.db.prepare(`
            INSERT INTO expediente_operaciones_carga (
                expediente_id, version_concurrencia, clave_idempotencia, estado_operacion, resultado_json
            ) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(expediente_id, version_concurrencia, clave_idempotencia) DO UPDATE SET
                estado_operacion = CASE
                    WHEN expediente_operaciones_carga.estado_operacion = 'COMPLETADA' THEN 'COMPLETADA'
                    ELSE excluded.estado_operacion
                END,
                resultado_json = CASE
                    WHEN expediente_operaciones_carga.estado_operacion = 'COMPLETADA' THEN expediente_operaciones_carga.resultado_json
                    ELSE excluded.resultado_json
                END
        `).run(
            expedienteId,
            versionConcurrencia,
            claveIdempotencia,
            estadoOperacion,
            resultado ? JSON.stringify(resultado) : null
        );
        return res.changes > 0;
    }

    async obtenerAnalisisPorSolicitud(solicitudId, numeroCuenta = null) {
        const row = numeroCuenta !== null && numeroCuenta !== undefined
            ? this.db.prepare('SELECT expediente_id FROM expedientes_sia WHERE solicitud_id = ? AND numero_cuenta = ?').get(String(solicitudId), numeroCuenta)
            : this.db.prepare('SELECT expediente_id FROM expedientes_sia WHERE solicitud_id = ? ORDER BY updated_at DESC LIMIT 1').get(String(solicitudId));
        if (!row) return null;
        return this.obtenerAnalisisPorExpedienteId(row.expediente_id);
    }

    /**
     * Contrato formal de registro de decisión de supervisión humana.
     * Valida obligatoriamente: responsable, fecha, motivo, evidencia y versión afectada.
     * Jamás simula decisiones humanas automáticamente.
     */
    registrarDecisionHumana(decision = {}) {
        const required = [
            'decisionId', 'expedienteId', 'tipoDecision', 'responsable',
            'fechaDecision', 'motivo', 'evidencia', 'versionAfectada',
            'objetivoSlotOConflicto', 'resolucion'
        ];
        for (const key of required) {
            if (decision[key] === undefined || decision[key] === null || decision[key] === '') {
                throw new Error(`Decisión humana incompleta: falta campo obligatorio '${key}'`);
            }
        }
        if (!Number.isInteger(decision.versionAfectada) || decision.versionAfectada < 1) {
            throw new Error('versionAfectada debe ser un entero positivo');
        }

        const tx = this.db.transaction(() => {
            const exists = this.db.prepare('SELECT version_concurrencia FROM expedientes_sia WHERE expediente_id = ?').get(decision.expedienteId);
            if (!exists) {
                throw new Error(`Expediente no encontrado para decisión humana: ${decision.expedienteId}`);
            }

            this.db.prepare(`
                INSERT INTO expediente_decisiones_humanas (
                    expediente_id, decision_id, tipo_decision, responsable, fecha_decision,
                    motivo, evidencia_json, version_afectada, objetivo_slot_o_conflicto, resolucion_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                decision.expedienteId,
                decision.decisionId,
                decision.tipoDecision,
                decision.responsable,
                decision.fechaDecision,
                decision.motivo,
                JSON.stringify(decision.evidencia),
                decision.versionAfectada,
                decision.objetivoSlotOConflicto,
                JSON.stringify(decision.resolucion)
            );
        });
        tx();
        return decision.decisionId;
    }

    listarDecisionesHumanas(expedienteId) {
        return this.db.prepare(`
            SELECT * FROM expediente_decisiones_humanas
            WHERE expediente_id = ?
            ORDER BY id ASC
        `).all(expedienteId).map(r => ({
            decisionId: r.decision_id,
            expedienteId: r.expediente_id,
            tipoDecision: r.tipo_decision,
            responsable: r.responsable,
            fechaDecision: r.fecha_decision,
            motivo: r.motivo,
            evidencia: JSON.parse(r.evidencia_json),
            versionAfectada: r.version_afectada,
            objetivoSlotOConflicto: r.objetivo_slot_o_conflicto,
            resolucion: JSON.parse(r.resolucion_json)
        }));
    }

    listarEventosDominio(expedienteId) {
        return this.db.prepare(`
            SELECT event_key, event_name, payload_json, occurred_on
            FROM expediente_eventos_dominio
            WHERE expediente_id = ?
            ORDER BY id ASC
        `).all(expedienteId).map(r => ({
            eventKey: r.event_key,
            eventName: r.event_name,
            payload: JSON.parse(r.payload_json),
            occurredOn: r.occurred_on
        }));
    }

    close() {
        if (this._ownsConnection && this.db && this.db.open) {
            this.db.close();
        }
    }
}

module.exports = {
    SqliteExpedienteRepository,
    OptimisticConcurrencyError,
    SCHEMA_VERSION,
    DDL_STATEMENTS
};
