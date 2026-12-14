#!/usr/bin/env node
/**
 * Constructor reproducible y auditoría de seguridad para la distribución instalable
 * RobotSIA-2.1-RC2-PREPROD.zip (compatible con Linux y Windows con Docker).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST_NAME = 'RobotSIA-2.1-RC2-PREPROD';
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
  { src: 'docs/delivery-rc2/MANUAL_INSTALACION.md', dest: 'MANUAL_INSTALACION.md' },
  { src: 'docs/delivery-rc2/GUIA_PRUEBAS_INTEGRACION.md', dest: 'GUIA_PRUEBAS_INTEGRACION.md' },
  { src: 'docs/delivery-rc2/PLANTILLA_REPORTE_INCIDENCIAS.md', dest: 'PLANTILLA_REPORTE_INCIDENCIAS.md' }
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

  // Copiar src/ (excluyendo pruebas para mantener distribución liviana y sin fixtures de prueba)
  copyDirFiltered('src', (rel) => {
    if (rel.startsWith('src/v1/tests') || rel.startsWith('src/v2/tests')) return false;
    if (rel.endsWith('.test.js')) return false;
    return true;
  });

  // Copiar templates/ (.docx/.xlsx institucionales sin archivos temporales ~$)
  copyDirFiltered('templates', (rel, entry) => {
    if (entry.name.startsWith('~$')) return false;
    return true;
  });

  // Escribir VERSION.json con trazabilidad exacta
  const versionInfo = {
    distribution: DIST_NAME,
    version: pkg.version,
    status: 'CANDIDATA_PRUEBAS_DESPLIEGUE_NO_PRODUCCION',
    branch,
    commit,
    commitFull,
    builtAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(STAGE_DIR, 'VERSION.json'), JSON.stringify(versionInfo, null, 2) + '\n', 'utf8');

  // Auditoría estricta antes de comprimir
  const audit = auditStagedPackage();

  // Comprimir ZIP reproducible (compatible con Linux unzip y Windows Expand-Archive)
  if (process.platform === 'win32') {
    execSync(
      `powershell -NoProfile -Command "Compress-Archive -Path '${STAGE_DIR}' -DestinationPath '${ZIP_PATH}' -Force"`,
      { stdio: 'inherit' }
    );
  } else {
    execSync(`zip -r "${ZIP_PATH}" "${DIST_NAME}"`, { cwd: DIST_DIR, stdio: 'inherit' });
  }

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
