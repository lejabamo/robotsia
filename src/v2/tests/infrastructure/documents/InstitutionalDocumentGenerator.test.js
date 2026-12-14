const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');
const XLSX = require('xlsx');
const Database = require('better-sqlite3');

const {
  InstitutionalDocumentGenerator
} = require('../../../infrastructure/documents/InstitutionalDocumentGenerator');

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS documentos_generados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      solicitud_id INTEGER NOT NULL,
      expediente_id TEXT,
      version_documento INTEGER NOT NULL DEFAULT 1,
      tipo_documento TEXT NOT NULL,
      tipo_persona TEXT NOT NULL,
      nombre_archivo TEXT NOT NULL,
      ruta_archivo TEXT NOT NULL,
      hash_sha256 TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL DEFAULT 0,
      plantilla_usada TEXT NOT NULL,
      es_documento_prueba INTEGER DEFAULT 0,
      estado TEXT NOT NULL DEFAULT 'BORRADOR',
      datos_utilizados_json TEXT NOT NULL,
      generado_por TEXT NOT NULL,
      aprobado_por TEXT,
      fecha_aprobacion DATETIME,
      justificacion_aprobacion TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return db;
}

function buildPersistedExpediente(overrides = {}) {
  const consolidado = {
    codigoContrato: { valorNormalizado: '2026-OPS-301', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    codigoProceso: { valorNormalizado: 'CD-SED-301-2026', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    tipoPersona: { valorNormalizado: 'NATURAL', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    contratista: { valorNormalizado: 'MARIA FERNANDA GOMEZ RUIZ', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    identificacion: { valorNormalizado: { tipo: 'CC', numero: '1061722334' }, estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    lugarExpedicion: { valorNormalizado: 'Popayán', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    representanteLegal: { valorNormalizado: null, estadoValidacion: 'ABSENT' },
    objeto: { valorNormalizado: 'Prestar servicios profesionales de ingeniería de soporte territorial en la Secretaría de Educación del Cauca.', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
    ...overrides
  };

  return {
    expediente: { id: 'EXP:1:2026-OPS-301:C3' },
    versionConcurrencia: 2,
    analysisSnapshot: {
      datosContratoConsolidados: consolidado,
      segmentosLogicos: [
        {
          segmentId: 'seg-sup',
          tipoDocumental: 'INFORME_SUPERVISOR',
          identidadContractual: 'VERIFIED',
          periodoDesde: '2026-03-01',
          periodoHasta: '2026-03-31',
          numeroCuentaDetectada: 3
        },
        {
          segmentId: 'seg-rp',
          tipoDocumental: 'REGISTRO_PRESUPUESTAL',
          identidadContractual: 'VERIFIED',
          numeroSoporte: 'RP-1145'
        }
      ],
      seleccionActivaPorSlot: {
        'INFORME_SUPERVISOR::CUENTA_3': {
          tipoDocumental: 'INFORME_SUPERVISOR',
          activo: { segmentId: 'seg-sup' }
        }
      }
    }
  };
}

function readDocxXml(docxPath) {
  const zip = new PizZip(fs.readFileSync(docxPath));
  return zip.file('word/document.xml').asText();
}

describe('AGENT-02 — InstitutionalDocumentGenerator (Word & Excel sobre V2)', () => {
  let tmpDir;
  let db;
  let generator;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotsia-docgen-test-'));
    db = createTestDb();
    generator = new InstitutionalDocumentGenerator({
      db,
      storageRoot: tmpDir
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('Persona Natural: genera Word (.docx) oficial y Excel (.xlsx) versionados con trazabilidad V2', () => {
    const res = generator.generarBorradores({
      solicitud: { id: 1, contrato: '2026-OPS-301', numero_pago: '3', numero_acta: '3' },
      persistedExpediente: buildPersistedExpediente(),
      generadoPor: 'operador@cauca.gov.co',
      configInstitucional: { funcionarioNombre: 'Ana María Torres', supervisorNombre: 'Carlos Muñoz' }
    });

    expect(res.generado).toBe(true);
    expect(res.bloqueado).toBe(false);
    expect(res.versionDocumento).toBe(1);
    expect(res.documentos.length).toBe(2);

    const word = res.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
    const excel = res.documentos.find(d => d.tipoDocumento === 'REGISTRO_EXCEL');
    expect(fs.existsSync(word.rutaArchivo)).toBe(true);
    expect(fs.existsSync(excel.rutaArchivo)).toBe(true);

    const xml = readDocxXml(word.rutaArchivo);
    expect(xml).toContain('2026-OPS-301');
    expect(xml).toContain('MARIA FERNANDA GOMEZ RUIZ');
    expect(xml).toContain('1061722334');
    expect(xml).toContain('ingeniería de soporte territorial');
    expect(xml).not.toContain('{{NUM_CONTRATO}}');
    expect(xml).not.toContain('{{OBJETO}}');

    const wb = XLSX.readFile(excel.rutaArchivo);
    expect(wb.SheetNames).toContain('Registro_SIA');
    expect(wb.SheetNames).toContain('Trazabilidad_V2');
  });

  test('Persona Jurídica: puebla EMP_CONTRATISTA, NIT y representante legal correctamente en plantilla oficial', () => {
    const persisted = buildPersistedExpediente({
      tipoPersona: { valorNormalizado: 'JURIDICA', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
      contratista: { valorNormalizado: 'SOLUCIONES TECNOLOGICAS DEL CAUCA S.A.S.', estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
      identificacion: { valorNormalizado: { tipo: 'NIT', numero: '900812345-6' }, estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } },
      representanteLegal: { valorNormalizado: { nombre: 'JORGE IVAN PEREZ SALAZAR', numeroIdentificacion: '76321987', lugarExpedicion: 'Popayán' }, estadoValidacion: 'VERIFIED', fuentePrimaria: { tipoDocumental: 'CLAUSULADO_CONTRATO', pagina: 1 } }
    });

    const res = generator.generarBorradores({
      solicitud: { id: 2, contrato: '2026-OPS-301', numero_pago: '2' },
      persistedExpediente: persisted,
      generadoPor: 'operador@cauca.gov.co'
    });

    expect(res.generado).toBe(true);
    const word = res.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
    const xml = readDocxXml(word.rutaArchivo);
    expect(xml).toContain('SOLUCIONES TECNOLOGICAS DEL CAUCA S.A.S.');
    expect(xml).toContain('900812345-6');
    expect(xml).toContain('JORGE IVAN PEREZ SALAZAR');
    expect(xml).not.toContain('{{EMP_CONTRATISTA}}');
    expect(xml).not.toContain('{{NIT}}');
  });

  test('Fail-Closed: bloquea generación si falta objeto contractual o representante legal (jamás inventa valores)', () => {
    const sinObjeto = buildPersistedExpediente({
      objeto: { valorNormalizado: null, estadoValidacion: 'ABSENT' }
    });

    const res = generator.generarBorradores({
      solicitud: { id: 3, contrato: '2026-OPS-301', numero_pago: '1' },
      persistedExpediente: sinObjeto,
      generadoPor: 'operador@cauca.gov.co'
    });

    expect(res.generado).toBe(false);
    expect(res.bloqueado).toBe(true);
    expect(res.faltantes.some(f => f.campo === 'objeto')).toBe(true);
    expect(generator.listarDocumentos(3).length).toBe(0);
  });

  test('Aprobación inmutable y regeneración controlada sin sobrescribir versiones aprobadas', () => {
    const solicitud = { id: 4, contrato: '2026-OPS-301', numero_pago: '1' };
    const persisted = buildPersistedExpediente();

    const v1 = generator.generarBorradores({
      solicitud,
      persistedExpediente: persisted,
      generadoPor: 'operador@cauca.gov.co'
    });
    const wordV1 = v1.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
    const bytesV1Before = fs.readFileSync(wordV1.rutaArchivo);

    const aprobado = generator.aprobarDocumento({
      solicitudId: 4,
      docId: wordV1.id,
      aprobadoPor: 'operador@cauca.gov.co',
      justificacion: 'Verificados todos los datos contra el expediente V2.'
    });
    expect(aprobado.estado).toBe('APROBADO');

    // Re-aprobar versión aprobada debe fallar con 409
    expect(() => generator.aprobarDocumento({
      solicitudId: 4,
      docId: wordV1.id,
      aprobadoPor: 'operador@cauca.gov.co',
      justificacion: 'Intento duplicado de aprobación.'
    })).toThrow(/APROBADA y es inmutable/);

    // Regenerar crea v2 sin sobrescribir v1
    const v2 = generator.generarBorradores({
      solicitud,
      persistedExpediente: persisted,
      generadoPor: 'operador@cauca.gov.co'
    });
    expect(v2.versionDocumento).toBe(2);
    const wordV2 = v2.documentos.find(d => d.tipoDocumento === 'CERTIFICADO_WORD');
    expect(wordV2.rutaArchivo).not.toBe(wordV1.rutaArchivo);
    expect(fs.readFileSync(wordV1.rutaArchivo).equals(bytesV1Before)).toBe(true);

    const lista = generator.listarDocumentos(4);
    expect(lista.filter(d => d.tipoDocumento === 'CERTIFICADO_WORD').length).toBe(2);
    expect(lista.find(d => d.id === wordV1.id).estado).toBe('APROBADO');
    expect(lista.find(d => d.id === wordV2.id).estado).toBe('BORRADOR');
  });
});
