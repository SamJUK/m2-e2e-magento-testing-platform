/**
 * Copyright (c) 2026 Sam James. Licensed under the Open Software License version 3.0.
 * SPDX-License-Identifier: OSL-3.0
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = '@samjuk/create-magento-e2e';
const core = '@samjuk/e2e-m2-playwright-core';
const cliDir = 'packages/create-magento-e2e';
const nextPatch = (v) => v.replace(/\d+$/, (patch) => Number(patch) + 1);

async function workspace(t) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'scaffold-release-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'workspace');
  const file = (name) => path.join(cwd, name);
  const json = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
  const copy = (name) => cpSync(name, file(name), { recursive: true });
  for (const name of ['package.json', 'pnpm-workspace.yaml', '.changeset/config.json', 'scripts', 'tests/project/package.json']) copy(name);
  for (const dir of readdirSync('packages')) copy(`packages/${dir}/package.json`);
  for (const name of ['bin', 'template', 'module-template']) copy(`${cliDir}/${name}`);
  symlinkSync(path.resolve('node_modules'), file('node_modules'), 'dir');

  const cliManifest = json(`${cliDir}/package.json`);
  cliManifest.version = '1.0.0';
  writeFileSync(file(`${cliDir}/package.json`), JSON.stringify(cliManifest));

  const archives = new Map();
  let unavailableOnce;
  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url);
    if (req.method === 'GET' && url === `/${cli}`) {
      const versions = {};
      for (const version of archives.keys()) {
        versions[version] = { name: cli, version, dist: { tarball: `${registry}/${version}.tgz` } };
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ name: cli, 'dist-tags': { latest: [...archives.keys()].at(-1) }, versions }));
    } else if (req.method === 'GET' && archives.has(url.slice(1, -4)) && url.endsWith('.tgz')) {
      if (url === unavailableOnce) {
        unavailableOnce = undefined;
        res.writeHead(404).end();
      } else {
        res.end(archives.get(url.slice(1, -4)));
      }
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const registry = `http://127.0.0.1:${server.address().port}`;
  const npmrc = path.join(tmp, 'npmrc');
  writeFileSync(npmrc, `@samjuk:registry=${registry}\n`);
  const env = { ...process.env, NPM_CONFIG_USERCONFIG: npmrc, npm_config_userconfig: npmrc, npm_config_cache: path.join(tmp, 'cache') };
  const run = (command, args) => exec(command, args, { cwd, env });
  const cliVersion = () => json(`${cliDir}/package.json`).version;
  async function recordArchive({ delayVisibility = false } = {}) {
    const tarball = path.join(tmp, 'fixture.tgz');
    await exec('pnpm', ['pack', '--out', tarball], { cwd: file(cliDir), env });
    archives.set(cliVersion(), readFileSync(tarball));
    if (delayVisibility) unavailableOnce = `/${cliVersion()}.tgz`;
  }
  await recordArchive();

  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q', '-b', 'feature');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial fixture');
  return {
    file, json, cliVersion, recordArchive,
    changeset: (entries) => writeFileSync(file('.changeset/refresh-scaffold-pins.md'), `---\n${entries}\n---\n\nRelease fixture.\n`),
    version: () => run('npm', ['run', 'version-packages']),
    guard: (mode) => run(process.execPath, ['scripts/check-scaffold-tarball.mjs', mode]),
  };
}

test('a library-only Changeset bumps the CLI when the effective plan bumps core', async (t) => {
  const w = await workspace(t);
  const before = w.cliVersion();
  // The Changeset names a dependency of core, absent from both templates.
  mkdirSync(w.file('packages/helper'));
  writeFileSync(w.file('packages/helper/package.json'), JSON.stringify({ name: 'fixture-helper', version: '1.0.0' }));
  const manifest = w.json('packages/core/package.json');
  manifest.dependencies['fixture-helper'] = 'workspace:*';
  writeFileSync(w.file('packages/core/package.json'), JSON.stringify(manifest));
  w.changeset('"fixture-helper": major');
  await w.version();

  const bumped = w.json('packages/core/package.json').version;
  assert.notEqual(bumped, manifest.version);
  assert.equal(w.cliVersion(), nextPatch(before));
  assert.equal(w.json(`${cliDir}/template/package.json`).dependencies[core], `^${bumped}`);
  const module = w.json(`${cliDir}/module-template/package.json`);
  assert.equal(module.peerDependencies[core], `^${bumped}`);
  assert.equal(module.devDependencies[core], `^${bumped}`);
});

test('an explicitly scheduled CLI keeps its bump and changelog entry', async (t) => {
  const w = await workspace(t);
  const [major, minor] = w.cliVersion().split('.').map(Number);
  w.changeset(`"${core}": patch\n"${cli}": minor`);
  await w.version();
  assert.equal(w.cliVersion(), `${major}.${minor + 1}.0`);
  const changelog = readFileSync(w.file(`${cliDir}/CHANGELOG.md`), 'utf8');
  assert.match(changelog, /Release fixture/);
  assert.doesNotMatch(changelog, /Update the scaffolded dependency versions/);
});

test('a manual template edit needs a fresh CLI version before publication', async (t) => {
  const w = await workspace(t);
  await w.guard('--pre-publish');
  writeFileSync(w.file(`${cliDir}/module-template/README.md`), 'A manual edit\n');
  await assert.rejects(w.guard('--pre-publish'), /different module-template contents/);
  w.changeset('"@samjuk/e2e-m2-theme-hyva": patch');
  await assert.rejects(w.version(), /different module-template contents/);
});

test('a CLI-only release verifies both modes from the newly available archive', async (t) => {
  const w = await workspace(t);
  const before = w.cliVersion();
  const library = w.json('packages/core/package.json').version;
  w.changeset(`"${cli}": patch`);
  await w.version();
  assert.equal(w.cliVersion(), nextPatch(before));
  assert.equal(w.json('packages/core/package.json').version, library);
  await w.recordArchive({ delayVisibility: true });
  assert.match((await w.guard('--published')).stdout, /Verified store and module scaffolds from the registry archive/);
});

test('a no-op release accepts the existing archive without bumping the CLI', async (t) => {
  const w = await workspace(t);
  const before = w.cliVersion();
  const result = await w.version();
  assert.equal(w.cliVersion(), before);
  assert.match(result.stdout, /Verified store and module scaffolds from the registry archive/);
});

test('a workspace package used only as an optional module dependency triggers a patch', async (t) => {
  const w = await workspace(t);
  const before = w.cliVersion();
  const hyva = w.json('packages/theme-hyva/package.json');
  const templateFile = `${cliDir}/module-template/package.json`;
  const template = w.json(templateFile);
  template.optionalDependencies = { [hyva.name]: `^${hyva.version}` };
  writeFileSync(w.file(templateFile), JSON.stringify(template));
  w.changeset(`"${hyva.name}": patch`);
  await w.version();
  assert.equal(w.cliVersion(), nextPatch(before));
  const bumped = w.json('packages/theme-hyva/package.json').version;
  assert.notEqual(bumped, hyva.version);
  assert.equal(w.json(templateFile).optionalDependencies[hyva.name], `^${bumped}`);
});
