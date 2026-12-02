/**
 * 离线测试夹具：在 test/.tmp/<随机名> 下造本地 git 仓库。
 *
 * 远端就是普通的绝对路径，因此 git ls-remote <路径>、git clone --depth 1 <路径> 以及 src 里的
 * runGit 都直接读它，全程不访问网络。每个仓库都能被 git 当远端读取，测试结束由调用方删掉 test/.tmp。
 * 只用 node:child_process 与 node:fs（外加 node:path，Windows 绝对路径需要它）。
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根（不依赖 process.cwd()），以及夹具与裸仓库缓存共用的临时目录。 */
export const REPO_ROOT = path.resolve(here, '..', '..');
export const TMP_ROOT = path.join(REPO_ROOT, 'test', '.tmp');

/** 提交身份写死，不依赖宿主 git 配置；日期随序号递增，publishedAt 因此可预期。 */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Fixture Author',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture Committer',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

/** 每次 git 调用都带上：不签名、不转换行尾、默认分支叫 main。 */
const OVERRIDES = [
  '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgsign=false',
  '-c', 'core.autocrlf=false',
  '-c', 'init.defaultBranch=main',
];

function stampAt(index) {
  return new Date(Date.UTC(2024, 0, 1 + index, 12, 0, 0)).toISOString();
}

/** 同步 git 调用：夹具出错时测试要立刻炸，而不是留下半个仓库。 */
function gitIn(dir, args, extraEnv = {}) {
  const result = spawnSync('git', [...OVERRIDES, ...args], {
    cwd: dir,
    env: {
      ...process.env, ...IDENTITY,
      GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
      ...extraEnv,
    },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error('夹具里的 git 命令失败：git ' + args.join(' ') + ' => ' + String(result.stderr || result.stdout).trim());
  }
  return String(result.stdout ?? '').trim();
}

/** 确认 PATH 上有 git；夹具与源码都靠它。 */
export function assertGitAvailable() {
  const result = spawnSync('git', ['--version'], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error('测试需要 PATH 上有 git：' + String(result.error ?? result.stderr).trim());
  }
  return String(result.stdout).trim();
}

/** git 认正斜杠；夹具对测试暴露 path，自己用 dir。 */
function toPosix(target) {
  return target.split(path.sep).join('/');
}

async function initRepo(root, name, branch = 'main') {
  const dir = path.join(root, 'repos', name);
  await mkdir(dir, { recursive: true });
  gitIn(dir, ['init', '--quiet', '--initial-branch=' + branch]);
  const actual = gitIn(dir, ['symbolic-ref', '--short', 'HEAD']);
  if (actual !== branch) throw new Error('夹具仓库的默认分支应为 ' + branch + '，实际是 ' + actual);
  return dir;
}

async function writeManifest(dir, manifest, extraFiles = {}) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  for (const [relative, content] of Object.entries(extraFiles)) {
    const target = path.join(dir, ...relative.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

async function commitManifest(dir, manifest, index, message, extraFiles = {}) {
  await writeManifest(dir, manifest, extraFiles);
  gitIn(dir, ['add', '--all']);
  const stamp = stampAt(index);
  gitIn(dir, ['commit', '--quiet', '-m', message], { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp });
  return gitIn(dir, ['rev-parse', 'HEAD']);
}

function tagLight(dir, name, commit) {
  gitIn(dir, ['tag', name, commit]);
}

/** annotated tag 的 tagger 日期也走 GIT_COMMITTER_DATE，保证夹具可重复。 */
function tagAnnotated(dir, name, commit, index) {
  gitIn(dir, ['tag', '-a', name, '-m', 'release ' + name, commit], { GIT_COMMITTER_DATE: stampAt(index) });
}

function describeRepo(name, dir, fields) {
  return { name, dir, path: toPosix(dir), ...fields };
}

/**
 * 主仓库：main 上 0.9.0 -> 0.9.1 -> 0.10.0，三个 tag（轻量、annotated、轻量）。
 * 0.9.1 带 postinstall 与 engines.dsh >=99.0.0，用来验证 hasBuildScript 与不兼容判定。
 * 另有两个挂在侧分支上的提交：tag v9.9.9 指向清单写着 9.9.8 的提交（tag 与清单不一致），
 * tag v0.11.0-rc.1 是预发布。侧分支最后删掉，main 的历史保持 0.9.0 -> 0.9.1 -> 0.10.0。
 */
async function buildReleases(root) {
  const dir = await initRepo(root, 'releases');
  const name = 'fixture-releases';
  const versionCommits = {};

  const v090 = await commitManifest(dir, { name, version: '0.9.0', private: true }, 0, 'release 0.9.0');
  versionCommits['0.9.0'] = v090;
  tagLight(dir, 'v0.9.0', v090);

  const v091 = await commitManifest(dir, {
    name,
    version: '0.9.1',
    scripts: { postinstall: 'node scripts/postinstall.mjs' },
    engines: { node: '>=20', dsh: '>=99.0.0' },
  }, 1, 'release 0.9.1');
  versionCommits['0.9.1'] = v091;
  tagAnnotated(dir, 'v0.9.1', v091, 1);

  const v0100 = await commitManifest(dir, { name, version: '0.10.0', scripts: { build: 'node build.mjs' } }, 2, 'release 0.10.0');
  versionCommits['0.10.0'] = v0100;
  tagLight(dir, 'v0.10.0', v0100);

  // tag 名与清单版本不一致：v9.9.9 指向清单写着 9.9.8 的提交，挂在侧分支上，不污染 main。
  gitIn(dir, ['checkout', '--quiet', '-b', 'mismatch', v090]);
  const v998 = await commitManifest(dir, { name, version: '9.9.8' }, 3, 'release 9.9.8');
  versionCommits['9.9.8'] = v998;
  tagLight(dir, 'v9.9.9', v998);

  // 预发布：同样挂在侧分支上，默认列表必须看不到它。
  gitIn(dir, ['checkout', '--quiet', 'main']);
  gitIn(dir, ['checkout', '--quiet', '-b', 'rc', v0100]);
  const vRc = await commitManifest(dir, { name, version: '0.11.0-rc.1' }, 4, 'release 0.11.0-rc.1');
  versionCommits['0.11.0-rc.1'] = vRc;
  tagAnnotated(dir, 'v0.11.0-rc.1', vRc, 4);

  gitIn(dir, ['checkout', '--quiet', 'main']);
  gitIn(dir, ['branch', '--delete', '--force', 'mismatch']);
  gitIn(dir, ['branch', '--delete', '--force', 'rc']);

  return describeRepo('releases', dir, {
    branch: 'main',
    versionCommits,
    tags: {
      'v0.9.0': { commit: v090, annotated: false },
      'v0.9.1': { commit: v091, annotated: true },
      'v0.10.0': { commit: v0100, annotated: false },
      'v9.9.9': { commit: v998, annotated: false },
      'v0.11.0-rc.1': { commit: vRc, annotated: true },
    },
  });
}

/** 没有任何 tag 的仓库：分支退化路径（VersionResolver.verifyBranch）唯一的入口。 */
async function buildNoTags(root) {
  const dir = await initRepo(root, 'no-tags');
  const name = 'fixture-no-tags';
  const versionCommits = {};
  const sequence = ['0.0.1', '0.0.2', '0.0.3'];
  for (let index = 0; index < sequence.length; index += 1) {
    const version = sequence[index];
    versionCommits[version] = await commitManifest(dir, { name, version }, 10 + index, 'snapshot ' + version);
  }
  return describeRepo('no-tags', dir, { branch: 'main', versionCommits, tags: {} });
}

/**
 * 侧分支仓库：main 上有 1.0.0 -> 1.1.0，playground 从 1.0.0 岔出去，带两个独有的版本。
 * 没有 tag，用来验证安装规格点名分支时列表要跟着那条分支，而不只是默认分支。
 */
async function buildSideBranch(root) {
  const dir = await initRepo(root, 'side-branch');
  const name = 'fixture-side-branch';
  const versionCommits = {};
  versionCommits['1.0.0'] = await commitManifest(dir, { name, version: '1.0.0' }, 40, 'main 1.0.0');
  versionCommits['1.1.0'] = await commitManifest(dir, { name, version: '1.1.0' }, 41, 'main 1.1.0');
  gitIn(dir, ['checkout', '--quiet', '-b', 'playground', versionCommits['1.0.0']]);
  versionCommits['1.2.0-playground.1'] = await commitManifest(dir, { name, version: '1.2.0-playground.1' }, 42, 'playground 1.2.0-playground.1');
  versionCommits['1.2.1-playground.2'] = await commitManifest(dir, { name, version: '1.2.1-playground.2' }, 43, 'playground 1.2.1-playground.2');
  // 同一个版本再提交一次：列表默认保留较新的 commit，只有已装的那一个才应该被顶上来。
  const repeated = await commitManifest(dir, { name, version: '1.2.1-playground.2' }, 44, 'playground 1.2.1-playground.2 follow-up', { 'NOTE.md': 'follow-up\n' });
  gitIn(dir, ['checkout', '--quiet', 'main']);
  return describeRepo('side-branch', dir, {
    branch: 'main', sideBranch: 'playground', versionCommits, tags: {},
    sameVersion: { version: '1.2.1-playground.2', older: versionCommits['1.2.1-playground.2'], newer: repeated },
  });
}

/** monorepo：包在 packages/alpha/，仓库根没有 package.json，subdir 必须被真的用上。 */
async function buildMonorepo(root) {
  const dir = await initRepo(root, 'monorepo');
  await writeFile(path.join(dir, 'README.md'), '# fixture monorepo\n', 'utf8');
  const packageDir = path.join(dir, 'packages', 'alpha');
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(packageDir, 'package.json'),
    JSON.stringify({ name: '@fixture/alpha', version: '1.2.3' }, null, 2) + '\n',
    'utf8',
  );
  gitIn(dir, ['add', '--all']);
  const stamp = stampAt(20);
  gitIn(dir, ['commit', '--quiet', '-m', 'monorepo snapshot'], { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp });
  const commit = gitIn(dir, ['rev-parse', 'HEAD']);
  // 本夹具的意义就是根目录没有 package.json；写错时立刻失败，别让 subdir 断言悄悄失真。
  const probe = spawnSync('git', ['cat-file', '-e', commit + ':package.json'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (probe.status === 0) throw new Error('monorepo 夹具的仓库根不应有 package.json');
  tagLight(dir, 'v1.2.3', commit);
  return describeRepo('monorepo', dir, {
    branch: 'main',
    subdir: 'packages/alpha',
    versionCommits: { '1.2.3': commit },
    tags: { 'v1.2.3': { commit, annotated: false } },
  });
}

/**
 * 默认分支不是 main 的仓库：用来记录 lsRemote 过滤掉 HEAD/symref 的缺陷（见 resolver.test.js 的 todo）。
 */
async function buildTrunkDefault(root) {
  const dir = await initRepo(root, 'trunk-default', 'trunk');
  const name = 'fixture-trunk';
  const versionCommits = {};
  versionCommits['2.0.0'] = await commitManifest(dir, { name, version: '2.0.0' }, 30, 'trunk snapshot 2.0.0');
  versionCommits['2.1.0'] = await commitManifest(dir, { name, version: '2.1.0' }, 31, 'trunk snapshot 2.1.0');
  return describeRepo('trunk-default', dir, { branch: 'trunk', versionCommits, tags: {} });
}

/**
 * tag 与侧分支并存：main 上 1.0.0 / 1.1.0 各有一个 tag，playground 从 1.1.0 岔出去带两个未打 tag 的版本。
 * 用来验证「只看标签 / 只看提交」两种视图，也用来证明 tag 再多也不能把分支行挤出列表。
 */
async function buildTaggedBranches(root) {
  const dir = await initRepo(root, 'tagged-branches');
  const name = 'fixture-tagged-branches';
  const versionCommits = {};
  versionCommits['1.0.0'] = await commitManifest(dir, { name, version: '1.0.0' }, 50, 'main 1.0.0');
  tagLight(dir, 'v1.0.0', versionCommits['1.0.0']);
  versionCommits['1.1.0'] = await commitManifest(dir, { name, version: '1.1.0' }, 51, 'main 1.1.0');
  tagLight(dir, 'v1.1.0', versionCommits['1.1.0']);
  gitIn(dir, ['checkout', '--quiet', '-b', 'playground']);
  versionCommits['1.2.0'] = await commitManifest(dir, { name, version: '1.2.0' }, 52, 'playground 1.2.0');
  versionCommits['1.3.0'] = await commitManifest(dir, { name, version: '1.3.0' }, 53, 'playground 1.3.0');
  gitIn(dir, ['checkout', '--quiet', 'main']);
  return describeRepo('tagged-branches', dir, {
    branch: 'main',
    versionCommits,
    tags: {
      'v1.0.0': { commit: versionCommits['1.0.0'], annotated: false },
      'v1.1.0': { commit: versionCommits['1.1.0'], annotated: false },
    },
  });
}

/**
 * 造好全部夹具。root 是这一轮独有的随机目录，cacheDir 给 RepositoryCache 用。
 * @returns {Promise<{ root: string, cacheDir: string, repos: Record<string, ReturnType<typeof describeRepo>> }>}
 */
export async function makeFixtures() {
  assertGitAvailable();
  await mkdir(TMP_ROOT, { recursive: true });
  const root = await mkdtemp(path.join(TMP_ROOT, 'run-'));
  try {
    const releases = await buildReleases(root);
    const noTags = await buildNoTags(root);
    const monorepo = await buildMonorepo(root);
    const trunkDefault = await buildTrunkDefault(root);
    const sideBranch = await buildSideBranch(root);
    const taggedBranches = await buildTaggedBranches(root);
    return { root, cacheDir: path.join(root, 'cache'), repos: { releases, noTags, monorepo, trunkDefault, sideBranch, taggedBranches } };
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 把一个夹具仓库包成 parseGitSource 形状的来源。本地路径不是 git 安装规格，所以 source 手工构造；
 * 只有 url 会被 RepositoryCache 真正使用（origin 只当缓存键）。
 * @param {ReturnType<typeof describeRepo>} repo
 * @param {{ subdir?: string, ref?: string }} [options]
 */
export function sourceOf(repo, options = {}) {
  const subdir = options.subdir;
  const ref = options.ref;
  return {
    spec: repo.path + (subdir === undefined ? '' : '#path:' + subdir),
    transport: 'https',
    origin: 'fixture.local/' + repo.name + (subdir === undefined ? '' : '/' + subdir),
    url: repo.path,
    sshUrl: undefined,
    subdir,
    pinned: undefined,
    ref,
  };
}

/** 删掉这一轮的夹具目录；test/.tmp 只有空的时候才连带删掉。 */
export async function cleanupFixtures(fixture) {
  if (fixture !== undefined && fixture.root !== undefined) {
    await rm(fixture.root, { recursive: true, force: true, maxRetries: 3 });
  }
  await rmdir(TMP_ROOT).catch(() => {});
}
