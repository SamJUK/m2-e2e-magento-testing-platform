#!/usr/bin/env node
/**
 * Copyright (c) 2026 Sam James. Licensed under the Open Software License version 3.0.
 * SPDX-License-Identifier: OSL-3.0
 */

/**
 * The scaffolder's template pins @samjuk versions as literal strings, so a
 * release bumps every workspace package and leaves the template behind. That
 * failure is silent and slow: `npx @samjuk/create-magento-e2e` keeps working,
 * it just installs a superseded major, and the first sign is a consumer
 * reporting behaviour that was fixed months ago.
 *
 * Run by CI. Exits non-zero listing every stale pin. With --fix (run after
 * `changeset version`) it rewrites them instead, so the release PR carries them.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dependencyFields, templateDirs } from './scaffold-templates.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = path.join(root, 'packages');

const current = new Map();
for (const dir of fs.readdirSync(packagesDir)) {
  const manifest = path.join(packagesDir, dir, 'package.json');
  if (!fs.existsSync(manifest)) continue;
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf-8'));
  current.set(pkg.name, pkg.version);
}

// Both scaffolder templates: the store suite, and the module package skeleton.
const templates = templateDirs.map((dir) => {
  const file = path.join(packagesDir, 'create-magento-e2e', dir, 'package.json');
  return { file, template: JSON.parse(fs.readFileSync(file, 'utf-8')) };
});
const fix = process.argv.includes('--fix');

const problems = [];
for (const { file, template } of templates) {
  for (const field of dependencyFields) {
    for (const [name, range] of Object.entries(template[field] ?? {})) {
      if (!current.has(name)) {
        // A @samjuk dependency the workspace no longer publishes would install
        // from the registry and never be updated again.
        if (name.startsWith('@samjuk/')) problems.push(`${name}: pinned to ${range}, no such workspace package`);
        continue;
      }
      const expected = `^${current.get(name)}`;
      if (range === expected) continue;
      if (fix) template[field][name] = expected;
      else problems.push(`${name}: template pins ${range}, workspace is at ${expected}`);
    }
  }
  if (fix) fs.writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`);
}

if (problems.length) {
  console.error('The scaffolder template is out of step with the workspace:\n');
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    '\nRun `node scripts/check-template-versions.mjs --fix` so a fresh scaffold ' +
      'installs what this repo actually publishes.',
  );
  process.exit(1);
}

console.log(`Scaffolder templates match the workspace (${current.size} packages checked).`);
