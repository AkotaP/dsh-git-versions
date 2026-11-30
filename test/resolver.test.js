import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { mkdir, writeFile } from 'node:fs/promises';

import { GitError, RepositoryCache } from '../src/repository.js';
import { VersionResolver } from '../src/versions.js';
import {
  assertGitAvailable, cleanupFixtures, makeFixtures, sourceOf,
} from './fixtures/make-repo.mjs';

/** 夹具、裸仓库缓存与解析器在一个文件里共享：before 造好，after 清掉 test/.tmp。 */
const state = {};
const RUNTIME = '0.2.3-alpha.2';

function posix(target) {
  return target.split(path.sep).join('/');
}

before(async () => {
  assertGitAvailable();
  state.fixture = await makeFixtures();
  state.repository = new RepositoryCache({ dir: state.fixture.cacheDir, timeoutMs: 30000 });
  // 给 lsRemote 计数，用来证明重复调用真的命中缓存，而不是又摸了一次远端。
  state.lsRemoteCalls = 0;
  const original = state.repository.lsRemote.bind(state.repository);
  state.repository.lsRemote = async (...args) => {
    state.lsRemoteCalls += 1;
    return original(...args);
  };
  state.resolver = new VersionResolver({
    repository: state.repository,
    runtimeVersion: RUNTIME,
    config: { timeoutMs: 30000, indexTtlMs: 600000 },
  });
});

after(async () => {
  await cleanupFixtures(state.fixture);
});

test('正常仓库：版本降序、commit 与 manifestVersion 对得上，tag 不一致被标出', async () => {
  const repo = state.fixture.repos.releases;
  const list = await state.resolver.list(sourceOf(repo));

  assert.equal(list.failure, null);
  assert.equal(list.hasTags, true);
  assert.equal(list.subdir, null);
  assert.equal(list.url, repo.path);

  // 清单版本决定显示的值：v9.9.9 指向的清单写着 9.9.8，所以列表里出现的是 9.9.8
  assert.deepEqual(list.versions.map(row => row.version), ['9.9.8', '0.10.0', '0.9.1', '0.9.0']);
  assert.deepEqual(list.versions.map(row => row.channel), ['stable', 'stable', 'stable', 'stable']);
  assert.deepEqual(list.versions.map(row => row.ref), ['v9.9.9', 'v0.10.0', 'v0.9.1', 'v0.9.0']);
  // commit 必须是夹具里那个提交，不能被 annotated tag 对象自己的 sha 顶替
  assert.deepEqual(
    list.versions.map(row => row.commit),
    ['9.9.8', '0.10.0', '0.9.1', '0.9.0'].map(version => repo.versionCommits[version]),
  );
  assert.deepEqual(list.versions.map(row => row.manifestVersion), ['9.9.8', '0.10.0', '0.9.1', '0.9.0']);
  assert.deepEqual(
    list.versions.map(row => row.tagMismatch),
    [true, false, false, false],
    '只有 v9.9.9 的 tag 名与清单版本不一致',
  );

  // 夹具的提交日期随序号递增，降序列表里的 publishedAt 必须严格递减
  const dates = list.versions.map(row => row.publishedAt);
  for (let index = 1; index < dates.length; index += 1) {
    assert.ok(dates[index] < dates[index - 1], 'publishedAt 应随版本降序递减');
  }
});

test('构建脚本与兼容性来自该 commit 的清单，installed 按 commit 标记', async () => {
  const repo = state.fixture.repos.releases;
  const list = await state.resolver.list(sourceOf(repo), { installedCommit: repo.versionCommits['0.9.1'] });

  const guarded = list.versions.find(row => row.version === '0.9.1');
  assert.equal(guarded.hasBuildScript, true, 'postinstall 要被标出来，切换前得让主人批准');
  assert.equal(guarded.compatibility.compatible, false, 'engines.dsh >=99.0.0 与当前宿主不兼容');
  assert.equal(guarded.compatibility.unknown, false);
  assert.deepEqual(guarded.compatibility.requirements, { 'engines.dsh': '>=99.0.0' });
  assert.equal(guarded.compatibility.runtimeVersion, RUNTIME);

  // 0.10.0 只有 build（不是安装期脚本），也没有 engines.dsh
  const plain = list.versions.find(row => row.version === '0.10.0');
  assert.equal(plain.hasBuildScript, false);
  assert.equal(plain.compatibility.compatible, true);
  assert.equal(plain.compatibility.unknown, false);

  assert.deepEqual(
    list.versions.filter(row => row.installed).map(row => row.version),
    ['0.9.1'],
    '只有命中的 commit 算已安装',
  );
  assert.equal(list.installedCommit, repo.versionCommits['0.9.1']);
});

test('默认不列预发布，includePrerelease 打开后才出现', async () => {
  const repo = state.fixture.repos.releases;
  const source = sourceOf(repo);

  const stable = await state.resolver.list(source);
  assert.equal(stable.versions.some(row => row.channel === 'prerelease'), false);
  assert.equal(stable.versions.some(row => row.version === '0.11.0-rc.1'), false);

  const all = await state.resolver.list(source, { includePrerelease: true });
  assert.deepEqual(all.versions.map(row => row.version), ['9.9.8', '0.11.0-rc.1', '0.10.0', '0.9.1', '0.9.0']);
  const rc = all.versions.find(row => row.version === '0.11.0-rc.1');
  assert.equal(rc.channel, 'prerelease');
  assert.equal(rc.ref, 'v0.11.0-rc.1');
  assert.equal(rc.commit, repo.versionCommits['0.11.0-rc.1'], 'annotated tag 也要落到 commit 上');
  assert.equal(rc.tagMismatch, false);

  // 两种偏好各有一条缓存，默认列表不会被预发布选项污染
  assert.equal((await state.resolver.list(source)).versions.length, 4);
});

test('没有 tag 的仓库退化成分支列表，channel 为 branch', async () => {
  const repo = state.fixture.repos.noTags;
  const list = await state.resolver.list(sourceOf(repo));

  assert.equal(list.failure, null);
  assert.equal(list.hasTags, false);
  assert.deepEqual(list.versions.map(row => row.version), ['0.0.3', '0.0.2', '0.0.1']);
  assert.deepEqual(list.versions.map(row => row.channel), ['branch', 'branch', 'branch']);
  assert.deepEqual(list.versions.map(row => row.ref), [undefined, undefined, undefined], '分支提交没有 tag 名');
  assert.deepEqual(
    list.versions.map(row => row.commit),
    ['0.0.3', '0.0.2', '0.0.1'].map(version => repo.versionCommits[version]),
  );
  assert.deepEqual(list.versions.map(row => row.manifestVersion), ['0.0.3', '0.0.2', '0.0.1']);
  for (const row of list.versions) {
    assert.equal(typeof row.publishedAt, 'number', '分支提交要带 commit 日期');
  }
});

test('分支退化跟随远端默认分支，而不是写死 main', async () => {
  const repo = state.fixture.repos.trunkDefault;
  const list = await state.resolver.list(sourceOf(repo));

  assert.equal(list.failure, null);
  assert.equal(list.hasTags, false);
  assert.deepEqual(list.versions.map(row => row.version), ['2.1.0', '2.0.0'], '默认分支是 trunk 时也要读到版本');
  assert.deepEqual(list.versions.map(row => row.channel), ['branch', 'branch']);
});

test('monorepo：subdir 决定读哪个 package.json', async () => {
  const repo = state.fixture.repos.monorepo;
  const list = await state.resolver.list(sourceOf(repo, { subdir: repo.subdir }));

  assert.equal(list.subdir, 'packages/alpha');
  assert.equal(list.versions.length, 1);
  const row = list.versions[0];
  assert.equal(row.version, '1.2.3');
  assert.equal(row.manifestVersion, '1.2.3');
  assert.equal(row.commit, repo.versionCommits['1.2.3']);
  assert.equal(row.tagMismatch, false);
  assert.equal(row.compatibility.unknown, false);

  // 读不到清单时版本退回 tag 名，兼容性标未知（不能当成不兼容）
  const unreadable = await state.resolver.list(sourceOf(repo, { subdir: 'packages/beta' }));
  assert.equal(unreadable.versions.length, 1);
  assert.equal(unreadable.versions[0].version, '1.2.3');
  assert.equal(unreadable.versions[0].manifestVersion, undefined);
  assert.deepEqual(unreadable.versions[0].compatibility, {
    compatible: true, unknown: true, runtimeVersion: RUNTIME, requirements: {},
  });
});

test('不存在的来源返回 failure 而不是抛异常', async () => {
  const missing = posix(path.join(state.fixture.root, 'repos', 'does-not-exist'));
  const list = await state.resolver.list(sourceOf({ name: 'missing', path: missing }));

  assert.notEqual(list.failure, null, '必须给出 failure');
  assert.ok(['network', 'denied'].includes(list.failure.kind), '本地路径不存在与权限拒绝都归到这两类');
  assert.equal(typeof list.failure.message, 'string');
  assert.ok(list.failure.message.length > 0);
  assert.deepEqual(list.versions, []);
  assert.equal(list.hasTags, false);
  assert.equal(list.subdir, null);
});

test('maxVersions 截断时 omitted 报告还剩多少', async () => {
  const repository = new RepositoryCache({ dir: path.join(state.fixture.root, 'cache-max'), timeoutMs: 30000 });
  const resolver = new VersionResolver({
    repository,
    runtimeVersion: RUNTIME,
    config: { timeoutMs: 30000, maxVersions: 2 },
  });
  const list = await resolver.list(sourceOf(state.fixture.repos.releases));

  assert.deepEqual(list.versions.map(row => row.version), ['9.9.8', '0.10.0'], '只取最高的两个稳定版本');
  assert.equal(list.omitted, 2, '四个稳定 tag 里还有两个没列出来');
});

test('重复调用命中缓存：同一个仓库只 ls-remote 一次', async () => {
  await state.resolver.clear();
  const source = sourceOf(state.fixture.repos.releases);
  const base = state.lsRemoteCalls;

  const first = await state.resolver.list(source);
  assert.equal(state.lsRemoteCalls, base + 1, '第一次必须进远端');

  const second = await state.resolver.list(source);
  assert.equal(state.lsRemoteCalls, base + 1, '第二次必须命中缓存');
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.deepEqual(second.versions.map(row => row.version), first.versions.map(row => row.version));

  // 预发布偏好只是另一条列表缓存，refs 仍然复用
  await state.resolver.list(source, { includePrerelease: true });
  assert.equal(state.lsRemoteCalls, base + 1, '换预发布偏好不该重新读 refs');

  assert.equal(
    await state.resolver.resolveCommit(source, { version: '0.9.0' }),
    state.fixture.repos.releases.versionCommits['0.9.0'],
    'resolveCommit 要能从缓存里拿到 commit',
  );
  assert.equal(state.lsRemoteCalls, base + 1);

  // 缓存里没有该版本时才刷新一次
  assert.equal(await state.resolver.resolveCommit(source, { version: '7.7.7' }), undefined);
  assert.equal(state.lsRemoteCalls, base + 2, '找不到版本时才重新读远端');

  // clear() 之后必须重新读远端
  await state.resolver.clear();
  await state.resolver.list(source);
  assert.equal(state.lsRemoteCalls, base + 3);
});

test('缓存维护：统计占用与仓库数，清理后归零', async () => {
  const dir = path.join(state.fixture.root, 'cache-maintenance');
  const repository = new RepositoryCache({ dir, timeoutMs: 5000, maxBytes: 2 * 1024 * 1024 });
  await mkdir(path.join(dir, 'one'), { recursive: true });
  await writeFile(path.join(dir, 'one', 'HEAD'), Buffer.alloc(1500));
  await mkdir(path.join(dir, 'two'), { recursive: true });
  await writeFile(path.join(dir, 'two', 'HEAD'), Buffer.alloc(2500));

  const stats = await repository.stats();
  assert.equal(stats.dir, dir);
  assert.equal(stats.repositories, 2);
  assert.equal(stats.bytes, 4000);
  assert.equal(stats.maxBytes, 2 * 1024 * 1024);

  await repository.clear();
  const cleared = await repository.stats();
  assert.equal(cleared.repositories, 0);
  assert.equal(cleared.bytes, 0);
});

test('版本列表落盘：同一个缓存目录里的新解析器不重新读远端', async () => {
  const source = sourceOf(state.fixture.repos.releases);
  const first = new RepositoryCache({ dir: path.join(state.fixture.root, 'cache-persist'), timeoutMs: 30000 });
  let firstCalls = 0;
  const probeFirst = first.lsRemote.bind(first);
  first.lsRemote = async (...args) => { firstCalls += 1; return probeFirst(...args); };
  const resolverA = new VersionResolver({
    repository: first, runtimeVersion: RUNTIME, config: { timeoutMs: 30000, indexTtlMs: 600000 },
  });
  const listA = await resolverA.list(source);
  assert.equal(firstCalls, 1);

  const second = new RepositoryCache({ dir: path.join(state.fixture.root, 'cache-persist'), timeoutMs: 30000 });
  let secondCalls = 0;
  const probeSecond = second.lsRemote.bind(second);
  second.lsRemote = async (...args) => { secondCalls += 1; return probeSecond(...args); };
  const resolverB = new VersionResolver({
    repository: second, runtimeVersion: RUNTIME, config: { timeoutMs: 30000, indexTtlMs: 600000 },
  });
  const listB = await resolverB.list(source);
  assert.equal(secondCalls, 0, '重启后的宿主应直接复用 lists.json');
  assert.deepEqual(listB.versions.map(row => row.commit), listA.versions.map(row => row.commit));

  await resolverB.clear();
  await resolverB.list(source);
  assert.equal(secondCalls, 1, '清理之后必须重新读远端');
});

test('分支读取失败会作为 failure 报出来，而不是假装没有版本', async () => {
  const repository = new RepositoryCache({ dir: path.join(state.fixture.root, 'cache-branch-fail'), timeoutMs: 30000 });
  const original = repository.recentCommits.bind(repository);
  repository.recentCommits = async (source, ref, limit, options) => {
    if (ref === 'refs/heads/main') throw new GitError('network', 'simulated branch failure');
    return original(source, ref, limit, options);
  };
  const resolver = new VersionResolver({
    repository, runtimeVersion: RUNTIME, config: { timeoutMs: 30000 },
  });
  const list = await resolver.list(sourceOf(state.fixture.repos.noTags));
  assert.equal(list.failure?.kind, 'network');
  assert.match(list.failure.message, /simulated branch failure/);
  assert.deepEqual(list.versions, []);
});

test('显式分支的列表按分支缓存，换已装 commit 不重读', async () => {
  const dir = path.join(state.fixture.root, 'cache-branch-key');
  const repository = new RepositoryCache({ dir, timeoutMs: 30000 });
  let calls = 0;
  const probe = repository.lsRemote.bind(repository);
  repository.lsRemote = async (...args) => { calls += 1; return probe(...args); };
  const resolver = new VersionResolver({
    repository, runtimeVersion: RUNTIME, config: { timeoutMs: 30000, indexTtlMs: 600000 },
  });
  const source = sourceOf(state.fixture.repos.sideBranch);
  const first = await resolver.list(source, { branch: 'playground' });
  assert.equal(calls, 1);
  const again = await resolver.list(source, { branch: 'playground', installedCommit: 'a'.repeat(40) });
  assert.equal(calls, 1, '同一分支换已装 commit 不应重新读远端');
  assert.deepEqual(again.versions.map(row => row.commit), first.versions.map(row => row.commit));
  // 换分支读的是另一条（ls-remote 的 refs 仍可复用，所以只断言内容）
  const main = await resolver.list(source, { branch: 'main' });
  assert.ok(main.versions.every(row => row.branch === 'main'));
  assert.equal(main.versions.some(row => row.version === '1.2.1-playground.2'), false, '别的分支独有的版本不该出现');
});

test('cached 返回上一次的列表（可跨进程），供页面先画出来', async () => {
  const dir = path.join(state.fixture.root, 'cache-stale');
  const source = sourceOf(state.fixture.repos.releases);
  const resolverA = new VersionResolver({
    repository: new RepositoryCache({ dir, timeoutMs: 30000 }),
    runtimeVersion: RUNTIME, config: { timeoutMs: 30000 },
  });
  assert.equal(await resolverA.cached(source, {}), undefined, '没读过之前没有可画的东西');
  const list = await resolverA.list(source);
  const painted = await resolverA.cached(source, {});
  assert.deepEqual(painted.versions.map(row => row.version), list.versions.map(row => row.version));

  // 模拟重启：内存为空，indexTtlMs 为 0 也照样从 lists.json 取回。
  const resolverB = new VersionResolver({
    repository: new RepositoryCache({ dir, timeoutMs: 30000 }),
    runtimeVersion: RUNTIME, config: { timeoutMs: 30000, indexTtlMs: 0 },
  });
  const stale = await resolverB.cached(source, {});
  assert.deepEqual(stale.versions.map(row => row.version), list.versions.map(row => row.version));
});

test('rowForCommit 直接按 commit 读出一行，供列表已不含该提交的切换使用', async () => {
  const repo = state.fixture.repos.sideBranch;
  const shared = repo.sameVersion;
  const row = await state.resolver.rowForCommit(sourceOf(repo), shared.older);
  assert.equal(row.commit, shared.older);
  assert.equal(row.version, shared.version);
  assert.equal(row.channel, 'branch');
  assert.equal(row.ref, undefined);
  assert.equal(await state.resolver.rowForCommit(sourceOf(repo), 'abc123'), undefined, '不是完整 commit 就不猜');
});

test('verifyManifests: false 时不读 package.json，版本退回 tag 名', async () => {
  const repository = new RepositoryCache({ dir: path.join(state.fixture.root, 'cache-no-verify'), timeoutMs: 30000 });
  const resolver = new VersionResolver({
    repository,
    runtimeVersion: RUNTIME,
    config: { timeoutMs: 30000, verifyManifests: false },
  });
  const list = await resolver.list(sourceOf(state.fixture.repos.monorepo));

  assert.equal(list.versions.length, 1);
  const row = list.versions[0];
  assert.equal(row.version, '1.2.3', '没有清单时 tag 名就是版本');
  assert.equal(row.manifestVersion, undefined);
  assert.equal(row.compatibility.unknown, true, '没读清单就判不了兼容性');
  assert.equal(row.hasBuildScript, false);
  assert.equal(typeof row.publishedAt, 'number', 'commit 仍然取了，日期照常给');
});

test('规格点名的分支只读这一条，默认分支只在没有跟随时兜底', async () => {
  const repo = state.fixture.repos.sideBranch;
  const plain = await state.resolver.list(sourceOf(repo));
  assert.deepEqual(plain.branches, ['main'], '没有 ref 时只走默认分支');
  assert.equal(plain.defaultBranch, 'main');
  assert.deepEqual(plain.versions.map(row => row.version), ['1.1.0', '1.0.0']);
  assert.deepEqual(plain.versions.map(row => row.branch), ['main', 'main']);

  const named = await state.resolver.list(sourceOf(repo, { ref: 'playground' }));
  assert.deepEqual(named.branches, ['playground'], '点名的分支只读这一条，默认分支不再混进来');
  assert.ok(named.versions.some(row => row.version === '1.2.1-playground.2'), '侧分支的版本要出现在列表里');
  const row = named.versions.find(candidate => candidate.version === '1.2.1-playground.2');
  assert.equal(row.branch, 'playground');
  assert.equal(row.channel, 'branch');
  assert.equal(row.ref, undefined, 'ref 只留给 tag 名，分支名走 branch 字段');
});

test('已装 commit 正好是某分支尖端时，该分支也被列出并标记已装', async () => {
  const repo = state.fixture.repos.sideBranch;
  const tip = repo.sameVersion.newer;
  const list = await state.resolver.list(sourceOf(repo), { installedCommit: tip });
  assert.deepEqual(list.branches, ['playground'], '尖端所在的分支就是自动跟随的那条');
  assert.deepEqual(list.versions.filter(row => row.installed).map(row => row.version), ['1.2.1-playground.2']);
});

test('同一版本有多个提交时，列表指向实际装着的那个 commit', async () => {
  const repo = state.fixture.repos.sideBranch;
  const shared = repo.sameVersion;
  const list = await state.resolver.list(sourceOf(repo, { ref: 'playground' }), { installedCommit: shared.older });
  const row = list.versions.find(candidate => candidate.version === shared.version);
  assert.equal(row.commit, shared.older, '已装 commit 属于这个版本时要显示它，而不是较新的同版本提交');
  assert.equal(row.installed, true);

  const plain = await state.resolver.list(sourceOf(repo, { ref: 'playground' }));
  assert.equal(plain.versions.find(candidate => candidate.version === shared.version).commit, shared.newer, '没有已装事实时保留较新的提交');
});

test('显式分支：切到 main 之后仍能读回 playground', async () => {
  const repo = state.fixture.repos.sideBranch;
  const source = sourceOf(repo);
  // 模拟切换把自己钉在 main：规格里没有 ref，记住的分支是 main。
  await state.resolver.rememberBranch(source, 'main');
  const auto = await state.resolver.list(source);
  assert.deepEqual(auto.branches, ['main']);
  assert.equal(auto.requestedBranch, null);

  const named = await state.resolver.list(source, { branch: 'playground' });
  assert.deepEqual(named.branches, ['playground'], '显式分支只读这一条');
  assert.equal(named.requestedBranch, 'playground');
  assert.deepEqual(named.heads, ['main', 'playground'], '默认分支排在最前，界面据此列出全部选择');
  assert.ok(named.versions.every(row => row.channel === 'branch' && row.branch === 'playground'));
  assert.ok(named.versions.some(row => row.version === '1.2.1-playground.2'));

  const missing = await state.resolver.list(source, { branch: 'no-such-branch' });
  assert.deepEqual(missing.branches, ['main'], '不存在的分支退回自动计划');
  assert.equal(missing.requestedBranch, null);
});

test('切换记住的分支提示让固定后的下一次列表仍跟着那条分支', async () => {
  const repo = state.fixture.repos.sideBranch;
  const source = sourceOf(repo);
  await state.resolver.rememberBranch(source, 'playground');
  const list = await state.resolver.list(source);
  assert.deepEqual(list.branches, ['playground'], '规格已经固定后仍能回到原分支');
  assert.equal(list.versions.some(row => row.version === '1.2.1-playground.2'), true);
});
