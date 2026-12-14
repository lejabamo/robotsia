/**
 * ============================================
 * Middleware de Autenticación JWT y RBAC (RC3)
 * ============================================
 * Roles canónicos institucionales:
 * - admin:      Administrador técnico (usuarios, seguridad, diagnóstico, operación)
 * - ingeniero:  Ingeniero de soporte (integraciones, colas, auditoría, diagnóstico, soporte operativo)
 * - operador:   Operador SIA (trámite documental, conflictos, autorizaciones, certificados, respuestas; SIN acceso a secretos/diagnóstico técnico/usuarios)
 *
 * Compatibilidad retroactiva:
 * - supervisor: alias operativo equivalente a operador en trámites documentales
 * - visor:      solo lectura
 */
const jwt = require('jsonwebtoken');
const config = require('../../config/env');

const ROLES_VALIDOS = Object.freeze(['admin', 'ingeniero', 'operador', 'supervisor', 'visor']);

const ROLE_LABELS = Object.freeze({
  admin: 'Administrador Técnico',
  ingeniero: 'Ingeniero de Soporte',
  operador: 'Operador SIA',
  supervisor: 'Operador / Supervisor SIA',
  visor: 'Consulta (Solo lectura)'
});

/**
 * Grupos de permisos reutilizables en backend.
 */
const PERMISSION_ROLES = Object.freeze({
  OPERATE_TRAMITE: ['admin', 'ingeniero', 'operador', 'supervisor'],
  TECHNICAL_DIAGNOSTICS: ['admin', 'ingeniero'],
  MANAGE_USERS: ['admin']
});

function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token de autenticación requerido' });
  }

  const token = header.split(' ')[1];

  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    req.user = decoded;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expirado, inicie sesión nuevamente' });
    }
    return res.status(401).json({ error: 'Token inválido' });
  }
}

function generarToken(usuario) {
  return jwt.sign(
    {
      id: usuario.id,
      email: usuario.email,
      rol: usuario.rol,
      nombre: usuario.nombre
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

/**
 * Middleware de control de roles en backend.
 * Mantiene compatibilidad: si se solicita 'supervisor', acepta también 'operador' y 'ingeniero' cuando corresponde.
 */
function requiereRol(...rolesPermitidos) {
  const expanded = new Set(rolesPermitidos);
  if (expanded.has('supervisor')) {
    expanded.add('operador');
    expanded.add('ingeniero');
  }
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado' });
    }
    if (!expanded.has(req.user.rol)) {
      return res.status(403).json({
        error: `Acceso denegado para el rol "${req.user.rol}". Roles permitidos: ${Array.from(expanded).join(', ')}`
      });
    }
    next();
  };
}

module.exports = {
  auth,
  generarToken,
  requiereRol,
  ROLES_VALIDOS,
  ROLE_LABELS,
  PERMISSION_ROLES
};
