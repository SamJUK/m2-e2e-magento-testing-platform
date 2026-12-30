#!/usr/bin/env node
/**
 * Copyright (c) 2026 Sam James. Licensed under the Open Software License version 3.0.
 * SPDX-License-Identifier: OSL-3.0
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dependencyFields, templateDirs } from './scaffold-templates.mjs';

const cli = path.resolve('packages/create-magento-e2e');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { name, version } = json(path.join(cli, 'package.json'));
const spec = `${name}@${version}`;
const work = mkdtempSync(path.join(tmpdir(), 'scaffold-gate-'));

function npmJson(args) {
  return JSON.parse(execFileSync('npm', [...args, '--json', '--prefer-online'], { cwd: cli, encoding: 'utf8' }));
}

async function downloadArchive(justPublished) {
  for (let attempt = 0; ; attempt++) {
    try {
      const [{ filename }] = npmJson(['pack', spec, '--ignore-scripts', '--pack-destination', work]);
      return path.join(work, filename);
    } catch (error) {
      const missing = /"code":\s*"(?:E404|ETARGET)"/.test(error.stdout ?? '');
      if (!justPublished || !missing || attempt === 4) throw error;
      await delay(2000 * 2 ** attempt);
    }
  }
}

function unpack(dir, tarball) {
  mkdirSync(dir);
  execFileSync('tar', ['xzf', tarball, '-C', dir]);
  return path.join(dir, 'package');
}

function scaffold(archive) {
  const manifest = json(path.join(archive, 'package.json'));
  const bin = path.join(archive, manifest.bin['create-magento-e2e']);
  const store = path.join(work, 'store');
  mkdirSync(path.join(store, 'bin'), { recursive: true });
  writeFileSync(path.join(store, 'bin/magento'), '');
  execFileSync(process.execPath, [bin], { cwd: store });
  const suite = path.join(store, 'dev/tests/e2e');
  for (const file of ['.env', '.env.example', 'playwright.config.ts']) {
    assert.ok(existsSync(path.join(suite, file)), `Missing store scaffold file ${file}`);
  }
  const ignore = readFileSync(path.join(suite, '.gitignore'), 'utf8').split('\n').map((line) => line.trim());
  for (const pattern of ['.env', 'node_modules/', 'test-results/']) assert.ok(ignore.includes(pattern), pattern);
  assert.deepEqual(json(path.join(suite, 'package.json')), json(path.join(cli, 'template/package.json')));

  const module = path.join(work, 'module');
  execFileSync(process.execPath, [bin, '--module', 'sample-widget', module, '--scope', 'acme']);
  for (const file of ['.gitignore', 'src/tests/example.spec.ts']) {
    assert.ok(existsSync(path.join(module, file)), `Missing module scaffold file ${file}`);
  }
  const generated = json(path.join(module, 'package.json'));
  assert.equal(generated.name, '@acme/e2e-m2-module-sample-widget');
  const expected = json(path.join(cli, 'module-template/package.json'));
  for (const field of dependencyFields) {
    assert.deepEqual(generated[field], expected[field]);
  }
}

try {
  const tarball = path.join(work, 'local.tgz');
  execFileSync('pnpm', ['pack', '--out', tarball], { cwd: cli });
  const local = unpack(path.join(work, 'local'), tarball);
  let archive = local;
  const postPublish = process.argv.includes('--published');
  let checkRegistry = postPublish;
  if (process.argv.includes('--pre-publish')) {
    const versions = npmJson(['view', name, 'versions']);
    assert.ok(Array.isArray(versions) && versions.length, `Missing npm version list for ${name}`);
    checkRegistry = versions.includes(version);
  }

  if (checkRegistry) {
    archive = unpack(path.join(work, 'registry'), await downloadArchive(postPublish));
    const published = json(path.join(archive, 'package.json'));
    assert.equal(published.version, version);
    assert.deepEqual(published.bin, json(path.join(local, 'package.json')).bin, `${spec} has different CLI commands. Add a CLI patch Changeset.`);
    for (const dir of ['bin', ...templateDirs]) {
      const { status } = spawnSync('diff', ['-qr', path.join(local, dir), path.join(archive, dir)], { stdio: 'inherit' });
      assert.equal(status, 0, `${spec} already exists with different ${dir} contents. Add a CLI patch Changeset.`);
    }
  }
  scaffold(archive);
  console.log(`Verified store and module scaffolds from the ${checkRegistry ? 'registry' : 'local'} archive of ${spec}.`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
