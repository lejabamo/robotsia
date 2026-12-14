#!/usr/bin/env node
/**
 * Constructor reproducible y auditoría de seguridad para la distribución de transferencia
 * RobotSIA-2.1-RC3-FEATURE-COMPLETE.zip (compatible con Linux y Windows con Docker).
 * Preserva intacto RobotSIA-2.1-RC2-PREPROD.zip.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST_NAME = 'RobotSIA-2.1-RC3-FEATURE-COMPLETE';
const DIST_DIR = path.join(ROOT, 'dist');
const STAGE_DIR = path.join(DIST_DIR, DIST_NAME);
const ZIP_PATH = path.join(DIST_DIR, `${DIST_NAME}.zip`);

const ALLOWED_ROOT_FILES = [
  'package.json',
  'package-lock.json',
  'Dockerfile',
  'Dockerfile.workers',
  '.dockerignore',
  'docker-compose.preprod.yml',
  '.env.preprod.example',
  'README.md'
];

const ALLOWED_SCRIPTS = [
  'scripts/install.sh',
  'scripts/install.ps1',
  'scripts/start.sh',
  'scripts/start.ps1',
  'scripts/stop.sh',
  'scripts/stop.ps1',
  'scripts/diagnostico.sh',
  'scripts/diagnostico.ps1',
  'scripts/backup.sh',
  'scripts/backup.ps1',
  'scripts/check-integrations.js'
];

const DELIVERY_DOCS = [
  { src: 'docs/delivery-rc3/MANUAL_INSTALACION.md', dest: 'docs/MANUAL_INSTALACION.md' },
  { src: 'docs/delivery-rc3/MANUAL_TECNICO.md', dest: 'docs/MANUAL_TECNICO.md' },
  { src: 'docs/delivery-rc3/MANUAL_OPERADOR.md', dest: 'docs/MANUAL_OPERADOR.md' },
  { src: 'docs/delivery-rc3/GUIA_INTEGRACION_INSTITUCIONAL.md', dest: 'docs/GUIA_INTEGRACION_INSTITUCIONAL.md' },
  { src: 'docs/delivery-rc3/GUIA_CALIBRACION_PLAYWRIGHT.md', dest: 'docs/GUIA_CALIBRACION_PLAYWRIGHT.md' },
  { src: 'docs/delivery-rc3/GUIA_CONFIGURACION_CORREO.md', dest: 'docs/GUIA_CONFIGURACION_CORREO.md' },
  { src: 'docs/delivery-rc3/MATRIZ_FUNCIONALIDADES_Y_LIMITACIONES.md', dest: 'docs/MATRIZ_FUNCIONALIDADES_Y_LIMITACIONES.md' },
  { src: 'docs/delivery-rc3/PLAN_TRANSFERENCIA_INGENIEROS.md', dest: 'docs/PLAN_TRANSFERENCIA_INGENIEROS.md' },
  { src: 'docs/delivery-rc3/PLANTILLA_REPORTE_INCIDENCIAS.md', dest: 'docs/PLANTILLA_REPORTE_INCIDENCIAS.md' }
];

function copyFileClean(relSrc, relDest = relSrc) {
  const from = path.join(ROOT, relSrc);
  if (!fs.existsSync(from)) throw new Error(`Archivo requerido no encontrado: ${relSrc}`);
  const to = path.join(STAGE_DIR, relDest);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDirFiltered(relDir, filterFn) {
  const srcBase = path.join(ROOT, relDir);
  if (!fs.existsSync(srcBase)) return;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      if (!filterFn(rel, entry)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else {
        copyFileClean(rel, rel);
      }
    }
  };
  walk(srcBase);
}

function sanitizeDevReferences(text) {
  return String(text || '')
    .replace(/C:[\\/]+Users[\\/]+jefes[^\s`'")\]]*/gi, '<ruta-local-desarrollo>')
    .replace(/\/Users\/jefes[^\s`'")\]]*/gi, '<ruta-local-desarrollo>')
    .replace(/OneDrive[\\/]+Desktop[^\s`'")\]]*/gi, '<ruta-local-desarrollo>')
    .replace(/\.gemini[\\/]+antigravity[^\s`'")\]]*/gi, '<artefacto-local-desarrollo>')
    .replace(/OpenAI\.CodexPrimaryRuntime[^\s`'")\]]*/gi, '<runtime-evaluacion-independiente>')
    .replace(/Leonardo Javier/gi, '<usuario-desarrollo-anonimizado>')
    .replace(/leonardo\.bastidas[^\s`'")\]]*/gi, '<correo-desarrollo-anonimizado>');
}

function auditStagedPackage() {
  const forbiddenFilePatterns = [
    /^\.env$/,
    /^\.env\.preprod$/,
    /^\.env\.production$/,
    /\.db$/i,
    /\.db-(wal|shm)$/i,
    /\.pdf$/i,
    /\.pem$/i,
    /\.key$/i,
    /\.p12$/i,
    /cookies?\.json$/i,
    /storageState\.json$/i
  ];
  const forbiddenContentPatterns = [
    { name: 'WINDOWS_DEV_PATH', regex: /C:\\Users\\jefes|\/Users\/jefes/i },
    { name: 'ONEDRIVE_DEV_PATH', regex: /OneDrive[\\\/]Desktop/i },
    { name: 'PERSONAL_NAME_LEONARDO', regex: /Leonardo Javier|leonardo\.bastidas/i },
    { name: 'DEV_TOOL_DIR', regex: /\.gemini[\\\/]antigravity|OpenAI\.CodexPrimaryRuntime/i }
  ];

  const violations = [];
  let totalFiles = 0;

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(STAGE_DIR, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      totalFiles++;
      for (const pat of forbiddenFilePatterns) {
        if (pat.test(entry.name) || pat.test(rel)) {
          violations.push(`FORBIDDEN_FILE:${rel}`);
        }
      }
      if (/\.(js|cjs|mjs|json|yml|yaml|md|sh|ps1|example|html|css|txt)$/i.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        for (const rule of forbiddenContentPatterns) {
          if (rule.regex.test(text)) {
            violations.push(`FORBIDDEN_CONTENT:${rule.name}:${rel}`);
          }
        }
      }
    }
  };

  walk(STAGE_DIR);
  if (violations.length > 0) {
    throw new Error(`Auditoría de paquete falló:\n - ${violations.join('\n - ')}`);
  }
  return { totalFiles };
}

function main() {
  const branch = execSync('git branch --show-current', { cwd: ROOT, encoding: 'utf8' }).trim();
  const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  const commitFull = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.rmSync(ZIP_PATH, { force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  for (const f of ALLOWED_ROOT_FILES) copyFileClean(f);
  for (const s of ALLOWED_SCRIPTS) copyFileClean(s);
  for (const d of DELIVERY_DOCS) copyFileClean(d.src, d.dest);

  // Incluir ROBOT_SIA_RESUME.md sanitizado (sin rutas absolutas del equipo de desarrollo)
  const resumeSrc = path.join(ROOT, 'ROBOT_SIA_RESUME.md');
  if (fs.existsSync(resumeSrc)) {
    const cleanResume = sanitizeDevReferences(fs.readFileSync(resumeSrc, 'utf8'));
    fs.writeFileSync(path.join(STAGE_DIR, 'ROBOT_SIA_RESUME.md'), cleanResume, 'utf8');
  }

  // Copiar src/ completo INCLUYENDO pruebas automatizadas (excluyendo PDFs, DBs o artefactos)
  copyDirFiltered('src', (rel, entry) => {
    if (/\.(pdf|db|db-wal|db-shm|png|jpg|jpeg)$/i.test(entry.name)) return false;
    return true;
  });

  // Sanitizar cualquier referencia textual de prueba si existiera en tests de regresión históricos
  const testDirs = [
    path.join(STAGE_DIR, 'src/v1/tests'),
    path.join(STAGE_DIR, 'src/v2/tests')
  ];
  for (const tdir of testDirs) {
    if (!fs.existsSync(tdir)) continue;
    const walkClean = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walkClean(full); continue; }
        if (e.name.endsWith('.js')) {
          const orig = fs.readFileSync(full, 'utf8');
          const clean = sanitizeDevReferences(orig);
          if (clean !== orig) fs.writeFileSync(full, clean, 'utf8');
        }
      }
    };
    walkClean(tdir);
  }

  // Copiar templates/ (.docx/.xlsx institucionales sin archivos temporales ~$)
  copyDirFiltered('templates', (_rel, entry) => !entry.name.startsWith('~$'));

  // Escribir VERSION.json con trazabilidad exacta
  const versionInfo = {
    distribution: DIST_NAME,
    version: pkg.version,
    status: 'RC3_FEATURE_COMPLETE_TRANSFERENCIA_INGENIERIA',
    branch,
    commit,
    commitFull,
    builtAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(STAGE_DIR, 'VERSION.json'), JSON.stringify(versionInfo, null, 2) + '\n', 'utf8');

  // Auditoría estricta antes de comprimir
  const audit = auditStagedPackage();

  // Comprimir ZIP reproducible
  if (process.platform === 'win32') {
    execSync(
      `powershell -NoProfile -Command "Compress-Archive -Path '${STAGE_DIR}' -DestinationPath '${ZIP_PATH}' -Force"`,
      { stdio: 'inherit' }
    );
  } else {
    execSync(`zip -r "${ZIP_PATH}" "${DIST_NAME}"`, { cwd: DIST_DIR, stdio: 'inherit' });
  }

  // Limpiar directorio staging temporal (preservando los ZIPs de distribución)
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });

  const zipBuf = fs.readFileSync(ZIP_PATH);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  console.log(JSON.stringify({
    ok: true,
    zipPath: ZIP_PATH,
    sizeBytes: zipBuf.length,
    sha256,
    stagedFiles: audit.totalFiles,
    version: versionInfo
  }, null, 2));
}

main();
