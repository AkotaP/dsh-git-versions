import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalOrigin, isSemverTag, parseGitSource, pinnedSpec, sameOrigin, sameRepository, shortSha, stripUserInfo,
} from '../src/spec.js';
import {
  collapseVersions, compareSemver, compatibilityOf, hasBuildScript, parseLsRemote,
  rangeIsReadable, satisfiesRange,
} from '../src/versions.js';
import { gitEnv } from '../src/git.js';
import { explorerTarget } from '../src/repository.js';

// 这些用例只碰纯函数：不启动 git，也不读写磁盘，因此跑得越快越好、越不依赖环境越好。

test('parseGitSource 把 github/gitlab/bitbucket/gist 简写还原成 https 地址', () => {
  const hosts = {
    github: 'github.com',
    gitlab: 'gitlab.com',
    bitbucket: 'bitbucket.org',
    gist: 'gist.github.com',
  };
  for (const [shorthand, host] of Object.entries(hosts)) {
    const source = parseGitSource(shorthand + ':owner/repo');
    assert.notEqual(source, undefined, shorthand + ' 简写应当能解析');
    assert.equal(source.transport, 'https');
    assert.equal(source.url, 'https://' + host + '/owner/repo.git');
    assert.equal(source.sshUrl, 'ssh://git@' + host + '/owner/repo.git', 'https 被拒时要用 ssh 再试一次');
    assert.equal(source.origin, host + '/owner/repo', 'origin 跨传输稳定，是缓存与去重的键');
    assert.equal(source.subdir, undefined);
    assert.equal(source.pinned, undefined);
  }
  // 尾部的 .git 与斜杠要归一化，否则同一个仓库会被当成两个来源
  assert.equal(parseGitSource('github:owner/repo.git/').url, 'https://github.com/owner/repo.git');
});

test('parseGitSource 对缺少仓库路径的简写返回 undefined', () => {
  assert.equal(parseGitSource('github:'), undefined);
  assert.equal(parseGitSource('github:/'), undefined);
  assert.equal(parseGitSource('github:.git'), undefined);
});

test('parseGitSource 剥掉 https 地址里的凭据', () => {
  const source = parseGitSource('https://user:token@github.com/owner/repo.git');
  assert.equal(source.url, 'https://github.com/owner/repo.git');
  assert.equal(source.spec, 'https://github.com/owner/repo.git', 'spec 里不能残留账号密码');
  assert.equal(source.origin, 'github.com/owner/repo');
  // git+ 只说明这是 Git 依赖，不该进 URL
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git').url, 'https://github.com/owner/repo.git');
});

test('parseGitSource 读 scp 形态的 ssh 地址', () => {
  const source = parseGitSource('git@github.com:owner/repo.git');
  assert.equal(source.transport, 'ssh');
  assert.equal(source.url, 'ssh://git@github.com/owner/repo.git');
  assert.equal(source.sshUrl, undefined, 'ssh 来源没有第二条候选地址');
  assert.equal(source.origin, 'github.com/owner/repo');
});

test('parseGitSource 读 ssh:// 形式的地址', () => {
  const source = parseGitSource('ssh://alice@host.example.com:2222/team/repo.git');
  assert.equal(source.transport, 'ssh');
  assert.equal(source.origin, 'host.example.com:2222/team/repo');
  assert.equal(source.sshUrl, undefined);
  assert.equal(source.url.startsWith('ssh://'), true);
  assert.equal(source.url.endsWith('host.example.com:2222/team/repo.git'), true);
});

test('parseGitSource 在 ssh: 地址里保留用户名', () => {
  assert.equal(parseGitSource('git+ssh://git@github.com/o/r.git').url, 'ssh://git@github.com/o/r.git');
  assert.equal(parseGitSource('ssh://alice@host.example.com/t/r.git').url, 'ssh://alice@host.example.com/t/r.git');
});

test('parseGitSource 把 file: 地址当作合法的本地来源', () => {
  const source = parseGitSource('file:///E:/Data/repo');
  assert.equal(source.transport, 'file');
  assert.equal(source.url, 'file:///E:/Data/repo', 'file: 来源原样交给 git，不做二次拼接');
  assert.equal(source.sshUrl, undefined);
  assert.equal(source.origin, 'file:///e:/data/repo', 'origin 统一小写，Windows 路径大小写不该拆出两个缓存键');
  const nested = parseGitSource('git+file:///tmp/repo#path:packages/a');
  assert.equal(nested.url, 'file:///tmp/repo');
  assert.equal(nested.subdir, 'packages/a');
});

test('parseGitSource 对非 Git 安装规格返回 undefined', () => {
  const values = ['^1.2.3', 'latest', 'npm:pkg', 'ftp://host/o/r.git', 'git://host/o/r.git', 'E:/local/repo', '', '   '];
  for (const value of values) {
    assert.equal(parseGitSource(value), undefined, value + ' 不该被当成 Git 来源');
  }
  assert.equal(parseGitSource(undefined), undefined);
  assert.equal(parseGitSource(42), undefined);
});

test('parseGitSource 读出 pinned commit 与 path: 子目录', () => {
  const sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
  const full = parseGitSource('git+https://github.com/owner/repo.git#' + sha + '&path:apps/web');
  assert.equal(full.pinned, sha.toLowerCase(), 'commit 统一小写，比较时不受大小写影响');
  assert.equal(full.subdir, 'apps/web');
  // pnpm 只认一个 commit：写两个等于没固定
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#' + sha + '&' + 'b'.repeat(40)).pinned, undefined);
  // 短 sha 不是 commit，宁可当没钉
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#abc123').pinned, undefined);
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#path:/pkg/').subdir, 'pkg');
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#path:').subdir, undefined);
  // 非 commit 的 fragment 是 pnpm 装的那条分支或 tag：版本列表要跟着读，而不是只看默认分支
  assert.equal(parseGitSource('github:owner/repo#playground').ref, 'playground');
  assert.equal(parseGitSource('github:owner/repo#playground').pinned, undefined);
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#semver:^1.0.0').ref, undefined, 'semver 范围不是分支');
  assert.equal(parseGitSource('git+https://github.com/owner/repo.git#' + sha).ref, undefined, '固定 commit 时不猜分支');
});


test('canonicalOrigin 把同一仓库的不同写法归一到同一个值', () => {
  const forms = [
    'github:owner/repo',
    'git+https://github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
    'https://www.github.com/owner/repo.git',
    'https://codeload.github.com/owner/repo/tar.gz/' + 'a'.repeat(40),
  ];
  const values = forms.map(form => canonicalOrigin(parseGitSource(form)));
  for (const value of values) assert.equal(value, 'github.com/owner/repo', '每种写法都应归一到 github.com/owner/repo');
  assert.notEqual(
    canonicalOrigin(parseGitSource('github:owner/repo')),
    canonicalOrigin(parseGitSource('github:other/repo')),
    '不同 owner 不能相等',
  );
});

test('sameRepository 忽略目录与大小写，sameOrigin 仍然按目录区分', () => {
  const main = parseGitSource('github:AkotaP/dsh-chime#6e6eebf');
  const xp = parseGitSource('github:AkotaP/dsh-chime#playground&path:/components/xp');
  assert.equal(sameRepository(main, xp), true, '同一仓库的不同目录属于同一组');
  assert.equal(sameRepository(main, parseGitSource('git+https://github.com/AKOTAP/DSH-CHIME.git')), true, '大小写不影响仓库判定');
  assert.equal(sameRepository(main, parseGitSource('github:AkotaP/dsh-chime#path:/components/xp')), true);
  assert.equal(sameOrigin(main, xp), false, 'sameOrigin 表示同一个包目录，不能拿来判组');
  const tarball = parseGitSource('https://codeload.github.com/AkotaP/dsh-chime/tar.gz/' + 'b'.repeat(40));
  assert.equal(sameRepository(main, tarball), true, 'codeload tarball 是同一个仓库');
});

test('pinnedSpec 不会给 codeload tarball 拼出无效地址', () => {
  const sha = 'c'.repeat(40);
  const source = parseGitSource('https://codeload.github.com/AkotaP/dsh-chime/tar.gz/' + 'd'.repeat(40) + '#path:/components/xp');
  assert.equal(
    pinnedSpec(source, sha),
    'github:AkotaP/dsh-chime#' + sha + '&path:components/xp',
    'tarball 来源要改写成 GitHub 简写，不能拼成 .../tar.gz/<sha>.git',
  );
});

test('pinnedSpec 在原来的地址上追加 commit 与 path:', () => {
  const sha = 'a'.repeat(40);
  assert.equal(
    pinnedSpec(parseGitSource('github:owner/repo'), sha),
    'git+https://github.com/owner/repo.git#' + sha,
  );
  assert.equal(
    pinnedSpec(parseGitSource('github:owner/repo#path:packages/console'), sha),
    'git+https://github.com/owner/repo.git#' + sha + '&path:packages/console',
    'subdir 必须跟着保留，否则会装到仓库根',
  );
  assert.equal(
    pinnedSpec(parseGitSource('git@github.com:owner/repo.git'), sha),
    'ssh://git@github.com/owner/repo.git#' + sha,
    'ssh 来源不能再加 git+ 前缀',
  );
});

test('gitEnv 保留代理变量，剥掉 GIT_* 覆盖与无关变量', () => {
  const env = gitEnv({
    PATH: '/usr/bin', HOME: '/home/u',
    HTTPS_PROXY: 'http://127.0.0.1:7890', http_proxy: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,127.0.0.1',
    GIT_DIR: '/tmp/repo', GIT_TERMINAL_PROMPT: '1',
    DEPLOY_TOKEN: 'secret',
  });
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7890', '代理是用户自己的网络设置，必须原样传给 git 子进程');
  assert.equal(env.http_proxy, 'http://127.0.0.1:7890', '小写写法同样保留');
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0', '交互提示仍然关闭');
  assert.equal(env.GIT_DIR, undefined, '调用方给的 GIT_* 覆盖不进 git 子进程');
  assert.equal(env.DEPLOY_TOKEN, undefined, '无关变量不进入 git 子进程');
});

test('explorerTarget 交给资源管理器的是文件 URI，逗号等号转义、非 ASCII 还原', () => {
  const target = explorerTarget('C:\\Users\\me\\a,b=c\\缓存');
  assert.ok(target.startsWith('file:///C:/Users/me/'), target);
  assert.ok(target.includes('a%2Cb%3Dc'), '逗号与等号会被 Explorer 当成字段分隔符');
  assert.ok(target.includes('缓存'), '非 ASCII 必须保持原样，Explorer 不认文件 URI 里的百分号编码');
  assert.equal(target.includes('='), false);
  assert.equal(target.includes(','), false);
});

test('stripUserInfo 只剥 http(s) 的凭据，不动 scp 形态', () => {
  assert.equal(stripUserInfo('git+https://user:pw@host/repo.git'), 'git+https://host/repo.git');
  assert.equal(stripUserInfo('https://host/repo.git'), 'https://host/repo.git');
  assert.equal(stripUserInfo('git@host:repo.git'), 'git@host:repo.git', 'scp 形态里的 git@ 是用户名，不是凭据');
});

test('shortSha 取前七位，空值给空串', () => {
  assert.equal(shortSha('abcdef0123456789'), 'abcdef0');
  assert.equal(shortSha('abc'), 'abc');
  assert.equal(shortSha(''), '');
  assert.equal(shortSha(undefined), '');
});

test('isSemverTag 只认 semver 形式的 tag，并标出预发布', () => {
  assert.deepEqual(isSemverTag('v1.2.3'), { version: '1.2.3', prerelease: false });
  assert.deepEqual(isSemverTag('1.2.3'), { version: '1.2.3', prerelease: false }, '没有 v 前缀也算');
  assert.deepEqual(isSemverTag(' v0.2.3-alpha.2 '), { version: '0.2.3-alpha.2', prerelease: true });
  assert.deepEqual(isSemverTag('v1.2.3+build.5'), { version: '1.2.3+build.5', prerelease: false }, '构建元数据不是预发布');
  for (const name of ['v1.2', 'release-1.2.3', '', 'v1.2.3.4', 'nightly']) {
    assert.equal(isSemverTag(name), undefined, name + ' 不是版本 tag');
  }
});

test('parseLsRemote 拆出 symref、HEAD、peeled tag 与分支', () => {
  const head = 'a'.repeat(40);
  const feature = 'b'.repeat(40);
  const light = 'c'.repeat(40);
  const tagObject = 'd'.repeat(40);
  const peeled = 'e'.repeat(40);
  // 真实输出是 CRLF，annotated tag 会多一行 ^{}
  const text = [
    'ref: refs/heads/main\tHEAD',
    head + '\tHEAD',
    head + '\trefs/heads/main',
    feature + '\trefs/heads/feature/x',
    light + '\trefs/tags/v1.0.0',
    tagObject + '\trefs/tags/v1.1.0',
    peeled + '\trefs/tags/v1.1.0^{}',
  ].join('\r\n');
  const refs = parseLsRemote(text);
  assert.equal(refs.symref, 'main', 'symref 去掉 refs/heads/ 前缀，分支退化要用它当默认分支');
  assert.equal(refs.head, head);
  assert.deepEqual(refs.tags, [
    { name: 'v1.0.0', sha: light },
    { name: 'v1.1.0', sha: peeled },
  ], 'annotated tag 取 peeled 后的 commit，而不是 tag 对象自己的 sha');
  assert.deepEqual(refs.branches, [
    { name: 'main', sha: head },
    { name: 'feature/x', sha: feature },
  ]);
});

test('parseLsRemote 忽略空行与畸形行，空输出给空结果', () => {
  const refs = parseLsRemote('\n' + 'garbage\n' + 'zz\tHEAD\n');
  assert.deepEqual(refs, { head: undefined, symref: undefined, tags: [], branches: [] });
  assert.deepEqual(parseLsRemote(''), { head: undefined, symref: undefined, tags: [], branches: [] });
});

test('compareSemver 按数字比较，预发布小于正式版', () => {
  assert.ok(compareSemver('0.9.1', '0.10.0') < 0, '一位一位按数字比，不是字符串比');
  assert.ok(compareSemver('1.0.0-alpha', '1.0.0') < 0);
  assert.ok(compareSemver('1.0.0-alpha', '1.0.0-alpha.1') < 0);
  assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta') < 0);
  assert.ok(compareSemver('1.0.0-beta.11', '1.0.0-rc.1') < 0);
  assert.ok(compareSemver('1.0.0-1', '1.0.0-alpha') < 0, '数字标识符排在字母标识符前面');
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0, '构建元数据不参与比较');
  assert.equal(compareSemver('2.0.0', '2.0.0'), 0);
});

test('satisfiesRange 的 ^ 与 ~ 划出正确的上界', () => {
  assert.equal(satisfiesRange('0.2.3', '^0.2.3'), true);
  assert.equal(satisfiesRange('0.2.9', '^0.2.3'), true);
  assert.equal(satisfiesRange('0.3.0', '^0.2.3'), false, '0.x 的 ^ 只放开 patch 位');
  assert.equal(satisfiesRange('0.2.2', '^0.2.3'), false);
  assert.equal(satisfiesRange('1.9.9', '^1.2.3'), true);
  assert.equal(satisfiesRange('2.0.0', '^1.2.3'), false);
  assert.equal(satisfiesRange('0.0.1', '^0.0.1'), true);
  assert.equal(satisfiesRange('0.0.2', '^0.0.1'), false);
  assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
  assert.equal(satisfiesRange('1.2.2', '~1.2.3'), false);
});

test('satisfiesRange 支持 >= / < 并列与 || 分支', () => {
  assert.equal(satisfiesRange('0.2.3', '>=0.2.3'), true);
  assert.equal(satisfiesRange('1.0.0', '>=0.2.3'), true);
  assert.equal(satisfiesRange('0.2.2', '>=0.2.3'), false);
  assert.equal(satisfiesRange('0.2.9', '>=0.2.3 <0.3.0'), true, '空格并列是交集');
  assert.equal(satisfiesRange('0.3.0', '>=0.2.3 <0.3.0'), false);
  assert.equal(satisfiesRange('0.3.0', '<0.3.0'), false);
  assert.equal(satisfiesRange('2.9.9', '^1.0.0 || ^2.0.0'), true);
  assert.equal(satisfiesRange('3.0.0', '^1.0.0 || ^2.0.0'), false);
});

test('satisfiesRange 的 hyphen 区间两端都算，局部版本按前缀比', () => {
  assert.equal(satisfiesRange('1.0.0', '1.0.0 - 2.0.0'), true);
  assert.equal(satisfiesRange('2.0.0', '1.0.0 - 2.0.0'), true, 'hyphen 的上界是闭区间');
  assert.equal(satisfiesRange('1.5.0', '1.0.0 - 2.0.0'), true);
  assert.equal(satisfiesRange('0.9.9', '1.0.0 - 2.0.0'), false);
  assert.equal(satisfiesRange('2.0.1', '1.0.0 - 2.0.0'), false);
  assert.equal(satisfiesRange('0.2.3', '=0.2.3'), true);
  assert.equal(satisfiesRange('0.2.4', '=0.2.3'), false);
  assert.equal(satisfiesRange('0.2.9', '0.2'), true, '两段版本表示 0.2.x');
  assert.equal(satisfiesRange('0.3.0', '0.2'), false);
});

test('satisfiesRange 对通配与读不懂的区间放行', () => {
  assert.equal(satisfiesRange('1.2.3', '*'), true);
  assert.equal(satisfiesRange('1.2.3', ''), true);
  assert.equal(satisfiesRange('1.2.3', 'latest'), true);
  // 读不懂的区间返回 true：宁可让用户看到版本，也不假装不兼容
  assert.equal(satisfiesRange('1.2.3', 'file:../local'), true);
  // 预发布参与比较（宿主自己也用 includePrerelease 求值）
  assert.equal(satisfiesRange('0.2.3-alpha.2', '>=0.2.3-alpha.2'), true);
  assert.equal(satisfiesRange('0.2.3-alpha.2', '^0.2.3'), false);
});

test('rangeIsReadable 把无法判读的区间标出来', () => {
  const readable = ['>=0.2.3 <1.0.0', '^1.0.0 || ^2.0.0', '1.0.0 - 2.0.0', '*', '', 'latest'];
  for (const range of readable) {
    assert.equal(rangeIsReadable(range), true, range + ' 应当可判读');
  }
  assert.equal(rangeIsReadable('1.x'), false, 'x 通配不是这套语法的子集');
  assert.equal(rangeIsReadable('file:../dsh'), false);
  assert.equal(rangeIsReadable('workspace:^'), false, 'workspace: 由 compatibilityOf 先展开，不算可判读区间');
});

test('compatibilityOf 用 engines.dsh 单独判定', () => {
  assert.deepEqual(
    compatibilityOf({ engines: { dsh: '>=0.2.3' } }, '0.3.0'),
    { compatible: true, unknown: false, runtimeVersion: '0.3.0', requirements: {} },
  );
  const bad = compatibilityOf({ engines: { dsh: '>=99.0.0' } }, '0.3.0');
  assert.equal(bad.compatible, false);
  assert.equal(bad.unknown, false);
  assert.deepEqual(bad.requirements, { 'engines.dsh': '>=99.0.0' }, '不兼容时带上原始区间，UI 要显示它');
  // 需求不是字符串：判不了，算未知而不是不兼容
  const nonString = compatibilityOf({ engines: { dsh: 42 } }, '0.3.0');
  assert.equal(nonString.compatible, false);
  assert.equal(nonString.unknown, true);
  // 区间读不懂：未知但放行
  const unreadable = compatibilityOf({ engines: { dsh: 'file:../dsh' } }, '0.3.0');
  assert.equal(unreadable.compatible, true);
  assert.equal(unreadable.unknown, true);
});

test('compatibilityOf 在缺少 engines.dsh 时看 @deepseek-ai/dsh* 的对等依赖', () => {
  const result = compatibilityOf({
    peerDependencies: {
      '@deepseek-ai/dsh': '>=0.2.3',
      '@deepseek-ai/dsh-client-ui-x': '^9.0.0',
      react: '>=18',
    },
  }, '0.3.0');
  assert.equal(result.compatible, false);
  assert.deepEqual(result.requirements, { '@deepseek-ai/dsh-client-ui-x': '^9.0.0' }, '只记录 dsh 相关且没满足的那条');
  // workspace: 表示与宿主同版本，直接算满足
  assert.equal(compatibilityOf({ peerDependencies: { '@deepseek-ai/dsh': 'workspace:^' } }, '0.3.0').compatible, true);
  assert.equal(compatibilityOf({ peerDependencies: { '@deepseek-ai/dsh-core': 'workspace:*' } }, '0.3.0').compatible, true);
  // engines.dsh 存在时 peer 不再参与
  const enginesWins = compatibilityOf({ engines: { dsh: '*' }, peerDependencies: { '@deepseek-ai/dsh-x': '^9.0.0' } }, '0.3.0');
  assert.equal(enginesWins.compatible, true);
  assert.deepEqual(enginesWins.requirements, {});
});

test('compatibilityOf 把非字符串的 peer 需求标成未知，空清单视为兼容', () => {
  const odd = compatibilityOf({ peerDependencies: { '@deepseek-ai/dsh': 42 } }, '0.3.0');
  assert.equal(odd.compatible, false);
  assert.equal(odd.unknown, true);
  assert.deepEqual(odd.requirements, { '@deepseek-ai/dsh': '42' });
  assert.deepEqual(
    compatibilityOf({}, '0.3.0'),
    { compatible: true, unknown: false, runtimeVersion: '0.3.0', requirements: {} },
  );
  assert.deepEqual(
    compatibilityOf({ engines: { node: '>=20' } }, '0.3.0'),
    { compatible: true, unknown: false, runtimeVersion: '0.3.0', requirements: {} },
    'engines 里只有 node 时不参与 DSH 兼容判定',
  );
});

test('collapseVersions 同版本只留 publishedAt 最新的那条', () => {
  const entries = [
    { version: '1.0.0', commit: 'a', publishedAt: 100 },
    { version: '1.0.0', commit: 'b', publishedAt: 200 },
    { version: '1.0.1', commit: 'c', publishedAt: 150 },
  ];
  assert.deepEqual(collapseVersions(entries), [
    { version: '1.0.0', commit: 'b', publishedAt: 200 },
    { version: '1.0.1', commit: 'c', publishedAt: 150 },
  ]);
  assert.equal(entries.length, 3, '输入数组不能被改写');
  // 没有日期的视为最旧；日期相同保留先出现的，结果必须可重复
  assert.equal(collapseVersions([{ version: '1.0.0', commit: 'a' }, { version: '1.0.0', commit: 'b', publishedAt: 1 }])[0].commit, 'b');
  assert.equal(collapseVersions([{ version: '1.0.0', commit: 'a', publishedAt: 5 }, { version: '1.0.0', commit: 'b' }])[0].commit, 'a');
  assert.equal(collapseVersions([{ version: '1.0.0', commit: 'a', publishedAt: 5 }, { version: '1.0.0', commit: 'b', publishedAt: 5 }])[0].commit, 'a');
});

test('hasBuildScript 只认安装期脚本', () => {
  for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(hasBuildScript({ scripts: { [name]: 'node build.mjs' } }), true, name + ' 会被 pnpm 要求批准');
  }
  assert.equal(hasBuildScript({ scripts: { build: 'x', test: 'y', dev: 'z' } }), false, '普通构建脚本不是安装期脚本');
  assert.equal(hasBuildScript({ scripts: null }), false);
  assert.equal(hasBuildScript({ scripts: 'nope' }), false);
  assert.equal(hasBuildScript({}), false);
  assert.equal(hasBuildScript({ scripts: { postinstall: 1 } }), false, '值不是字符串就不算脚本');
});
