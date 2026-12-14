#!/usr/bin/env node
/**
 * Script seguro para cargar etiquetas e issues del backlog SAF-04 en un repositorio GitHub PRIVADO.
 * Se niega a ejecutarse si el repositorio destino es público para evitar exposición de datos institucionales.
 *
 * Uso:
 *   GITHUB_TOKEN=<pat> GITHUB_REPO=<owner>/<repo> node scripts/bootstrap-github-board.mjs --dry-run
 *   GITHUB_TOKEN=<pat> GITHUB_REPO=<owner>/<repo> node scripts/bootstrap-github-board.mjs --apply
 */
import fs from 'node:fs';
import path from 'node:path';

const apply = process.argv.includes('--apply');
const token = process.env.GITHUB_TOKEN || '';
const repo = process.env.GITHUB_REPO || '';

const backlogPath = path.resolve(process.cwd(), 'docs/transferencia/backlog-issues.json');
const backlog = JSON.parse(fs.readFileSync(backlogPath, 'utf8'));

if (!apply) {
  console.log(`[DRY-RUN] Proyecto: ${backlog.project.title}`);
  console.log(`[DRY-RUN] Etiquetas a crear: ${backlog.labels.length}`);
  console.log(`[DRY-RUN] Issues a crear: ${backlog.issues.length}`);
  for (const item of backlog.issues) {
    console.log(`  - ${item.title} (${[item.role_label, ...item.extra_labels].join(', ')})`);
  }
  console.log('\nPara aplicar en un repositorio PRIVADO autorizado ejecute con --apply, GITHUB_TOKEN y GITHUB_REPO.');
  process.exit(0);
}

if (!token || !repo || !repo.includes('/')) {
  console.error('ERROR: Defina GITHUB_TOKEN y GITHUB_REPO=<owner>/<repo> para ejecutar --apply.');
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'RobotSIA-Board-Bootstrap',
  'Content-Type': 'application/json'
};

async function gh(endpoint, method = 'GET', body = null) {
  const res = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

const repoInfo = await gh(`/repos/${repo}`);
if (!repoInfo.ok) {
  console.error(`ERROR consultando repositorio ${repo}: HTTP ${repoInfo.status}`);
  process.exit(1);
}
if (!repoInfo.data.private) {
  console.error(`BLOQUEADO POR SEGURIDAD: El repositorio ${repo} es PÚBLICO. Cámbielo a PRIVADO antes de crear issues institucionales.`);
  process.exit(2);
}

for (const label of backlog.labels) {
  const res = await gh(`/repos/${repo}/labels`, 'POST', label);
  if (res.ok) console.log(`+ Etiqueta creada: ${label.name}`);
  else if (res.status === 422) console.log(`= Etiqueta existente: ${label.name}`);
  else console.warn(`! Error creando etiqueta ${label.name}: HTTP ${res.status}`);
}

const existingRes = await gh(`/repos/${repo}/issues?state=all&per_page=100`);
const existingTitles = new Set((existingRes.data || []).map((i) => i.title));

for (const item of backlog.issues) {
  if (existingTitles.has(item.title)) {
    console.log(`= Issue ya existe: ${item.title}`);
    continue;
  }
  const body = [
    `- **Identificador:** \`${item.id}\``,
    `- **Componente:** ${item.component}`,
    `- **Responsable por rol:** \`${item.role_label}\``,
    `- **Prioridad:** ${item.priority}`,
    `- **Severidad:** ${item.severity}`,
    `- **Dependencias:** ${item.dependencies.length ? item.dependencies.join(', ') : 'Ninguna'}`,
    `- **Estado inicial:** ${item.status}`,
    '',
    '## Descripción',
    item.description,
    '',
    '## Criterio de aceptación',
    item.acceptance_criteria,
    '',
    '## Evidencia requerida',
    item.required_evidence
  ].join('\n');

  const res = await gh(`/repos/${repo}/issues`, 'POST', {
    title: item.title,
    body,
    labels: [item.role_label, ...item.extra_labels]
  });
  if (res.ok) console.log(`+ Issue #${res.data.number} creado: ${item.title}`);
  else console.warn(`! Error creando issue ${item.id}: HTTP ${res.status}`);
}
