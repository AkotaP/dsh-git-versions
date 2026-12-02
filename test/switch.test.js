/**
 * Switching a bundle together with its same-repository packages. The plugin manager and pnpm are
 * replaced with recorders: these cases check the order, the verification and the rollback rules,
 * not the package manager itself (test/satellite-install.test.js runs the real one).
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';

import { SwitchExecutor } from '../src/switch.js';
import { parseGitSource } from '../src/spec.js';
import { TMP_ROOT } from './fixtures/make-repo.mjs';

const OLD = '1'.repeat(40);
const TARGET = '2'.repeat(40);

let root;

before(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  root = await mkdtemp(path.join(TMP_ROOT, 'switch-'));
});

after(async () => { await rm(root, { recursive: true, force: true }); });

/** A profile holding one main package and one satellite of the same repository. */
async function profileOf({ mainCommit = OLD, satelliteCommit = OLD, satelliteVersion = '1.0.0' } = {}) {
  const dir = await mkdtemp(path.join(root, 'profile-'));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fake-profile',
    private: true,
    dependencies: {
      'dsh-main': 'github:owner/repo#' + mainCommit,
      'dsh-xp': 'github:owner/repo#' + satelliteCommit + '&path:/components/xp',
    },
  }, null, 2), 'utf8');
  await mkdir(path.join(dir, 'node_modules', 'dsh-xp'), { recursive: true });
  await writeFile(path.join(dir, 'node_modules', 'dsh-xp', 'package.json'), JSON.stringify({ name: 'dsh-xp', version: satelliteVersion }), 'utf8');
  await writeFile(path.join(dir, 'node_modules', '.modules.yaml'), JSON.stringify({ hoistedLocations: {
    ['dsh-main@https://codeload.github.com/owner/repo/tar.gz/' + mainCommit]: ['node_modules/dsh-main'],
    ['dsh-xp@https://codeload.github.com/owner/repo/tar.gz/' + satelliteCommit + '#path:/components/xp']: ['node_modules/dsh-xp'],
  } }), 'utf8');
  return dir;
}

/** A pnpm substitute: records the spec, then writes exactly what pnpm would leave behind. */
function fakeAdd(state) {
  return async request => {
    state.adds.push({ name: request.name, spec: request.spec });
    const source = parseGitSource(request.spec);
    if (state.fail?.(request) === true) return { code: 1, output: 'npm ERR! boom' };
    const manifest = JSON.parse(await readFile(path.join(state.profileDir, 'package.json'), 'utf8'));
    manifest.dependencies[request.name] = request.spec;
    await writeFile(path.join(state.profileDir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8');
    await mkdir(path.join(state.profileDir, 'node_modules', request.name), { recursive: true });
    await writeFile(path.join(state.profileDir, 'node_modules', request.name, 'package.json'), JSON.stringify({
      name: request.name, version: source.pinned === TARGET ? '2.0.0' : '1.0.0',
    }), 'utf8');
    const modulesPath = path.join(state.profileDir, 'node_modules', '.modules.yaml');
    const modules = JSON.parse(await readFile(modulesPath, 'utf8'));
    // pnpm rewrites the manifest rather than appending to it: one location per dependency name.
    for (const key of Object.keys(modules.hoistedLocations)) {
      if (key.startsWith(request.name + '@')) delete modules.hoistedLocations[key];
    }
    const key = request.name + '@https://codeload.github.com/owner/repo/tar.gz/' + source.pinned + '#path:/' + source.subdir;
    modules.hoistedLocations[key] = ['node_modules/' + request.name];
    await writeFile(modulesPath, JSON.stringify(modules), 'utf8');
    return { code: 0, output: '' };
  };
}

function fakeManager(state) {
  return {
    async removeBundle(name) { state.calls.push('remove:' + name); return { application: 'applied' }; },
    async installBundle(spec, options) {
      state.calls.push('install:' + spec);
      const source = parseGitSource(spec);
      if (state.failMain === true && source.pinned === TARGET) {
        return { application: 'failed', error: { code: 'operation-error', diagnostic: 'main install failed' } };
      }
      if (source.pinned === TARGET) { state.mainCommit = TARGET; return { application: 'applied' }; }
      state.mainCommit = source.pinned ?? OLD;
      return { application: 'applied' };
    },
    async listVersionExemptions() { return { exemptions: {} }; },
    async setVersionExemption() { return { application: 'applied' }; },
    async cancelInstall() { return { status: 'not-running' }; },
  };
}

/** A version resolver that offers exactly one target for the main package. */
const versions = {
  async list() {
    return {
      failure: null,
      versions: [{ version: '2.0.0', commit: TARGET, branch: 'main', compatibility: { compatible: true, requirements: {} } }],
    };
  },
  async rememberBranch() {},
  async rowForCommit() { throw new Error('not needed'); },
};

function rowOf(profileDir, mainCommit = OLD) {
  const spec = 'github:owner/repo#' + mainCommit;
  return {
    name: 'dsh-main', version: '1.0.0', spec, installedCommit: mainCommit, enabled: true, removable: true,
    git: parseGitSource(spec), satellites: [], error: null,
  };
}

test('切主包前先装子包，两条依赖落到同一个提交', async () => {
  const profileDir = await profileOf();
  const state = { profileDir, adds: [], calls: [], mainCommit: OLD, fail: undefined };
  const executed = new SwitchExecutor({
    pluginManager: fakeManager(state), versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir), { version: '2.0.0', requestId: 'r1' });
  assert.equal(result.ok, true);
  assert.deepEqual(state.adds.map(item => item.name), ['dsh-xp'], '只有子包走直接 pnpm');
  assert.match(state.adds[0].spec, new RegExp('#' + TARGET + '&path:components/xp'), '子包固定到目标提交并保留目录');
  assert.equal(state.calls[0], 'remove:dsh-main', '子包先装好，主包才被移除');
  assert.equal(result.satellites[0].ok, true);
  assert.equal(result.satellites[0].to.commit, TARGET);
  const manifest = JSON.parse(await readFile(path.join(profileDir, 'package.json'), 'utf8'));
  assert.match(manifest.dependencies['dsh-xp'], new RegExp('#' + TARGET), 'profile 里两条依赖指向同一提交');
});

test('子包安装失败：主包不动，子包回滚到已装提交', async () => {
  const profileDir = await profileOf();
  const state = {
    profileDir, adds: [], calls: [], mainCommit: OLD,
    fail: request => request.name === 'dsh-xp' && request.spec.includes(TARGET),
  };
  const executed = new SwitchExecutor({
    pluginManager: fakeManager(state), versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir), { version: '2.0.0', requestId: 'r2' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'satellite-failed');
  assert.deepEqual(state.calls, [], '主包没有被移除或安装');
  assert.equal(result.satellites[0].rollback.ok, true);
  const rollback = state.adds.at(-1);
  assert.match(rollback.spec, new RegExp('#' + OLD + '&path:components/xp'), '回滚固定到切换前的提交，而不是原来的分支写法');
});

test('主包安装失败：主包与子包都回到原提交', async () => {
  const profileDir = await profileOf();
  const state = { profileDir, adds: [], calls: [], mainCommit: OLD, failMain: true, fail: undefined };
  const executed = new SwitchExecutor({
    pluginManager: fakeManager(state), versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir), { version: '2.0.0', requestId: 'r3' });
  assert.equal(result.ok, false);
  assert.equal(result.rollback.ok, true, '主包回滚成功');
  assert.equal(result.satellites[0].rollback.ok, true, '子包也回滚');
  assert.equal(state.adds.length, 2, '一次装目标提交，一次回滚');
  assert.match(state.adds.at(-1).spec, new RegExp('#' + OLD + '&path:components/xp'));
});

test('目标包有待批准的构建脚本时，子包也回到原提交', async () => {
  const profileDir = await profileOf();
  const state = { profileDir, adds: [], calls: [], mainCommit: OLD, fail: undefined };
  const manager = {
    async removeBundle(name) { state.calls.push('remove:' + name); return { application: 'applied' }; },
    async installBundle() {
      state.calls.push('install');
      return { application: 'failed', pendingBuilds: ['esbuild'], error: { code: 'build-approval-required' } };
    },
    async listVersionExemptions() { return { exemptions: {} }; },
    async cancelInstall() { return { status: 'not-running' }; },
  };
  const executed = new SwitchExecutor({
    pluginManager: manager, versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir), { version: '2.0.0', requestId: 'r6' });
  assert.deepEqual(result.pendingBuilds, ['esbuild']);
  assert.equal(result.satellites[0].rollback.ok, true, '等待批准期间不留下跨提交的半套依赖');
  assert.match(state.adds.at(-1).spec, new RegExp('#' + OLD + '&path:components/xp'));
});

test('勾选不同步的子包保持原提交，并在结果里写明', async () => {
  const profileDir = await profileOf();
  const state = { profileDir, adds: [], calls: [], mainCommit: OLD, fail: undefined };
  const executed = new SwitchExecutor({
    pluginManager: fakeManager(state), versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir), {
    version: '2.0.0', requestId: 'r4', skipSatellites: ['dsh-xp'],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(state.adds, [], '被豁免的子包不装');
  assert.equal(result.satellites[0].skipped, true);
  assert.equal(result.warnings.length, 1);
});

test('主包已在目标提交、子包落后时补齐子包，且不重装主包', async () => {
  const profileDir = await profileOf({ mainCommit: TARGET, satelliteCommit: OLD });
  const state = { profileDir, adds: [], calls: [], mainCommit: TARGET, fail: undefined };
  const executed = new SwitchExecutor({
    pluginManager: fakeManager(state), versions, runtimeVersion: '0.2.3',
    profileDir, add: fakeAdd(state),
  });
  const result = await executed.switchBundle(rowOf(profileDir, TARGET), { version: '2.0.0', requestId: 'r5' });
  assert.equal(result.ok, true);
  assert.deepEqual(state.calls, [], '主包本来就在目标提交，不需要重装');
  assert.deepEqual(state.adds.map(item => item.name), ['dsh-xp']);
  assert.equal(result.satellites[0].ok, true);
});
