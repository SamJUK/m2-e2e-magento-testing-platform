/**
 * Copyright (c) 2026 Sam James. Licensed under the Open Software License version 3.0.
 * SPDX-License-Identifier: OSL-3.0
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dependencyFields, templateDirs } from './scaffold-templates.mjs';

const cliDir = 'packages/create-magento-e2e';
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const cli = json(path.join(cliDir, 'package.json')).name;
const work = mkdtempSync(path.join(tmpdir(), 'scaffold-plan-'));
try {
  const file = path.join(work, 'plan.json');
  execFileSync('changeset', ['status', '--output', file], { stdio: 'inherit' });
  const plan = json(file);
  const bumped = new Set(plan.releases.filter((r) => r.oldVersion !== r.newVersion).map((r) => r.name));
  const pins = templateDirs.flatMap((dir) => {
    const manifest = json(path.join(cliDir, dir, 'package.json'));
    return dependencyFields.flatMap((field) => Object.keys(manifest[field] ?? {}));
  });

  if (!bumped.has(cli) && pins.some((name) => bumped.has(name))) {
    writeFileSync(`.changeset/refresh-scaffold-pins-${randomUUID()}.md`,
      `---\n"${cli}": patch\n---\n\nUpdate the scaffolded dependency versions.\n`, { flag: 'wx' });
  }
  if (plan.changesets.length || plan.preState?.mode === 'exit') {
    execFileSync('changeset', ['version'], { stdio: 'inherit' });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
