const {
  ESTADOS,
  FASES,
  puedeTransicionar,
  getEstadoConfig,
  getSiguienteCola,
  requiereSupervision,
  getPuntoControl
} = require('../../queues/state-machine');

describe('Integridad estructural de state-machine.js (V1)', () => {
  it('todas las transiciones declaradas deben apuntar a estados existentes en ESTADOS', () => {
    const nombresValidos = new Set(Object.keys(ESTADOS));

    for (const [estado, config] of Object.entries(ESTADOS)) {
      const destinos = config.transiciones || [];
      for (const destino of destinos) {
        expect(nombresValidos.has(destino)).toBe(true);
      }
      expect(typeof config.fase).toBe('string');
      expect(typeof config.progreso).toBe('number');
      expect(estado.length).toBeGreaterThan(0);
    }
  });

  it('los estados terminales finalizado y rechazado no deben tener transiciones salientes', () => {
    expect(ESTADOS.finalizado.transiciones).toBeUndefined();
    expect(ESTADOS.rechazado.transiciones).toBeUndefined();
    expect(puedeTransicionar('finalizado', 'aprobado')).toBe(false);
    expect(puedeTransicionar('rechazado', 'aprobado')).toBe(false);
  });

  it('los tres puntos de supervisión humana deben estar declarados y con puntoControl válido', () => {
    const supervisados = Object.entries(ESTADOS)
      .filter(([, cfg]) => cfg.requiereSupervision)
      .map(([nombre, cfg]) => ({ nombre, puntoControl: cfg.puntoControl }));

    expect(supervisados).toEqual([
      { nombre: 'pendiente_aprobacion', puntoControl: 'aprobacion_solicitud' },
      { nombre: 'carga_completada', puntoControl: 'verificacion_carga' },
      { nombre: 'certificado_generado', puntoControl: 'revision_certificado' }
    ]);

    for (const item of supervisados) {
      expect(requiereSupervision(item.nombre)).toBe(true);
      expect(getPuntoControl(item.nombre)).toBe(item.puntoControl);
    }
  });

  it('debe resolver correctamente la siguiente cola de los estados transitorios', () => {
    expect(getSiguienteCola('aprobado')).toBe('secop-download');
    expect(getSiguienteCola('descarga_completada')).toBe('pdf-validation');
    expect(getSiguienteCola('pdfs_validados')).toBe('sia-upload');
    expect(getSiguienteCola('carga_verificada')).toBe('data-extraction');
    expect(getSiguienteCola('datos_extraidos')).toBe('certificate-generation');
    expect(getSiguienteCola('certificado_aprobado')).toBe('send-signature');
    expect(getSiguienteCola('firmado')).toBe('send-contractor');
    expect(getEstadoConfig('estado_inexistente')).toBeNull();
  });

  it('debe mantener las 12 fases ordenadas del flujo nominal incluyendo Existe en SIA', () => {
    expect(FASES).toHaveLength(12);
    expect(FASES[0].id).toBe('recepcion');
    expect(FASES[3].id).toBe('consulta_sia');
    expect(FASES[FASES.length - 1].id).toBe('completado');
  });
});
