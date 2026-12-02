/**
 * Satellite discovery: which profile dependencies belong to the main package's repository and hold
 * a different package directory. These cases only touch a temporary profile directory.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';

import { planSatellites, publicSatellites } from '../src/satellites.js';
import { parseGitSource } from '../src/spec.js';
import { TMP_ROOT } from './fixtures/make-repo.mjs';

const SHA = 'a'.repeat(40);
const XP_SHA = 'b'.repeat(40);

let root;

async function profileOf(dependencies, { commits = {}, versions = {}, manifest = true } = {}) {
  const dir = await mkdtemp(path.join(root, 'profile-'));
  if (manifest) {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-profile', private: true, dependencies }, null, 2), 'utf8');
  }
  await mkdir(path.join(dir, 'node_modules'), { recursive: true });
  const hoistedLocations = {};
  for (const [name, commit] of Object.entries(commits)) {
    hoistedLocations[name + '@https://codeload.github.com/owner/repo/tar.gz/' + commit + '#path:/components/xp'] = ['node_modules/' + name];
  }
  await writeFile(path.join(dir, 'node_modules', '.modules.yaml'), JSON.stringify({ hoistedLocations }), 'utf8');
  for (const [name, version] of Object.entries(versions)) {
    const at = path.join(dir, 'node_modules', ...name.split('/'));
    await mkdir(at, { recursive: true });
    await writeFile(path.join(at, 'package.json'), JSON.stringify({ name, version }), 'utf8');
  }
  return dir;
}

before(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  root = await mkdtemp(path.join(TMP_ROOT, 'satellites-'));
});

after(async () => { await rm(root, { recursive: true, force: true }); });

test('同仓库不同目录的子包被发现，并带上已装版本与提交', async () => {
  const dir = await profileOf({
    'dsh-chime': 'github:owner/repo#' + SHA,
    'dsh-chime-xp': 'github:owner/repo#playground&path:/components/xp',
    'dsh-other': 'github:owner/other#' + SHA,
    'some-registry': '1.2.3',
  }, { commits: { 'dsh-chime-xp': XP_SHA }, versions: { 'dsh-chime-xp': '0.7.1' } });
  const plan = planSatellites(dir, 'dsh-chime', parseGitSource('github:owner/repo#' + SHA));
  assert.equal(plan.warning, null);
  assert.deepEqual(plan.satellites.map(item => item.name), ['dsh-chime-xp'], '只收同仓库、带 path: 的其他依赖');
  const [satellite] = plan.satellites;
  assert.equal(satellite.subdir, 'components/xp');
  assert.equal(satellite.version, '0.7.1');
  assert.equal(satellite.installedCommit, XP_SHA);
  const shown = publicSatellites(plan.satellites);
  assert.equal(Object.hasOwn(shown[0], '__source'), false, '内部字段不能离开进程');
});

test('只有主包时计划为空，同一目录的重复声明不会被当成子包', async () => {
  const dir = await profileOf({
    'dsh-main': 'github:owner/repo#' + SHA + '&path:/components/main',
    'dsh-main-duplicate': 'github:owner/repo#' + SHA + '&path:/components/main',
  });
  const plan = planSatellites(dir, 'dsh-main', parseGitSource('github:owner/repo#' + SHA + '&path:/components/main'));
  assert.deepEqual(plan.satellites, [], '同目录是重复声明，不属于同仓库子包');
  const onlyMain = await profileOf({ 'dsh-main': 'github:owner/repo#' + SHA });
  assert.deepEqual(planSatellites(onlyMain, 'dsh-main', parseGitSource('github:owner/repo#' + SHA)).satellites, []);
});


test('git+file 形式的模块键也能读出已装提交', async () => {
  const dir = await profileOf({
    'dsh-main': 'git+file:///repo#' + SHA,
    'dsh-xp': 'git+file:///repo#' + XP_SHA + '&path:sub',
  });
  await writeFile(path.join(dir, 'node_modules', '.modules.yaml'), JSON.stringify({ hoistedLocations: {
    ['dsh-main@git+file:///repo#' + SHA]: ['node_modules/dsh-main'],
    ['dsh-xp@git+file:///repo#' + XP_SHA + '&path:sub']: ['node_modules/dsh-xp'],
  } }), 'utf8');
  const plan = planSatellites(dir, 'dsh-main', parseGitSource('git+file:///repo#' + SHA));
  assert.equal(plan.satellites[0].installedCommit, XP_SHA, '提交后面跟着 &path: 时也要读得出来');
});

test('profile 清单读不出来时给出 warning，而不是假装没有子包', async () => {
  const dir = await profileOf({}, { manifest: false });
  const plan = planSatellites(dir, 'dsh-main', parseGitSource('github:owner/repo#' + SHA));
  assert.deepEqual(plan.satellites, []);
  assert.match(String(plan.warning), /manifest/, '读不出清单要说明原因');
});

test('子包缺失时版本为 null，主包自己的目录不算子包', async () => {
  const dir = await profileOf({
    'dsh-chime': 'github:owner/repo#' + SHA,
    'dsh-chime-xp': 'github:owner/repo#' + SHA + '&path:/components/xp',
  });
  const plan = planSatellites(dir, 'dsh-chime', parseGitSource('github:owner/repo#' + SHA));
  assert.equal(plan.satellites.length, 1);
  assert.equal(plan.satellites[0].version, null, 'node_modules 里没有这个包时版本为空');
});
