/**
 * End-to-end satellite switching against a real pnpm and a local Git repository. No network: the
 * repository is a plain directory that git reads as a remote.
 *
 * A pnpm that understands `path:` is required (11.28+). The Desktop's bundled pnpm is used when
 * this process runs under it; otherwise the case is skipped rather than silently passing on a
 * pnpm that drops the subdirectory.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { SwitchExecutor } from '../src/switch.js';
import { addProfileDependency } from '../src/pnpm.js';
import { parseGitSource } from '../src/spec.js';
import { TMP_ROOT } from './fixtures/make-repo.mjs';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

function gitIn(dir, args) {
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
    cwd: dir,
    env: { ...process.env, ...IDENTITY, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + String(result.stderr || result.stdout));
  return String(result.stdout ?? '').trim();
}

/** The Desktop's bundled pnpm, which is the one that supports `path:`; undefined elsewhere. */
function pathAwarePackageManager() {
  const executable = process.env.DSH_NODE_EXECUTABLE;
  if (typeof executable !== 'string' || executable === '') return undefined;
  const entry = path.join(path.dirname(executable), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs');
  return existsSync(entry)
    ? { command: executable, args: ['--expose-internals', entry], env: { ELECTRON_RUN_AS_NODE: '1' } }
    : undefined;
}

const packageManager = pathAwarePackageManager();

async function writeManifest(dir, manifest) {
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

async function commitAll(dir, message) {
  gitIn(dir, ['add', '--all']);
  gitIn(dir, ['commit', '--quiet', '-m', message]);
  return gitIn(dir, ['rev-parse', 'HEAD']);
}

test('真实 pnpm：子包随主包切换，失败时整组回滚', { skip: packageManager === undefined ? '需要支持 path: 的 pnpm（Desktop 内置）' : false }, async () => {
  const root = await mkdtemp(path.join(TMP_ROOT, 'install-'));
  try {
    // A: both packages at 1.0.0. B: both at 2.0.0. C: the subdirectory is gone.
    const repo = path.join(root, 'repo');
    await mkdir(path.join(repo, 'sub'), { recursive: true });
    gitIn(repo, ['init', '--quiet']);
    await writeManifest(repo, { name: 'probe-main', version: '1.0.0' });
    await writeFile(path.join(repo, 'sub', 'package.json'), JSON.stringify({ name: 'probe-sub', version: '1.0.0' }), 'utf8');
    const commitA = await commitAll(repo, 'one');
    await writeManifest(repo, { name: 'probe-main', version: '2.0.0' });
    await writeFile(path.join(repo, 'sub', 'package.json'), JSON.stringify({ name: 'probe-sub', version: '2.0.0' }), 'utf8');
    const commitB = await commitAll(repo, 'two');
    await rm(path.join(repo, 'sub'), { recursive: true, force: true });
    await writeManifest(repo, { name: 'probe-main', version: '3.0.0' });
    const commitC = await commitAll(repo, 'three');

    const profileDir = path.join(root, 'profile');
    await mkdir(profileDir, { recursive: true });
    await writeFile(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\n', 'utf8');
    await writeManifest(profileDir, { name: 'probe-profile', private: true });
    const url = 'git+file:///' + repo.split(path.sep).join('/');
    const seed = async (name, spec) => {
      const outcome = await addProfileDependency({ profileContext: { packageManager }, profileDir, name, spec });
      assert.equal(outcome.code, 0, name + ' 的初始安装失败：' + outcome.output);
    };
    await seed('probe-main', url + '#' + commitA);
    await seed('probe-sub', url + '#' + commitA + '&path:/sub');

    const calls = [];
    const pluginManager = {
      async removeBundle(name) { calls.push('remove:' + name); return { application: 'applied' }; },
      async installBundle(spec) {
        calls.push('install:' + spec);
        const outcome = await addProfileDependency({ profileContext: { packageManager }, profileDir, name: 'probe-main', spec });
        return outcome.code === 0 ? { application: 'applied' } : { application: 'failed', error: { diagnostic: outcome.output } };
      },
      async listVersionExemptions() { return { exemptions: {} }; },
      async cancelInstall() { return { status: 'not-running' }; },
    };
    /** The version list this case answers: one target commit at a time. */
    const state = { target: { version: '2.0.0', commit: commitB, branch: 'main', compatibility: { compatible: true, requirements: {} } } };
    const executor = new SwitchExecutor({
      pluginManager,
      versions: { async list() { return { failure: null, versions: [state.target] }; }, async rememberBranch() {}, async rowForCommit() {} },
      runtimeVersion: '0.2.3',
      profileDir,
      profileContext: { packageManager },
    });
    const row = {
      name: 'probe-main', version: '1.0.0', spec: url + '#' + commitA, installedCommit: commitA,
      enabled: true, removable: true, git: parseGitSource(url + '#' + commitA), satellites: [], error: null,
    };
    const success = await executor.switchBundle(row, { version: '2.0.0', requestId: 'integration' });
    assert.equal(success.ok, true, JSON.stringify(success.error));
    let manifest = JSON.parse(await readFile(path.join(profileDir, 'package.json'), 'utf8'));
    for (const name of ['probe-main', 'probe-sub']) {
      assert.match(manifest.dependencies[name], new RegExp('#' + commitB), name + ' 应固定到目标提交');
    }
    assert.equal(JSON.parse(await readFile(path.join(profileDir, 'node_modules', 'probe-sub', 'package.json'), 'utf8')).version, '2.0.0');

    // Switching to C must fail on the satellite (no components directory there) and put the
    // satellite back to B without touching the main bundle.
    state.target = { version: '3.0.0', commit: commitC, branch: 'main', compatibility: { compatible: true, requirements: {} } };
    calls.length = 0;
    const failed = await executor.switchBundle(
      { ...row, version: '2.0.0', installedCommit: commitB, spec: url + '#' + commitB },
      { version: '3.0.0', requestId: 'integration-fail' },
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, 'satellite-failed');
    assert.deepEqual(calls, [], '主包没有被移除或安装');
    assert.equal(failed.satellites[0].rollback.ok, true, '子包回到原提交');
    manifest = JSON.parse(await readFile(path.join(profileDir, 'package.json'), 'utf8'));
    assert.match(manifest.dependencies['probe-main'], new RegExp('#' + commitB), '主包仍是切换前的提交');
    assert.match(manifest.dependencies['probe-sub'], new RegExp('#' + commitB), '子包回到切换前的提交');
    assert.equal(JSON.parse(await readFile(path.join(profileDir, 'node_modules', 'probe-sub', 'package.json'), 'utf8')).version, '2.0.0');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
