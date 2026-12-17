/**
 * Client half of dsh-git-versions: a Git plugin versions tab in Settings → Plugins, a section on a bundle's detail page,
 * and the switch dialog both share.
 *
 * This file is the module body of the browser bundle. tools/build-client.mjs wraps it in
 * `window.__ModuleLoader__.load({ id, factory })`, so the CJS `require` (platform seeds only), `module` and
 * `exports` come from that wrapper. Plain React.createElement on purpose: no toolchain, nothing to transpile.
 *
 * The host half owns every route under /git-versions (docs/CONTRACT.md is the frozen contract). The per-process
 * token is injected into the page shell, so no other origin can drive these requests.
 */
const React = require('react');
const { createPortal } = require('react-dom');

/**
 * Every user-visible string, one row per key with the zh and en columns. `ctx.locale.register` publishes both and
 * `bind(NS)` swaps the module-level `t`; without a locale service (older composition, offline tests) the zh column
 * answers instead. Both columns fill the same `{name}` placeholders.
 */
const NS = 'dsh-git-versions';
const DICT = {
  'tabLabel': ['Git 插件版本', 'Git plugin versions'],
  'detailTitle': ['Git 插件版本', 'Git plugin versions'],
  'head.count': ['共 {count} 个 Git 来源插件 · 上次检查 {when}', '{count} Git-sourced plugins · checked {when}'],
  'head.countNever': ['共 {count} 个 Git 来源插件', '{count} Git-sourced plugins'],
  'action.checkAll': ['全部检查', 'Check all'],
  'action.more': ['展开更多', 'Show more'],
  'action.checkOne': ['检查版本', 'Check versions'],
  'action.recheck': ['重新检查', 'Recheck'],
  'action.retry': ['重试', 'Retry'],
  'action.refresh': ['刷新', 'Refresh'],
  'action.switch': ['切换', 'Switch'],
  'action.switchVersions': ['切换版本', 'Switch versions'],
  'action.confirm': ['确认切换', 'Switch version'],
  'action.cancel': ['取消', 'Cancel'],
  'action.close': ['关闭', 'Close'],
  'action.toggleVersions': ['展开或收起版本列表', 'Show or hide the version list'],
  'action.showLog': ['安装日志', 'Install log'],
  'action.hideLog': ['收起日志', 'Hide the log'],
  'action.approveBuilds': ['勾选后重试', 'Retry with the approved scripts'],
  'action.cancelSwitch': ['取消切换', 'Cancel the switch'],
  'action.openCache': ['打开缓存目录', 'Open cache folder'],
  'action.clearCache': ['清理缓存', 'Clear cache'],
  'cache.title': ['缓存', 'Cache'],
  'cache.loading': ['正在读取缓存…', 'Reading the cache…'],
  'cache.summary': ['{size} · {count} 个仓库 · 上限 {limit}', '{size} · {count} repositories · limit {limit}'],
  'cache.dir': ['目录 {path}', 'folder {path}'],
  'cache.confirm': ['清理后所有版本的远端缓存都会失效，下次检查会重新读取。', 'Every cached repository is removed; the next check reads the remote again.'],
  'cache.clearConfirm': ['确认清理', 'Clear cache'],
  'cache.cleared': ['缓存已清理', 'Cache cleared'],
  'cache.opened': ['已在文件管理器中打开缓存目录', 'Opened the cache folder in the file manager'],
  'view.label': ['显示', 'Show'],
  'view.all': ['自动', 'Automatic'],
  'view.tags': ['只看标签', 'Tags only'],
  'view.commits': ['只看提交', 'Commits only'],
  'aria.viewOf': ['选择 {name} 要显示的版本来源', 'Choose which sources to show for {name}'],
  'branch.label': ['分支', 'Branch'],
  'branch.auto': ['自动跟随', 'Follow automatically'],
  'branch.autoWith': ['自动跟随（{names}）', 'Follow automatically ({names})'],
  'branch.default': ['{name}（默认）', '{name} (default)'],
  'aria.branchOf': ['选择 {name} 要读取的分支', 'Choose the branch to read for {name}'],
  'cache.error': ['缓存操作失败：{reason}', 'Cache operation failed: {reason}'],
  'self.confirm': ['这是插件本身，切换版本时它的界面会短暂卸载，安装完成后自动恢复，请不要关闭这个页面。', 'This is the plugin itself: its UI unmounts briefly while the version switches, and the page returns once the install finishes. Keep the page open.'],
  'self.title': ['正在更新 Git 插件版本', 'Updating the Git plugin versions'],
  'self.body': ['正在切换到 {version}，完成后界面会自动恢复。请不要关闭这个页面。', 'Switching to {version}. The page comes back when the install finishes; keep it open.'],
  'installed': ['已装 {version}', 'installed {version}'],
  'update.available': ['有新版本 {version}', '{version} available'],
  'update.hint': ['仓库里有比已装版本更新的版本，只是提醒，不会自动更新。', 'The repository offers a newer version than the installed one. This is only a hint; nothing updates by itself.'],
  'aria.update': ['{name} 有新版本 {version}', '{name} has a newer version, {version}'],
  'sat.title': ['同仓库子包', 'Same-repository packages'],
  'sat.synced': ['已同步', 'in sync'],
  'sat.behind': ['落后', 'behind'],
  'sat.missing': ['缺失', 'missing'],
  'sat.hint': ['切换主包时会一起切到同一个提交。', 'Switched to the same commit as the main package.'],
  'sat.warning': ['无法读取 profile 清单，未检查同仓库子包：{reason}', 'Could not read the profile manifest, so same-repository packages were not checked: {reason}'],
  'aria.satellites': ['{name} 的同仓库子包', 'Same-repository packages of {name}'],
  'dialog.satellites': ['同时会把 {names} 切到 {sha}。', 'Also moves {names} to {sha}.'],
  'dialog.syncSatellite': ['一起同步 {name}（{sha}）', 'Move {name} too ({sha})'],
  'result.satelliteSynced': ['子包已同步到 {sha}。', 'Same-repository packages are in sync at {sha}.'],
  'result.satelliteFailed': ['子包 {name} 切换失败：{message}', 'Package {name} failed to switch: {message}'],
  'result.satelliteSkipped': ['已跳过 {name}，保持原提交。', 'Skipped {name}; it keeps its commit.'],
  'result.satelliteRolledBack': ['子包 {name} 已回滚。', 'Package {name} was rolled back.'],
  'result.satelliteRollbackFailed': ['子包 {name} 回滚失败。', 'Package {name} could not be rolled back.'],
  'result.warning': ['注意：{text}', 'Note: {text}'],
  'current': ['当前', 'current'],
  'source.branch': ['分支 {ref}', 'branch {ref}'],
  'source.pinned': ['已固定 {sha}', 'pinned {sha}'],
  'source.untagged': ['无标签', 'untagged'],
  'source.default': ['默认分支', 'default branch'],
  'source.git': ['Git 来源', 'Git source'],
  'summary.latest': ['最新 {version}（{date}, {sha}）', 'latest {version} ({date}, {sha})'],
  'summary.notChecked': ['尚未检查', 'not checked yet'],
  'summary.failed': ['检查失败：{reason}', 'check failed: {reason}'],
  'channel.stable': ['稳定', 'stable'],
  'channel.prerelease': ['预发布', 'pre-release'],
  'channel.branch': ['分支', 'branch'],
  'channel.branchNamed': ['分支 {ref}', 'branch {ref}'],
  'compat.compatible': ['兼容', 'compatible'],
  'compat.incompatible': ['不兼容', 'incompatible'],
  'compat.unknown': ['兼容性未知', 'compatibility unknown'],
  'failure.network': ['网络不可用', 'network unavailable'],
  'failure.denied': ['仓库拒绝访问', 'repository access denied'],
  'failure.gitUnavailable': ['找不到 git', 'git is not available'],
  'failure.timeout': ['检查超时', 'the check timed out'],
  'failure.tooLarge': ['仓库过大', 'the repository is too large'],
  'failure.unknown': ['未知错误', 'unknown error'],
  'failure.withMessage': ['{reason}：{message}', '{reason}: {message}'],
  'time.justNow': ['刚刚', 'just now'],
  'time.minutes': ['{count} 分钟前', '{count} min ago'],
  'time.hours': ['{count} 小时前', '{count} h ago'],
  'time.days': ['{count} 天前', '{count} d ago'],
  'common.unknownDate': ['日期未知', 'date unknown'],
  'empty.title': ['当前 profile 没有从 Git 安装的插件', 'No Git-installed plugins in this profile'],
  'empty.hint': ['从 Git 安装的插件会列在这里，并给出可切换的版本。', 'Plugins installed from Git appear here with the versions you can switch to.'],
  'overview.error': ['读取列表失败：{reason}', 'Could not read the list: {reason}'],
  'row.error': ['宿主报告了错误：{reason}', 'The host reported an error: {reason}'],
  'list.loading': ['正在读取版本…', 'Reading versions…'],
  'list.error': ['读取版本失败：{reason}', 'Could not read versions: {reason}'],
  'list.empty': ['该仓库没有可切换的版本', 'This repository lists no versions'],
  'list.omitted': ['还有 {count} 个版本未列出', '{count} more versions are not listed'],
  'list.partial': ['部分版本读取失败：{reason}', 'Some versions could not be read: {reason}'],
  'list.noTags': ['该仓库没有版本标签，只能按提交切换。', 'This repository has no version tags; only commits can be picked.'],
  'detail.currentVersion': ['当前版本 {version}', 'current version {version}'],
  'detail.currentCommit': ['提交 {sha}', 'commit {sha}'],
  'detail.noCommit': ['提交未知', 'commit unknown'],
  'switch.blocked.installed': ['已经安装该版本', 'This version is installed'],
  'switch.blocked.noCommit': ['缺少 commit，无法切换', 'No commit to switch to'],
  'switch.blocked.rowError': ['这一行有错误，已禁用切换', 'This row has an error, so switching is disabled'],
  'switch.blocked.notRemovable': ['当前安装无法移除，不能切换', 'The installed copy cannot be removed'],
  'switch.blocked.busy': ['正在检查版本，请稍候', 'Still checking versions'],
  'dialog.title': ['切换到 {version}', 'Switch to {version}'],
  'dialog.transition': ['将从 {from}（{fromSha}）切换到 {to}（{toSha}）', 'From {from} ({fromSha}) to {to} ({toSha})'],
  'dialog.offlineNote': ['切换期间该插件会短暂下线。', 'The plugin goes offline briefly while the switch runs.'],
  'dialog.riskWarning': ['目标版本与本机 DSH 不兼容，切换后插件可能无法启动。', 'The target version is incompatible with this DSH build; the plugin may fail to start.'],
  'dialog.riskAck': ['我了解风险，仍要切换', 'I understand the risk and still want to switch'],
  'dialog.riskRequired': ['宿主判定需要先确认风险才能切换。', 'The host requires an explicit risk confirmation before switching.'],
  'dialog.compatUnknown': ['无法判定兼容性，切换后可能无法启动。', 'Compatibility cannot be determined; the plugin may fail to start.'],
  'dialog.pendingBuilds': ['目标包包含未批准的构建脚本，安装已回滚。逐项勾选后才能继续：', 'The target declares build scripts that are not approved, and the install was rolled back. Approve them to continue:'],
  'dialog.buildAck': ['允许运行构建脚本：{name}', 'Allow the build script: {name}'],
  'dialog.running': ['正在切换…', 'Switching…'],
  'dialog.logEmpty': ['等待安装输出…', 'Waiting for output…'],
  'dialog.cancelTooLate': ['已无法取消，切换仍在进行。', 'Too late to cancel; the switch is still running.'],
  'dialog.cancelNotRunning': ['当前没有可取消的切换。', 'Nothing is running to cancel.'],
  'dialog.step.installing': ['安装中', 'Installing'],
  'dialog.step.applying': ['应用中', 'Applying'],
  'dialog.step.cancelling': ['正在取消', 'Cancelling'],
  'dialog.step.waiting': ['等待确认', 'Waiting for approval'],
  'result.success': ['已切换到 {version}', 'Switched to {version}'],
  'result.restart': ['已安装 {version}，需要重启 DSH 后生效', 'Installed {version}; restart DSH to apply it'],
  'result.restartDetail': ['宿主还没有应用这处改动，不要当作已经生效。', 'The host has not applied this change yet; do not treat it as active.'],
  'result.failed': ['切换失败', 'The switch failed'],
  'result.detail': ['插件仍在使用安装前的版本 {version}。', 'The plugin keeps the version it had before the switch, {version}.'],
  'result.cancelled': ['切换已取消', 'The switch was cancelled'],
  'result.cancelledDetail': ['插件保持原版本。', 'The plugin keeps its previous version.'],
  'result.rolledBack': ['已回滚到原版本。', 'Rolled back to the previous version.'],
  'result.rollbackFailed': ['回滚也失败，插件可能处于不可用状态。', 'The rollback also failed; the plugin may be unusable.'],
  'result.nextStep.restart-required': ['需要重启 DSH 才能让改动生效。', 'Restart DSH to make this change take effect.'],
  'result.nextStep.retry': ['可以稍后重试。', 'You can retry later.'],
  'error.incompatible': ['目标版本与本机 DSH 不兼容，需要先确认风险。', 'The target version is incompatible with this DSH build; confirm the risk first.'],
  'error.notRemovable': ['当前安装无法移除，不能切换版本。', 'The installed copy cannot be removed, so the version cannot change.'],
  'error.bundleInUse': ['该 bundle 正在使用中，切换未执行。', 'The bundle is in use; nothing was switched.'],
  'error.alreadyInstalled': ['目标版本已经安装。', 'That version is already installed.'],
  'error.operationError': ['安装操作失败。', 'The install operation failed.'],
  'error.unavailable': ['当前安装不可用，无法切换。', 'The installed copy is unavailable, so it cannot be switched.'],
  'error.versionListFailed': ['读取该仓库的版本列表失败。', 'Could not read the version list of this repository.'],
  'error.unknownVersion': ['该仓库没有提供这个版本。', 'The repository does not offer that version.'],
  'error.exemptionFailed': ['无法保存版本豁免。', 'The version exemption could not be saved.'],
  'error.removeFailed': ['无法移除已安装的版本。', 'The installed version could not be removed.'],
  'error.generic': ['切换失败：{message}', 'Switch failed: {message}'],
  'error.handshake': ['无法获取插件令牌（HTTP {status}）。', 'Could not obtain the plugin token (HTTP {status}).'],
  'error.tokenInvalid': ['宿主返回的令牌无效。', 'The host returned an invalid token.'],
  'error.network': ['无法连接宿主：{message}', 'Could not reach the host: {message}'],
  'error.timeout': ['请求超时（等待 {seconds} 秒），请重试。', 'The request timed out after {seconds}s; please retry.'],
  'aria.dialog': ['切换版本确认', 'Version switch confirmation'],
  'aria.versionsOf': ['{name} 的版本列表', 'Versions of {name}'],
  'aria.toggleRow': ['切换版本：{name}', 'Switch version: {name}'],
  'aria.switchTo': ['切换 {name} 到 {version}', 'Switch {name} to {version}'],
  'aria.log': ['安装日志', 'Install log'],
  'config.summary': ['预发布{state} · 最多 {count} 个版本 · 并发 {threads}', 'Pre-release {state} · up to {count} versions · concurrency {threads}'],
  'config.stateOn': ['开启', 'on'],
  'config.stateOff': ['关闭', 'off'],
  'config.includePrerelease': ['默认列出预发布版本', 'List pre-release versions by default'],
  'config.verifyManifests': ['逐版本读取 package.json 校正版本号', 'Read package.json per version to correct the version number'],
  'config.maxVersions': ['单仓库最多列出的版本数', 'Versions listed per repository'],
  'config.concurrency': ['并发浅取数', 'Concurrent shallow fetches'],
  'config.timeoutMs': ['单条 git 命令超时', 'Timeout of one git command'],
  'config.indexTtlMs': ['远程标签列表缓存时长（0 表示每次重读）', 'Remote tag list cache time (0 rereads every time)'],
  'config.cacheBytes': ['裸仓库缓存上限', 'Bare repository cache limit'],
  'config.cacheDirNote': ['缓存目录不在这个表单里，只能改 profile 的 cordis.patch.yml。', 'The cache directory is not part of this form; change it in the profile\u2019s cordis.patch.yml.'],
  'config.cacheDirValue': ['当前缓存目录：{path}', 'Current cache directory: {path}'],
  'config.loading': ['正在读取配置…', 'Reading the configuration…'],
  'config.unavailable': ['此部署没有提供配置表单（settings 服务不可用）。', 'This deployment provides no configuration form (the settings service is unavailable).'],
  'config.readOnly': ['这一行是只读的，宿主不接受修改。', 'This entry is read-only; the host accepts no writes.'],
  'config.saved': ['已保存', 'Saved'],
  'config.rejected': ['宿主拒绝了这次修改，已恢复原值。', 'The host refused this change; the previous value is back.'],
  'config.failed': ['写入失败：{message}', 'Write failed: {message}'],
  'config.invalid.empty': ['请填写一个数字', 'Enter a number'],
  'config.invalid.notNumber': ['这不是一个数字', 'That is not a number'],
  'config.invalid.notInteger': ['需要一个整数', 'An integer is required'],
  'config.invalid.min': ['不能小于 {min}', 'Must be at least {min}'],
  'config.invalid.max': ['不能大于 {max}', 'Must be at most {max}'],
  'unit.ms': ['毫秒', 'ms'],
  'unit.count': ['个', 'items'],
  'unit.mib': ['MiB', 'MiB'],
};

const dictOf = column => Object.fromEntries(Object.entries(DICT).map(([key, pair]) => [key, pair[column]]));
/** Placeholder filling without a regex: the dictionaries use `{name}` and both columns share the keys. */
const fill = (template, params) => {
  if (params === undefined || params === null) return template;
  let out = template;
  for (const [name, value] of Object.entries(params)) out = out.split('{' + name + '}').join(String(value));
  return out;
};
let bound;
const t = (key, params) => {
  if (bound !== undefined) return bound(key, params);
  const pair = DICT[key];
  return fill(pair === undefined ? key : pair[0], params);
};

const ENDPOINT = '/git-versions';
/** The page shell injects this global; a page served before activation has none and uses the handshake. */
const TOKEN_GLOBAL = '__DSH_GIT_VERSIONS_TOKEN__';
const TOKEN_HEADER = 'x-git-versions-token';
/** Both halves must agree on these; docs/CONTRACT.md §3.3 lists them. */
const CHANNEL_KEYS = { stable: 'channel.stable', prerelease: 'channel.prerelease', branch: 'channel.branch' };
const FAILURE_KEYS = {
  'network': 'failure.network',
  'denied': 'failure.denied',
  'git-unavailable': 'failure.gitUnavailable',
  'timeout': 'failure.timeout',
  'too-large': 'failure.tooLarge',
  'unknown': 'failure.unknown',
};
const ERROR_KEYS = {
  'incompatible-version': 'error.incompatible',
  'not-removable': 'error.notRemovable',
  'bundle-in-use': 'error.bundleInUse',
  'already-installed': 'error.alreadyInstalled',
  'operation-error': 'error.operationError',
  'unavailable': 'error.unavailable',
  'version-list-failed': 'error.versionListFailed',
  'unknown-version': 'error.unknownVersion',
  'exemption-failed': 'error.exemptionFailed',
  'remove-failed': 'error.removeFailed',
};

/** One `YYYY-MM-DD` day, the one date spelling that reads the same in both columns. */
const pad2 = value => String(value).padStart(2, '0');
const dateText = at => {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return '';
  const day = new Date(at);
  return String(day.getFullYear()) + '-' + pad2(day.getMonth() + 1) + '-' + pad2(day.getDate());
};
/** The 7 digits a row, a summary and the dialog all show; the host always reports a full sha. */
const shortSha = sha => (typeof sha === 'string' ? sha.slice(0, 7) : '');

/**
 * How long ago something was read, coarse on purpose: this only ever decorates a header line, and a second-by-second
 * clock would re-render the whole tab. `now` is a parameter so a test can pin it.
 */
const formatRelativeTime = (at, now, tr) => {
  const translate = tr === undefined ? t : tr;
  const current = typeof now === 'number' ? now : Date.now();
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return translate('summary.notChecked');
  const delta = Math.max(0, current - at);
  if (delta < 60000) return translate('time.justNow');
  if (delta < 3600000) return translate('time.minutes', { count: Math.floor(delta / 60000) });
  if (delta < 86400000) return translate('time.hours', { count: Math.floor(delta / 3600000) });
  if (delta < 2592000000) return translate('time.days', { count: Math.floor(delta / 86400000) });
  return dateText(at);
};

const allDigits = value => value.length > 0 && [...value].every(ch => ch >= '0' && ch <= '9');
/** A semver tag; branch channel versions carry arbitrary names and parse to undefined. */
const parseSemver = value => {
  if (typeof value !== 'string') return undefined;
  let text = value.trim();
  if (text.startsWith('v') || text.startsWith('V')) text = text.slice(1);
  const plus = text.indexOf('+');
  if (plus >= 0) text = text.slice(0, plus);
  let prerelease = [];
  const dash = text.indexOf('-');
  if (dash >= 0) {
    prerelease = text.slice(dash + 1).split('.');
    text = text.slice(0, dash);
  }
  const pieces = text.split('.');
  if (pieces.length !== 3) return undefined;
  if (!pieces.every(allDigits)) return undefined;
  return { numbers: pieces.map(Number), prerelease };
};
/** Semver precedence: releases above their prereleases, numeric identifiers below alphanumeric ones. */
const compareSemver = (left, right) => {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === undefined || b === undefined) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const numericX = allDigits(x);
    const numericY = allDigits(y);
    if (numericX && numericY) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (numericX) return -1;
    else if (numericY) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};
const versionTime = version => (typeof version?.publishedAt === 'number' ? version.publishedAt : 0);
/** Newest first: semver tags by precedence, and a repository without tags keeps its commit entries by date. */
const sortVersions = list => [...(Array.isArray(list) ? list : [])].sort((a, b) => {
  const semverA = parseSemver(a?.version);
  const semverB = parseSemver(b?.version);
  if (semverA !== undefined && semverB !== undefined) {
    const order = compareSemver(b.version, a.version);
    if (order !== 0) return order;
  } else if (semverA !== undefined) return -1;
  else if (semverB !== undefined) return 1;
  const timeA = versionTime(a);
  const timeB = versionTime(b);
  if (timeA !== timeB) return timeB - timeA;
  return String(b?.version ?? '').localeCompare(String(a?.version ?? ''));
});

/** The channel tag a version row shows; a missing channel reads as stable because the host defaults to it. */
const versionBadge = version => {
  const raw = version?.channel;
  const channel = raw === 'prerelease' || raw === 'branch' ? raw : 'stable';
  return { channel, key: CHANNEL_KEYS[channel], tone: channel === 'stable' ? 'neutral' : 'outline' };
};
/** Compatibility as the host reported it: unknown is not incompatible, so it never blocks a switch by itself. */
const compatibilityOf = version => {
  const compatibility = version?.compatibility;
  if (compatibility === undefined || compatibility === null) return { kind: 'unknown' };
  if (compatibility.compatible === false) return { kind: 'incompatible', requirements: compatibility.requirements ?? {} };
  if (compatibility.unknown === true) return { kind: 'unknown' };
  return { kind: 'compatible' };
};
/**
 * The one line under a row's name. It never claims a check happened when none did: an empty cache reads as
 * `not checked yet`, and a failed check says so instead of pretending the list is current.
 */
const failureText = (failure, translate) => {
  const tr = translate === undefined ? t : translate;
  const base = tr(FAILURE_KEYS[failure?.kind] ?? 'failure.unknown');
  const message = typeof failure?.message === 'string' ? failure.message.slice(0, 200) : '';
  return message.length === 0 ? base : tr('failure.withMessage', { reason: base, message });
};
const summaryOf = (list, translate) => {
  const tr = translate === undefined ? t : translate;
  if (list === undefined || list === null) return tr('summary.notChecked');
  const versions = Array.isArray(list.versions) ? list.versions : [];
  if (versions.length === 0) {
    return list.failure !== null && list.failure !== undefined
      ? tr('summary.failed', { reason: failureText(list.failure, tr) })
      : tr('summary.notChecked');
  }
  const latest = sortVersions(versions)[0];
  const date = dateText(latest?.publishedAt);
  return tr('summary.latest', {
    version: String(latest?.version ?? ''),
    date: date.length === 0 ? tr('common.unknownDate') : date,
    sha: shortSha(latest?.commit),
  });
};
/**
 * Whether the read list holds a version newer than the installed one, so a folded row can say
 * "0.5.0 available" instead of making the person compare the summary line with the badge by hand.
 * Only a comparable version number counts: an unreadable version is never reported as outdated,
 * and a list that is older than the installed copy reports nothing.
 */
const updateOf = (list, current) => {
  const versions = Array.isArray(list?.versions) ? list.versions : [];
  const installed = typeof current?.version === 'string' ? current.version.trim() : '';
  if (versions.length === 0 || parseSemver(installed) === undefined) return null;
  /** @type {any} */
  let newest;
  for (const row of versions) {
    if (typeof row?.version !== 'string' || parseSemver(row.version.trim()) === undefined) continue;
    if (compareSemver(row.version, installed) <= 0) continue;
    if (newest === undefined || compareSemver(row.version, newest.version) > 0) newest = row;
  }
  return newest === undefined ? null : { version: newest.version, commit: newest.commit };
};

/** Why a version row's switch control is disabled, or null when it works. */
const switchBlockedReason = (row, version) => {
  if (row === undefined || row === null || version === undefined || version === null) return 'noCommit';
  if (row.error !== null && row.error !== undefined) return 'rowError';
  if (row.removable === false) return 'notRemovable';
  if (version.installed === true) return 'installed';
  if (typeof version.commit !== 'string' || version.commit.length === 0) return 'noCommit';
  return null;
};
const canSwitch = (row, version) => switchBlockedReason(row, version) === null;
/**
 * What a switch needs from the build-script list: the names, the ones ticked so far, and whether every one is.
 * Nothing is ticked by default: the host asked for explicit approval of each script, so the UI must not prefill.
 */
const buildNameOf = item => {
  if (typeof item === 'string') return item;
  if (item !== null && typeof item === 'object') {
    for (const key of ['name', 'id', 'script', 'package']) {
      if (typeof item[key] === 'string' && item[key].length > 0) return item[key];
    }
  }
  return String(item ?? '');
};
const pendingBuildSelection = (builds, selected) => {
  const names = [...new Set((Array.isArray(builds) ? builds : []).map(buildNameOf).filter(name => name.length > 0))];
  const approved = names.filter(name => selected !== undefined && selected !== null && selected[name] === true);
  return { names, approved, allSelected: names.length > 0 && approved.length === names.length, remaining: names.length - approved.length };
};
/** The localised sentence for one switch error code; an unmapped code keeps its own words. */
const errorText = (error, translate) => {
  const tr = translate === undefined ? t : translate;
  if (error === undefined || error === null) return tr('failure.unknown');
  if (typeof error === 'string') return error;
  const code = typeof error.code === 'string' ? error.code : undefined;
  const key = code === undefined ? undefined : ERROR_KEYS[code];
  if (key !== undefined) return tr(key);
  const message = typeof error.message === 'string' && error.message.length > 0 ? error.message.slice(0, 300) : '';
  if (message.length === 0) return tr('failure.unknown');
  return code === undefined ? message : tr('error.generic', { message });
};
// The host's own geometry, copied under our class names: no import of the primitives package (its modules
// change without notice, and a throwing import blanks the whole slot entry), so the shared surface is the
// --dsw-alias-* / --dsw-radius-* tokens alone. Everything scales from 13px body / 12px secondary text.
const CSS = `
.gitv-root,.gitv-section,.gitv-scrim{--gitv-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.gitv-root{display:flex;flex-direction:column;gap:16px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.gitv-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0}
.gitv-head-text{flex:1 1 220px;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.gitv-actions{display:flex;flex:none;align-items:center;gap:8px;margin-left:auto}
.gitv-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.gitv-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.gitv-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.gitv-btn:disabled{opacity:.4;cursor:not-allowed}
.gitv-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.gitv-btn[data-variant=primary]{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.gitv-btn[data-variant=primary]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.gitv-btn[data-variant=outline]{box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}
.gitv-btn[data-inline=true]{height:22px;padding:0 6px}
.gitv-rows{display:flex;flex-direction:column;gap:8px;min-width:0}
.gitv-card{box-sizing:border-box;min-width:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill)}
.gitv-row{padding:12px 14px}
.gitv-row-head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px 12px;min-width:0}
.gitv-row-main{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 180px;min-width:0}
.gitv-name{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--gitv-mono);font-size:13px;line-height:20px;font-weight:500}
.gitv-row-side{display:flex;flex:none;align-items:center;gap:6px;margin-left:auto}
.gitv-muted{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.gitv-summary{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
/* Same-repository packages under a row: they move with the main package's commit. */
.gitv-satellites{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:6px;font-size:12px;line-height:18px;min-width:0}
.gitv-sat-title{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.gitv-sat-list{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0;padding:0;list-style:none;min-width:0}
.gitv-sat{display:inline-flex;align-items:center;gap:6px;min-width:0;padding:2px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px}
.gitv-sat-name{font-family:var(--gitv-mono);font-size:11.5px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gitv-sat .gitv-muted{font-size:11px;line-height:16px}
.gitv-sat-check{display:flex;flex-direction:column;gap:2px;margin-top:10px}
.gitv-sat-check-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.gitv-badge{display:inline-flex;align-items:center;flex:none;height:18px;padding:0 7px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gitv-badge[data-tone=danger]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.gitv-badge[data-tone=warn]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.gitv-badge[data-tone=strong]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-module-platform);border-color:transparent}
.gitv-badge[data-tone=accent]{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.gitv-note{margin:8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.gitv-note[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.gitv-note[data-tone=warn]{color:var(--dsw-alias-state-warn-primary)}
.gitv-chevron{display:inline-block;width:0;height:0;margin-left:2px;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;transition:transform .12s ease}
.gitv-btn[aria-expanded=true] .gitv-chevron{transform:rotate(180deg)}
.gitv-version-list{margin:10px 0 0;padding:0;list-style:none;border-top:.5px solid var(--dsw-alias-border-l2)}
.gitv-vrow{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-width:0;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.gitv-vrow:last-child{border-bottom:0}
.gitv-vmain{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 160px;min-width:0}
.gitv-vnum{font-family:var(--gitv-mono);font-size:13px;line-height:20px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.gitv-vnum[data-old]{color:var(--dsw-alias-label-tertiary)}
.gitv-vmeta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.gitv-vaction{flex:none;margin-left:auto}
.gitv-spinner{display:inline-block;width:12px;height:12px;flex:none;border:2px solid var(--dsw-alias-border-l3);border-top-color:var(--dsw-alias-state-business-primary);border-radius:50%;animation:gitv-spin .7s linear infinite}
@keyframes gitv-spin{to{transform:rotate(360deg)}}
.gitv-empty{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:20px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill)}
.gitv-empty h4{margin:0;font-size:14px;line-height:20px;font-weight:500}
.gitv-empty p{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.gitv-section{display:flex;flex-direction:column;gap:10px;min-width:0}
.gitv-section-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 12px}
.gitv-section-title{margin:0;font-size:14px;line-height:20px;font-weight:500}
.gitv-section-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);min-width:0;overflow-wrap:anywhere}
/* The tab's maintenance row: what the bare-repository cache holds and the two actions on it. */
.gitv-cache{display:flex;flex-direction:column;gap:8px;min-width:0;padding-top:16px;border-top:.5px solid var(--dsw-alias-border-l2)}
.gitv-cache-line{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.gitv-cache-dir{margin:0;font-family:var(--gitv-mono);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.gitv-cache-confirm{display:flex;flex-direction:column;gap:8px;padding:10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}
.gitv-cache-confirm p{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
/* The detail page's section card: the same summary panel the page draws for registry versions. */
.gitv-panel{box-sizing:border-box;min-width:0;overflow:hidden;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill)}
.gitv-panel-summary{box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:12px 16px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.gitv-panel-summary:hover{background:var(--dsw-alias-interactive-bg-hover)}
.gitv-panel-summary[aria-expanded=true]{background:var(--dsw-alias-bg-module-platform)}
.gitv-panel-summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.gitv-panel-summary[aria-expanded=true] .gitv-chevron{transform:rotate(180deg)}
.gitv-panel-text{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}
.gitv-panel-title{font-size:14px;line-height:20px;font-weight:500}
.gitv-panel-sub{font-size:12.5px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.gitv-panel-end{display:inline-flex;flex:none;align-items:center;gap:8px;font-size:12.5px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gitv-panel-body{padding:0 16px;border-top:.5px solid var(--dsw-alias-border-l2)}
.gitv-panel-body .gitv-version-list{margin-top:0;border-top:0}
.gitv-panel-body .gitv-vrow{padding:12px 0}
.gitv-panel-body .gitv-note{margin:12px 0}
/* The version list's branch switcher: the branch read, or automatic following. */
.gitv-branchbar{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;line-height:18px}
.gitv-branchbar-label{color:var(--dsw-alias-label-secondary)}
.gitv-select{height:26px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.gitv-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.gitv-scrim{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--dsw-alias-bg-mask-1)}
.gitv-dialog{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;width:min(520px,100%);max-height:calc(100dvh - 32px);overflow:auto;padding:16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3);border:.5px solid var(--dsw-alias-border-l2);box-shadow:0 16px 40px var(--dsw-alias-bg-mask-1)}
.gitv-dialog h2{margin:0;font-size:15px;line-height:22px;font-weight:500}
.gitv-dialog p{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.gitv-transition{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-family:var(--gitv-mono);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.gitv-transition [data-old]{color:var(--dsw-alias-label-tertiary)}
.gitv-arrow{color:var(--dsw-alias-label-tertiary)}
.gitv-warning{display:flex;flex-direction:column;gap:6px;padding:10px;border:.5px solid var(--dsw-alias-state-warn-primary);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));font-size:12px;line-height:18px}
.gitv-check{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer;overflow-wrap:anywhere}
.gitv-check input{margin:2px 0 0;flex:none;accent-color:var(--dsw-alias-brand-primary)}
.gitv-builds{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.gitv-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;margin-top:4px}
.gitv-log{box-sizing:border-box;margin:0;max-height:180px;overflow:auto;padding:8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);font-family:var(--gitv-mono);font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.gitv-live{display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.gitv-outcome{display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);overflow-wrap:anywhere}
.gitv-outcome strong{font-size:14px;line-height:20px;font-weight:500}
.gitv-outcome[data-tone=error] strong{color:var(--dsw-alias-state-error-primary)}
.gitv-outcome[data-tone=warn] strong{color:var(--dsw-alias-state-warn-primary)}
.gitv-config{display:flex;flex-direction:column;gap:14px;min-width:0;font-size:13px;line-height:20px}
.gitv-config-fields{display:flex;flex-direction:column;gap:12px;min-width:0}
.gitv-config-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;min-width:0}
.gitv-config-label{flex:1 1 200px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.gitv-config-control{display:flex;flex:none;align-items:center;gap:6px;margin-left:auto}
.gitv-switch{box-sizing:border-box;position:relative;display:inline-flex;flex:none;align-items:center;width:34px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .12s ease}
.gitv-switch[aria-checked=true]{background:var(--dsw-alias-state-business-primary)}
.gitv-switch:disabled{opacity:.4;cursor:not-allowed}
.gitv-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.gitv-switch::after{content:'';display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.gitv-switch[aria-checked=true]::after{transform:translateX(14px)}
.gitv-input{box-sizing:border-box;width:96px;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
.gitv-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.gitv-input:disabled{opacity:.4}
.gitv-input[data-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
.gitv-unit{min-width:34px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.gitv-config-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.gitv-config-hint{flex:1 1 100%;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.gitv-config-summary{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.gitv-statusline{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere}
.gitv-more{display:flex;justify-content:flex-start;margin-top:10px}
.gitv-statusline[data-tone=success]{color:var(--dsw-alias-state-success-primary)}
.gitv-statusline[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
@media(prefers-reduced-motion:reduce){.gitv-spinner{animation-duration:2.4s}.gitv-switch::after{transition:none}}
@media(max-width:420px){.gitv-row{padding:10px 12px}.gitv-actions{margin-left:0}.gitv-vaction{margin-left:0}}
`;

function ensureStyle() {
  if (typeof document === 'undefined') return;
  const id = NS + '/ui.css';
  const found = [...document.querySelectorAll('style[data-plugin-css]')].find(node => node.dataset.pluginCss === id);
  const tag = found === undefined ? document.createElement('style') : found;
  if (found === undefined) {
    tag.dataset.plugin = NS;
    tag.dataset.pluginCss = id;
    document.head.appendChild(tag);
  }
  tag.textContent = CSS;
}
// Injected at module scope: the module system claims styles that exist when the factory materializes and removes
// them again on HMR invalidation. A style created later on first render would leak across reloads.
ensureStyle();

/**
 * The self-update notice lives outside React on purpose: switching this very bundle removes its
 * package, so the client half that drew the page unloads while the Host finishes the install. A
 * plain node on <body>, carrying its own styles, outlives the module; the next activation removes
 * it again, so it can never outlive one update.
 */
const SELF_OVERLAY_ID = 'dsh-gitv-self-update';
const SELF_OVERLAY_STYLE_ID = 'dsh-gitv-self-update-css';
const SELF_OVERLAY_CSS = [
  '#dsh-gitv-self-update{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--dsw-alias-bg-mask-1)}',
  '#dsh-gitv-self-update .dsh-gitv-self-dialog{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;width:min(420px,100%);max-height:calc(100dvh - 32px);overflow:auto;padding:16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3);border:.5px solid var(--dsw-alias-border-l2);box-shadow:0 16px 40px var(--dsw-alias-bg-mask-1);color:var(--dsw-alias-label-primary);font:13px/20px system-ui,-apple-system,"Segoe UI",sans-serif}',
  '#dsh-gitv-self-update h2{margin:0;font-size:15px;line-height:22px;font-weight:500}',
  '#dsh-gitv-self-update p{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
  '#dsh-gitv-self-update .dsh-gitv-self-live{display:flex;align-items:center;gap:8px}',
  '#dsh-gitv-self-update .dsh-gitv-self-dot{display:inline-block;width:12px;height:12px;flex:none;border:2px solid var(--dsw-alias-border-l3);border-top-color:var(--dsw-alias-state-business-primary);border-radius:50%;animation:dsh-gitv-self-spin .7s linear infinite}',
  '@keyframes dsh-gitv-self-spin{to{transform:rotate(360deg)}}',
  '@media(prefers-reduced-motion:reduce){#dsh-gitv-self-update .dsh-gitv-self-dot{animation-duration:2.4s}}',
].join('');

function ensureSelfOverlayStyle() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  if (document.getElementById(SELF_OVERLAY_STYLE_ID) !== null) return;
  const style = document.createElement('style');
  style.id = SELF_OVERLAY_STYLE_ID;
  style.textContent = SELF_OVERLAY_CSS;
  (document.head ?? document.body).append(style);
}

/** Draw or refresh the dialog that keeps a self-update visible after the page unmounts. */
function showSelfUpdateOverlay(tr, version) {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  if (document.body === null || document.body === undefined) return;
  ensureSelfOverlayStyle();
  let card = document.getElementById(SELF_OVERLAY_ID);
  if (card === null) {
    card = document.createElement('div');
    card.id = SELF_OVERLAY_ID;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', SELF_OVERLAY_ID + '-title');
    const dialog = document.createElement('div');
    dialog.className = 'dsh-gitv-self-dialog';
    const title = document.createElement('h2');
    title.id = SELF_OVERLAY_ID + '-title';
    title.setAttribute('data-gitv-self-title', '');
    const live = document.createElement('p');
    live.className = 'dsh-gitv-self-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    const dot = document.createElement('span');
    dot.className = 'dsh-gitv-self-dot';
    dot.setAttribute('aria-hidden', 'true');
    const step = document.createElement('span');
    step.setAttribute('data-gitv-self-step', '');
    live.append(dot, step);
    const body = document.createElement('p');
    body.setAttribute('data-gitv-self-body', '');
    dialog.append(title, live, body);
    card.append(dialog);
    document.body.append(card);
  }
  const title = card.querySelector('[data-gitv-self-title]');
  if (title !== null) title.textContent = tr('self.title');
  const step = card.querySelector('[data-gitv-self-step]');
  if (step !== null) step.textContent = tr('dialog.step.installing');
  const body = card.querySelector('[data-gitv-self-body]');
  if (body !== null) body.textContent = tr('self.body', { version });
}

/** Remove the note and its stylesheet, on any normal activation or a switch that stayed loaded. */
function hideSelfUpdateOverlay() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const card = document.getElementById(SELF_OVERLAY_ID);
  if (card !== null) card.remove();
  const style = document.getElementById(SELF_OVERLAY_STYLE_ID);
  if (style !== null) style.remove();
}

/**
 * Control token: the shell injects it, but a page served before this plugin activated has no inline token, so fall
 * back to a same-origin handshake and remember the answer. `request` drops the cache and retries once on 403.
 */
let cachedToken;
let handshakePreferred = false;
async function controlToken(signal) {
  const injected = typeof window === 'undefined' ? undefined : window[TOKEN_GLOBAL];
  if (!handshakePreferred && typeof injected === 'string' && injected.length > 0) return injected;
  if (cachedToken !== undefined) return cachedToken;
  const response = await fetch(ENDPOINT + '/handshake', { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal });
  if (!response.ok) {
    const failure = new Error(t('error.handshake', { status: response.status }));
    failure.status = response.status;
    throw failure;
  }
  const payload = await response.json();
  if (typeof payload?.token !== 'string' || payload.token.length === 0) throw new Error(t('error.tokenInvalid'));
  cachedToken = payload.token;
  return cachedToken;
}
/** Every control route gets one minute: long enough for a slow refresh, short enough to retry. */
const REQUEST_TIMEOUT_MS = 60000;
const LIST_REQUEST_TIMEOUT_MS = 60000;
async function request(path, body, options) {
  const timeoutMs = Number.isFinite(options?.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const outer = options?.signal;
  const forwardAbort = () => { controller.abort(); };
  if (outer !== undefined) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', forwardAbort, { once: true });
  }
  // A request that never answers must not leave its row spinning forever: the deadline aborts
  // the fetch and surfaces a retryable timeout error instead.
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const send = async () => {
    let token;
    let response;
    let text;
    try {
      token = await controlToken(controller.signal);
      const headers = { 'content-type': 'application/json' };
      if (typeof token === 'string' && token.length > 0) headers[TOKEN_HEADER] = token;
      response = await fetch(ENDPOINT + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch (cause) {
      if (timedOut) {
        const failure = new Error(t('error.timeout', { seconds: Math.max(1, Math.round(timeoutMs / 1000)) }));
        failure.code = 'timeout';
        throw failure;
      }
      // A handshake failure already carries its own status and localized message.
      if (typeof cause?.status === 'number') throw cause;
      const failure = new Error(t('error.network', { message: String(cause?.message ?? cause) }));
      failure.cause = cause;
      throw failure;
    }
    let payload;
    try { payload = text.length === 0 ? {} : JSON.parse(text); } catch { payload = {}; }
    return { response, payload };
  };
  try {
    let result = await send();
    if (result.response.status === 403) {
      // The host rotated its token, or this page never had one: take the authoritative token once and retry.
      cachedToken = undefined;
      handshakePreferred = true;
      result = await send();
    }
    if (!result.response.ok) {
      const hostError = result.payload?.error;
      const message = typeof hostError === 'string'
        ? hostError
        : (typeof hostError?.message === 'string' ? hostError.message : 'HTTP ' + result.response.status);
      const failure = new Error(message);
      failure.status = result.response.status;
      failure.error = hostError;
      throw failure;
    }
    return result.payload;
  } finally {
    clearTimeout(timer);
    if (outer !== undefined) outer.removeEventListener('abort', forwardAbort);
  }
}

/**
 * One module-level snapshot both halves of the UI read: the tab and the detail section must see the same rows and
 * the same cached version lists, otherwise expanding the same package twice would ask the host twice.
 */
const store = {
  overview: undefined,
  overviewPhase: 'idle',
  overviewError: undefined,
  rows: new Map(),
  current: new Map(),
  listeners: new Set(),
};
const notify = () => { for (const listener of [...store.listeners]) listener(); };
/** Whether one row is this very bundle: switching it unloads the half that draws the page. */
const isSelfRow = name => {
  const self = store.overview?.self;
  return typeof self === 'string' && self !== '' && self === name;
};
const subscribe = listener => { store.listeners.add(listener); return () => { store.listeners.delete(listener); }; };
/** A minimal subscription: re-render on any store change; the snapshots are small and the reads are cheap. */
function useStore() {
  const [, setTick] = React.useState(0);
  React.useEffect(() => subscribe(() => { setTick(value => value + 1); }), []);
  return store;
}
const normalizeOverview = payload => {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  return { ...(payload ?? {}), rows: [...rows].sort((a, b) => String(a?.name ?? '').localeCompare(String(b?.name ?? ''))) };
};
async function loadOverview(options) {
  const refresh = options !== undefined && options.refresh === true;
  if (!refresh && store.overviewPhase === 'loading') return store.overview;
  if (!refresh && store.overviewPhase === 'done') return store.overview;
  store.overviewPhase = 'loading';
  store.overviewError = undefined;
  notify();
  try {
    const payload = await request('/overview' + (refresh ? '?refresh=1' : ''));
    store.overview = normalizeOverview(payload);
    store.overviewPhase = 'done';
    notify();
    return store.overview;
  } catch (error) {
    // A failed refresh keeps the list it already had; only a first read becomes an error page.
    store.overviewPhase = store.overview === undefined ? 'error' : 'done';
    store.overviewError = error;
    notify();
    return undefined;
  }
}
/** The three sources the version list can show; an unknown value keeps the previous choice. */
const VERSION_VIEWS = ['all', 'tags', 'commits'];
/** The most rows one read may ask for, matching the host's own ceiling. */
const MAX_LIST_VERSIONS = 500;
const viewOf = value => (typeof value === 'string' && VERSION_VIEWS.includes(value) ? value : undefined);
/** The newest read per row wins: a slow answer for a branch, view or limit the page has left behind
 * must not overwrite the selection the person clicked after it. */
let loadSeq = 0;
/** The request each row is waiting on, so a newer read cancels the one it replaces. */
const inflight = new Map();
async function loadVersions(name, options) {
  const refresh = options !== undefined && options.refresh === true;
  const branch = typeof options?.branch === 'string' && options.branch !== '' ? options.branch : undefined;
  const previous = store.rows.get(name);
  // The display choice is remembered per row; a caller that only refreshes keeps it.
  const view = viewOf(options?.view) ?? viewOf(previous?.view) ?? 'all';
  // "Show more" belongs to one source: a refresh keeps it, while switching branch or view starts
  // again at the configured page size instead of silently reading an expanded list.
  const sameSource = previous !== undefined && previous.branch === branch && previous.view === view;
  const requestedLimit = Number.isInteger(options?.limit) && options.limit > 0 ? options.limit : undefined;
  const limit = requestedLimit ?? (sameSource ? previous.limit : undefined);
  // A different branch, view or limit is a different list: only the same read counts as loaded.
  if (!refresh && previous !== undefined && previous.phase === 'done'
    && previous.branch === branch && previous.view === view && previous.limit === limit) return previous.list;
  if (!refresh && previous !== undefined && previous.phase === 'loading'
    && previous.branch === branch && previous.view === view && previous.limit === limit) return undefined;
  const seq = ++loadSeq;
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
  const waiting = inflight.get(name);
  if (waiting?.controller !== undefined) { try { waiting.controller.abort(); } catch { /* already gone */ } }
  inflight.set(name, { seq, controller });
  store.rows.set(name, { phase: 'loading', list: previous?.list, error: undefined, checkedAt: previous?.checkedAt, branch, view, limit, seq });
  notify();
  // Paint what the host already has on disk before asking the remote: a restarted page shows the
  // last known versions (with the row's spinner) instead of "not checked yet" until the read ends.
  try {
    if (!refresh && previous === undefined) {
      const cached = await requestCachedList(name, branch, view, limit, controller?.signal);
      const current = store.rows.get(name);
      if (cached !== undefined && current !== undefined && current.phase === 'loading'
        && current.seq === seq && current.branch === branch && current.view === view && current.limit === limit && current.list === undefined) {
        store.rows.set(name, { ...current, list: cached });
        notify();
      }
    }
    try {
      const query = '?name=' + encodeURIComponent(name)
        + (refresh ? '&refresh=1' : '')
        + (branch === undefined ? '' : '&branch=' + encodeURIComponent(branch))
        + '&view=' + encodeURIComponent(view)
        + (limit === undefined ? '' : '&limit=' + String(limit));
      const list = await request('/versions' + query, undefined, { signal: controller?.signal, timeoutMs: LIST_REQUEST_TIMEOUT_MS });
      // A newer read for this row has started (another branch, view or limit). This answer describes
      // what the page has left behind, so it must not replace the current selection.
      const settled = store.rows.get(name);
      if (settled === undefined || settled.seq !== seq) return list;
      store.rows.set(name, { phase: 'done', list, error: undefined, checkedAt: Date.now(), branch, view, limit, seq });
      notify();
      return list;
    } catch (error) {
      // Whatever the row was painting (a previous list or the stale paint) stays visible next to the
      // error, so a failed refresh does not blank what the profile already knew.
      const current = store.rows.get(name);
      if (current === undefined || current.seq !== seq) return undefined;
      store.rows.set(name, { phase: 'error', list: current?.list, error, checkedAt: Date.now(), branch, view, limit, seq });
      notify();
      return undefined;
    }
  } finally {
    const current = inflight.get(name);
    if (current !== undefined && current.seq === seq) inflight.delete(name);
  }
}
/** The last list the host read for this row, whatever its age; undefined when it has none. */
async function requestCachedList(name, branch, view, limit, signal) {
  const query = '?name=' + encodeURIComponent(name) + '&stale=1'
    + (branch === undefined ? '' : '&branch=' + encodeURIComponent(branch))
    + '&view=' + encodeURIComponent(view)
    + (limit === undefined ? '' : '&limit=' + String(limit));
  try {
    return await request('/versions' + query, undefined, { signal });
  } catch {
    // A missing cache is an ordinary answer, not a failure worth showing.
    return undefined;
  }
}

/** `[全部检查]` runs two at a time: git ls-remote per repository is slow and the host queues the rest. */
async function checkAll(names, concurrency) {
  const queue = [...(Array.isArray(names) ? names : [])];
  const width = Math.max(1, concurrency === undefined ? 2 : concurrency);
  const worker = async () => {
    while (queue.length > 0) {
      const name = queue.shift();
      if (name === undefined) return;
      await loadVersions(name, { refresh: true });
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, Math.max(1, queue.length)) }, worker));
}
/** The version a row is on: the last successful switch wins until the overview agrees again. */
const currentOf = row => {
  const switched = store.current.get(row?.name);
  if (switched !== undefined) return switched;
  return { version: row?.version, commit: row?.installedCommit };
};
/**
 * Point a row's list at the version a switch just installed. The list needs no re-read: only the
 * "current" marker moves, and leaving the old flag behind made two rows read as current.
 */
function markListCurrent(name, target) {
  const entry = store.rows.get(name);
  if (entry === undefined || entry.list === undefined || target === undefined) return;
  const commit = typeof target.commit === 'string' && target.commit !== '' ? target.commit : undefined;
  const version = typeof target.version === 'string' && target.version !== '' ? target.version : undefined;
  store.rows.set(name, {
    ...entry,
    list: {
      ...entry.list,
      installedVersion: version ?? null,
      installedCommit: commit ?? null,
      versions: entry.list.versions.map(row => ({
        ...row,
        installed: commit !== undefined ? row.commit === commit : row.version === version,
      })),
    },
  });
}
async function afterSwitch(name, target) {
  if (target !== undefined && typeof target.version === 'string') {
    store.current.set(name, { version: target.version, commit: target.commit });
    markListCurrent(name, target);
  }
  notify();
  // The list on screen is the branch the switch came from, and its rows did not change; re-reading
  // it would only cost another remote fetch for the same answer. Only the profile row is refreshed.
  await loadOverview({ refresh: true });
}

/**
 * Progress stream. EventSource cannot send a header, so the token travels in the query string (CONTRACT §3.6).
 * The connection is lazy: nothing is opened until a switch is running, and it is closed as soon as that switch
 * settles, because otherwise every open tab would hold an idle SSE socket forever.
 */
const RECONNECT_MS = [1000, 2000, 5000];
const events = { source: undefined, requestId: undefined, handler: undefined, attempt: 0, timer: undefined };
function closeEvents() {
  if (events.timer !== undefined) { clearTimeout(events.timer); events.timer = undefined; }
  const source = events.source;
  events.source = undefined;
  events.requestId = undefined;
  events.handler = undefined;
  events.attempt = 0;
  if (source !== undefined) { try { source.close(); } catch { /* already closed */ } }
}
function scheduleReconnect() {
  if (events.requestId === undefined) return;
  const delay = RECONNECT_MS[Math.min(events.attempt, RECONNECT_MS.length - 1)];
  events.attempt += 1;
  events.timer = setTimeout(() => { events.timer = undefined; void connectEvents(); }, delay);
}
async function connectEvents() {
  const requestId = events.requestId;
  if (requestId === undefined || typeof EventSource === 'undefined') return;
  let token;
  try { token = await controlToken(); } catch { scheduleReconnect(); return; }
  if (events.requestId !== requestId) return;
  const source = new EventSource(ENDPOINT + '/events?token=' + encodeURIComponent(token));
  events.source = source;
  source.addEventListener('message', event => {
    let payload;
    try { payload = JSON.parse(event.data); } catch { return; }
    if (payload?.type === 'ready') { events.attempt = 0; return; }
    if (events.source !== source) return;
    if (typeof events.handler === 'function') events.handler(payload);
  });
  source.addEventListener('error', () => {
    if (events.source !== source) return;
    events.source = undefined;
    try { source.close(); } catch { /* already closed */ }
    // EventSource cannot see the status, so a refused token looks like any broken stream: ask for a fresh one.
    cachedToken = undefined;
    handshakePreferred = true;
    scheduleReconnect();
  });
}
function openEvents(requestId, handler) {
  closeEvents();
  if (typeof EventSource === 'undefined') return;
  events.requestId = requestId;
  events.handler = handler;
  events.attempt = 0;
  void connectEvents();
}

const h = React.createElement;
const asText = value => (value === undefined || value === null ? '' : String(value));
const trOf = props => (typeof props?.t === 'function' ? props.t : t);
/** Read the ref a pinned-in-place spec carries (`git+https://…git#<ref>`); semver pins are not a branch. */
const refFromSpec = spec => {
  if (typeof spec !== 'string') return '';
  const hash = spec.indexOf('#');
  if (hash < 0) return '';
  const tail = spec.slice(hash + 1).trim();
  return tail.startsWith('semver:') ? '' : tail;
};
/**
 * How a row was installed, in the words the host's data supports: a saved pinned commit, an explicit ref in the
 * spec, an untagged repository, or the default branch. It never invents a branch name the data does not carry.
 */
const sourceMarker = (row, list) => {
  const pinned = row?.git?.pinned;
  if (typeof pinned === 'string' && pinned.length > 0) return { key: 'source.pinned', params: { sha: shortSha(pinned) }, tone: 'neutral' };
  // Overview rows carry the saved spec as `spec`; a bundle page's own view calls it `source`.
  const ref = refFromSpec(row?.spec ?? row?.source);
  if (ref.length > 0) return { key: 'source.branch', params: { ref }, tone: 'neutral' };
  if (list !== undefined && list !== null && list.hasTags === false) return { key: 'source.untagged', tone: 'neutral' };
  if (typeof row?.installedCommit === 'string' && row.installedCommit.length > 0) return { key: 'source.default', tone: 'neutral' };
  return { key: 'source.git', tone: 'neutral' };
};

function buttonOf(spec, children) {
  const rest = { ...spec };
  const key = rest.key;
  const variant = rest.variant ?? 'ghost';
  const inline = rest.inline === true;
  delete rest.key;
  delete rest.variant;
  delete rest.inline;
  return h('button', {
    key,
    type: 'button',
    className: 'gitv-btn',
    'data-variant': variant,
    ...(inline ? { 'data-inline': 'true' } : {}),
    ...rest,
  }, children);
}
const badgeOf = (text, tone) => h('span', { className: 'gitv-badge', ...(tone === undefined || tone === 'neutral' ? {} : { 'data-tone': tone }) }, text);
const spinnerOf = () => h('span', { className: 'gitv-spinner', 'aria-hidden': true });
const noteOf = (text, tone) => h('p', { className: 'gitv-note', ...(tone === undefined ? {} : { 'data-tone': tone }) }, text);
/** The same-repository packages of one row: name, installed version, commit and sync state. */
function SatelliteList(props) {
  const { row } = props;
  const tr = trOf(props);
  const list = Array.isArray(row?.satellites) ? row.satellites : [];
  if (list.length === 0) return null;
  return h('div', { className: 'gitv-satellites', 'aria-label': tr('aria.satellites', { name: asText(row?.name) }) }, [
    h('span', { key: 'title', className: 'gitv-sat-title' }, tr('sat.title')),
    h('ul', { key: 'list', className: 'gitv-sat-list' }, list.map(satellite => {
      const version = satellite?.version;
      const tone = version === null || version === undefined ? 'missing' : (satellite?.synced === true ? 'synced' : 'behind');
      const label = tone === 'missing' ? tr('sat.missing') : tone === 'synced' ? tr('sat.synced') : tr('sat.behind');
      const commit = shortSha(satellite?.installedCommit);
      return h('li', { key: asText(satellite?.name), className: 'gitv-sat', title: tr('sat.hint') }, [
        h('span', { key: 'name', className: 'gitv-sat-name' }, asText(satellite?.name)),
        h('span', { key: 'version', className: 'gitv-muted' }, tr('installed', { version: asText(version ?? '—') })),
        commit.length === 0 ? null : h('span', { key: 'sha', className: 'gitv-muted' }, commit),
        h('span', {
          key: 'badge',
          className: 'gitv-badge',
          ...(tone === 'synced' ? {} : { 'data-tone': tone === 'missing' ? 'danger' : 'warn' }),
        }, label),
      ]);
    })),
  ]);
}


/**
 * The unfolded version list. Its empty, loading and failed states are separate on purpose: a failed read must not
 * look like a repository without tags, and a partial list must say what is missing instead of hiding the failure.
 */
function VersionList(props) {
  const { row, entry, t: tr, onSwitch } = props;
  const loadingNote = h('p', { key: 'loading', className: 'gitv-note gitv-live', 'aria-live': 'polite' }, [spinnerOf(), ' ', tr('list.loading')]);
  if (entry === undefined) return loadingNote;
  const list = entry.list;
  const failed = entry.phase === 'error';
  const retryButton = () => buttonOf({ key: 'retry', inline: true, variant: 'outline', onClick: () => { void loadVersions(row.name, { refresh: true, branch: entry.branch, view: entry.view }); } }, tr('action.retry'));
  if (list === undefined) {
    if (!failed) return loadingNote;
    return h('div', { className: 'gitv-note', 'data-tone': 'error', role: 'status' }, [
      tr('list.error', { reason: asText(entry.error?.message ?? entry.error) }), ' ', retryButton(),
    ]);
  }
  const loading = entry.phase === 'loading';
  const versions = sortVersions(list?.versions);
  const children = [];
  // The branch switcher a git GUI offers: reading one branch explicitly is the way back to a
  // branch the automatic plan stopped following after a switch pinned the spec to a commit.
  const heads = Array.isArray(list?.heads) ? list.heads : [];
  // Which sources the list shows. Only a repository with releases has anything to choose: a
  // tagless one reads the same commits in every view.
  const view = viewOf(entry?.view) ?? viewOf(list?.view) ?? 'all';
  if (list?.hasTags === true) {
    children.push(h('div', { key: 'views', className: 'gitv-branchbar' }, [
      h('span', { key: 'label', className: 'gitv-branchbar-label' }, tr('view.label')),
      h('select', {
        key: 'select',
        className: 'gitv-select',
        value: view,
        'aria-label': tr('aria.viewOf', { name: row.name }),
        onChange: event => { void loadVersions(row.name, { branch: entry?.branch, view: event.target.value }); },
      }, [
        h('option', { key: 'all', value: 'all' }, tr('view.all')),
        h('option', { key: 'tags', value: 'tags' }, tr('view.tags')),
        h('option', { key: 'commits', value: 'commits' }, tr('view.commits')),
      ]),
    ]));
  }
  if (heads.length > 1 && view !== 'tags') {
    const selected = typeof list?.requestedBranch === 'string' ? list.requestedBranch : '';
    // Name the branches the automatic plan actually read, so "automatic" is not a mystery.
    const tracked = (Array.isArray(list?.branches) ? list.branches : []).slice(0, 3);
    const autoLabel = tracked.length === 0 ? tr('branch.auto') : tr('branch.autoWith', { names: tracked.join(' / ') });
    children.push(h('div', { key: 'branches', className: 'gitv-branchbar' }, [
      h('span', { key: 'label', className: 'gitv-branchbar-label' }, tr('branch.label')),
      h('select', {
        key: 'select',
        className: 'gitv-select',
        value: selected,
        'aria-label': tr('aria.branchOf', { name: row.name }),
        onChange: event => { void loadVersions(row.name, { branch: event.target.value, view }); },
      }, [
        h('option', { key: 'auto', value: '' }, autoLabel),
        ...heads.map(name => h('option', { key: name, value: name }, name === list.defaultBranch ? tr('branch.default', { name }) : name)),
      ]),
    ]));
  }
  if (loading) children.push(loadingNote);
  if (failed) {
    children.push(h('p', { key: 'failed', className: 'gitv-note', 'data-tone': 'error', role: 'status' }, [
      tr('list.error', { reason: asText(entry.error?.message ?? entry.error) }), ' ', retryButton(),
    ]));
  }
  if (list?.failure !== null && list?.failure !== undefined) {
    children.push(noteOf(tr(versions.length > 0 ? 'list.partial' : 'list.error', { reason: failureText(list.failure, tr) }), 'error'));
  }
  if (versions.length === 0) {
    children.push(noteOf(tr('list.empty')));
  } else {
    children.push(h('ul', { key: 'list', className: 'gitv-version-list', 'aria-label': tr('aria.versionsOf', { name: row.name }) },
      versions.map(version => h(VersionRow, { key: String(version?.version ?? '') + ':' + shortSha(version?.commit), row, version, current: currentOf(row), t: tr, onSwitch }))));
    if (typeof list?.omitted === 'number' && list.omitted > 0) children.push(noteOf(tr('list.omitted', { count: list.omitted })));
    if (list?.hasTags === false) children.push(noteOf(tr('list.noTags')));
    // "Show more" doubles this read's row limit; the saved maxVersions stays the starting point.
    const shownLimit = Number.isInteger(list?.limit) && list.limit > 0 ? list.limit : 10;
    if (list?.more === true && shownLimit < MAX_LIST_VERSIONS) {
      const nextLimit = Math.min(MAX_LIST_VERSIONS, Math.max(shownLimit * 2, shownLimit + 10));
      children.push(h('div', { key: 'more', className: 'gitv-more' }, buttonOf({
        variant: 'outline',
        disabled: loading,
        onClick: () => { void loadVersions(row.name, { branch: entry.branch, view, limit: nextLimit }); },
      }, tr('action.more'))));
    }
  }
  return h('div', null, children);
}

/** One version row: number, channel, date, sha, compatibility, the installed marker, and the switch control. */
function VersionRow(props) {
  const { row, version, current, t: tr, onSwitch } = props;
  const channel = versionBadge(version);
  // A branch row names the branch it was read from: two branches can carry the same version.
  const channelText = channel.channel === 'branch' && typeof version?.branch === 'string' && version.branch !== ''
    ? tr('channel.branchNamed', { ref: version.branch })
    : tr(channel.key);
  const compatibility = compatibilityOf(version);
  // The list can be older than a switch that just changed the installed version, so the current
  // facts decide the marker (commit first, version second) instead of the row's cached flag.
  const currentCommit = typeof current?.commit === 'string' && current.commit !== '' ? current.commit : undefined;
  const currentVersion = typeof current?.version === 'string' && current.version !== '' ? current.version : undefined;
  const installed = currentCommit !== undefined
    ? version?.commit === currentCommit
    : currentVersion !== undefined
      ? version?.version === currentVersion
      : version?.installed === true;
  const blocked = switchBlockedReason(row, { ...version, installed });
  const meta = [];
  const date = dateText(version?.publishedAt);
  if (date.length > 0) meta.push(date);
  const sha = shortSha(version?.commit);
  if (sha.length > 0) meta.push(h('span', { key: 'sha', title: asText(version?.commit) }, sha));
  const tags = [
    badgeOf(channelText),
    compatibility.kind === 'compatible' ? badgeOf(tr('compat.compatible')) : null,
    compatibility.kind === 'incompatible' ? badgeOf(tr('compat.incompatible'), 'danger') : null,
    compatibility.kind === 'unknown' ? badgeOf(tr('compat.unknown'), 'warn') : null,
    installed ? badgeOf(tr('current'), 'strong') : null,
  ];
  return h('li', { className: 'gitv-vrow', 'data-version': asText(version?.version) }, [
    h('div', { key: 'main', className: 'gitv-vmain' }, [
      h('span', { key: 'num', className: 'gitv-vnum', 'data-old': installed ? '' : undefined }, asText(version?.version)),
      ...tags,
      h('span', { key: 'meta', className: 'gitv-vmeta' }, meta),
    ]),
    installed
      ? null
      : h('span', { key: 'action', className: 'gitv-vaction' }, buttonOf({
        variant: 'outline',
        disabled: blocked !== null,
        title: blocked === null ? undefined : tr('switch.blocked.' + blocked),
        'aria-label': tr('aria.switchTo', { name: row.name, version: asText(version?.version) }),
        onClick: () => onSwitch(version),
      }, tr('action.switch'))),
  ]);
}

/** One plugin row of the tab: identity, source, the summary line, and the unfolding list. */
function GitRowView(props) {
  const { row } = props;
  const tr = trOf(props);
  const snap = useStore();
  const [expanded, setExpanded] = React.useState(false);
  const [dialog, setDialog] = React.useState(undefined);
  const entry = snap.rows.get(row.name);
  const current = currentOf(row);
  const marker = sourceMarker(row, entry?.list);
  // A freshly opened page has no per-row state: load what the host already knows (its memory or
  // persisted list) instead of leaving every row at "not checked yet" until someone clicks.
  React.useEffect(() => {
    if (store.rows.get(row.name) === undefined) void loadVersions(row.name);
  }, [row.name]);
  const loading = entry !== undefined && entry.phase === 'loading';
  const summary = entry === undefined ? summaryOf(undefined, tr) : (entry.list !== undefined ? summaryOf(entry.list, tr) : summaryOf(undefined, tr));
  // The list already on screen decides the hint, so a folded row costs no extra remote read.
  const update = entry?.list === undefined ? null : updateOf(entry.list, current);
  const toggle = () => {
    setExpanded(!expanded);
    if (!expanded && entry === undefined) void loadVersions(row.name);
  };
  return h('article', { className: 'gitv-card gitv-row', 'data-package': asText(row.name) }, [
    h('div', { key: 'head', className: 'gitv-row-head' }, [
      h('div', { key: 'main', className: 'gitv-row-main' }, [
        h('span', { key: 'name', className: 'gitv-name', title: asText(row.name) }, asText(row.name)),
        h('span', { key: 'installed', className: 'gitv-muted' }, tr('installed', { version: asText(current.version) })),
        badgeOf(tr(marker.key, marker.params), marker.tone),
        update === null || update === undefined
          ? null
          : h('span', {
            key: 'update',
            className: 'gitv-badge',
            'data-tone': 'accent',
            title: tr('update.hint'),
            'aria-label': tr('aria.update', { name: asText(row.name), version: asText(update.version) }),
          }, tr('update.available', { version: asText(update.version) })),
        typeof row.title === 'string' && row.title.length > 0 ? h('span', { key: 'title', className: 'gitv-muted' }, row.title) : null,
      ]),
      h('div', { key: 'side', className: 'gitv-row-side' }, [
        loading ? spinnerOf() : null,
        // Re-reading one repository ignores the short-lived remote cache, so a branch that moved
        // shows up without checking every plugin in the tab.
        buttonOf({
          key: 'check',
          disabled: loading,
          onClick: () => { setExpanded(true); void loadVersions(row.name, { refresh: true, view: entry?.view }); },
        }, tr('action.recheck')),
        buttonOf({
          'aria-expanded': expanded,
          'aria-label': tr('aria.toggleRow', { name: asText(row.name) }),
          onClick: toggle,
        }, [tr('action.switchVersions'), h('span', { key: 'chev', className: 'gitv-chevron', 'aria-hidden': true })]),
      ]),
    ]),
    h('p', { key: 'summary', className: 'gitv-summary' }, summary),
    h(SatelliteList, { key: 'satellites', row, t: tr }),
    typeof row.satelliteWarning === 'string' && row.satelliteWarning.length > 0
      ? noteOf(tr('sat.warning', { reason: row.satelliteWarning }), 'warn')
      : null,
    row.error !== null && row.error !== undefined
      ? noteOf(tr('row.error', { reason: asText(row.error.message ?? row.error.code) }), 'error')
      : null,
    // A failed check stays visible while the row is folded; otherwise the click would look like nothing happened.
    !expanded && entry !== undefined && entry.phase === 'error'
      ? h('div', { key: 'check-error', className: 'gitv-note', 'data-tone': 'error', role: 'status' }, [
        tr('list.error', { reason: asText(entry.error?.message ?? entry.error) }), ' ',
        buttonOf({ key: 'retry', inline: true, variant: 'outline', onClick: () => { void loadVersions(row.name, { refresh: true, view: entry?.view }); } }, tr('action.retry')),
      ])
      : null,
    expanded ? h(VersionList, { key: 'versions', row, entry, t: tr, onSwitch: version => setDialog(version) }) : null,
    dialog === undefined ? null : h(SwitchDialog, {
      key: 'dialog',
      row,
      version: dialog,
      t: tr,
      onClose: () => setDialog(undefined),
      onSettled: (name, target) => { void afterSwitch(name, target); },
    }),
  ]);
}

/** The `plugins.tab` entry: header line, one row per Git-sourced dependency, and the empty state. */
function GitVersionsTab(props) {
  const tr = trOf(props);
  const snap = useStore();
  const [busy, setBusy] = React.useState(false);
  // This tab is the list of installs: re-read the profile on every mount so a bundle added or
  // removed from the plugin manager never lingers here as a stale row.
  React.useEffect(() => { void loadOverview({ refresh: true }); }, []);
  const overview = snap.overview;
  const rows = Array.isArray(overview?.rows) ? overview.rows : [];
  const phase = snap.overviewPhase;
  const headText = rows.length === 0
    ? ''
    : (typeof overview?.fetchedAt === 'number'
      ? tr('head.count', { count: rows.length, when: formatRelativeTime(overview.fetchedAt, undefined, tr) })
      : tr('head.countNever', { count: rows.length }));
  const runAll = async () => {
    setBusy(true);
    try { await checkAll(rows.map(row => row.name)); } finally { setBusy(false); }
  };
  const header = h('div', { className: 'gitv-head' }, [
    h('span', { key: 'text', className: 'gitv-head-text' }, headText),
    h('div', { key: 'actions', className: 'gitv-actions' }, phase === 'error' || rows.length === 0
      ? []
      : [buttonOf({
          variant: 'outline',
          disabled: busy,
          'aria-busy': busy,
          onClick: () => { void runAll(); },
        }, [busy ? spinnerOf() : null, tr('action.checkAll')])]),
  ]);
  let body;
  if (phase === 'error') {
    body = h('div', { className: 'gitv-card gitv-row', role: 'status' }, [
      noteOf(tr('overview.error', { reason: asText(snap.overviewError?.message ?? snap.overviewError) }), 'error'),
    ]);
  } else if (phase !== 'done' && overview === undefined) {
    body = h('p', { className: 'gitv-note gitv-live', 'aria-live': 'polite' }, [spinnerOf(), ' ', tr('list.loading')]);
  } else if (rows.length === 0) {
    body = h('div', { className: 'gitv-empty' }, [
      h('h4', { key: 'title' }, tr('empty.title')),
      h('p', { key: 'hint' }, tr('empty.hint')),
      buttonOf({ key: 'refresh', variant: 'outline', onClick: () => { void loadOverview({ refresh: true }); } }, tr('action.refresh')),
    ]);
  } else {
    body = h('div', { className: 'gitv-rows' }, rows.map(row => h(GitRowView, { key: asText(row.name), row, t: tr })));
  }
  return h('div', { className: 'gitv-root', 'data-git-versions-tab': true }, [header, body, h(CacheBar, { key: 'cache', t: tr })]);
}

/**
 * The maintenance row under the tab: what the bare-repository cache holds, the folder it lives in,
 * and the two actions the host offers for it. Opening the folder is the platform file manager's
 * job; clearing drops the repositories and the in-process tag cache together.
 */
function CacheBar(props) {
  const tr = trOf(props);
  const [info, setInfo] = React.useState(undefined);
  const [busy, setBusy] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [error, setError] = React.useState('');
  const [status, setStatus] = React.useState('');
  const load = React.useCallback(async () => {
    try {
      setInfo(await request('/cache'));
      setError('');
    } catch (cause) {
      setError(asText(cause?.message ?? cause));
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const run = async path => {
    setBusy(true);
    setStatus('');
    try {
      const payload = await request(path, {});
      if (path === '/cache/clear') {
        setInfo(payload);
        setConfirming(false);
        setStatus(tr('cache.cleared'));
      } else {
        setStatus(tr('cache.opened'));
        await load();
      }
      setError('');
    } catch (cause) {
      setError(asText(cause?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };
  const known = info !== undefined;
  const summary = known
    ? tr('cache.summary', { size: formatBytes(info.bytes), count: asText(info.repositories), limit: formatBytes(info.maxBytes) })
    : tr('cache.loading');
  return h('section', { className: 'gitv-cache', 'aria-label': tr('cache.title'), 'data-git-versions-cache': true }, [
    h('div', { key: 'head', className: 'gitv-section-head' }, [
      h('h4', { key: 'title', className: 'gitv-section-title' }, tr('cache.title')),
      h('div', { key: 'actions', className: 'gitv-actions' }, [
        buttonOf({ key: 'open', disabled: busy, onClick: () => { void run('/cache/open'); } }, tr('action.openCache')),
        buttonOf({
          key: 'clear',
          variant: 'outline',
          disabled: busy || !known || info.repositories === 0,
          onClick: () => { setConfirming(true); setStatus(''); },
        }, tr('action.clearCache')),
      ]),
    ]),
    h('p', { key: 'summary', className: 'gitv-cache-line' }, [
      known ? null : spinnerOf(),
      known ? null : ' ',
      summary,
    ]),
    !known || typeof info.dir !== 'string' || info.dir.length === 0
      ? null
      : h('p', { key: 'dir', className: 'gitv-cache-dir', title: info.dir }, tr('cache.dir', { path: info.dir })),
    confirming ? h('div', { key: 'confirm', className: 'gitv-cache-confirm' }, [
      h('p', { key: 'text' }, tr('cache.confirm')),
      h('div', { key: 'actions', className: 'gitv-actions' }, [
        buttonOf({ key: 'ok', variant: 'primary', disabled: busy, onClick: () => { void run('/cache/clear'); } }, [
          busy ? spinnerOf() : null,
          tr('cache.clearConfirm'),
        ]),
        buttonOf({ key: 'cancel', disabled: busy, onClick: () => setConfirming(false) }, tr('action.cancel')),
      ]),
    ]) : null,
    status.length === 0 ? null : h('p', { key: 'status', className: 'gitv-statusline', 'data-tone': 'success', role: 'status' }, status),
    error.length === 0 ? null : noteOf(tr('cache.error', { reason: error }), 'error'),
  ]);
}

/**
 * The detail-page section. A bundle page only gets it when the overview lists that package as Git-sourced, so a
 * registry bundle's page stays untouched; the overview read is cached, so opening several pages asks the host once.
 */
function GitVersionsDetailSection(props) {
  const tr = trOf(props);
  const snap = useStore();
  const subject = props?.subject;
  const name = subject?.kind === 'bundle' ? subject?.pkg?.name : undefined;
  React.useEffect(() => {
    if (typeof name === 'string' && name.length > 0) void loadOverview({ refresh: true });
  }, [name]);
  if (typeof name !== 'string' || name.length === 0) return null;
  const rows = Array.isArray(snap.overview?.rows) ? snap.overview.rows : [];
  const row = rows.find(item => item?.name === name);
  if (row === undefined) return null;
  return h(DetailBody, { key: name, row, t: tr });
}

function DetailBody(props) {
  const { row } = props;
  const tr = trOf(props);
  const snap = useStore();
  const [open, setOpen] = React.useState(false);
  const [dialog, setDialog] = React.useState(undefined);
  const entry = snap.rows.get(row.name);
  const current = currentOf(row);
  const check = () => {
    setOpen(true);
    void loadVersions(row.name, { refresh: true, view: entry?.view });
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && entry === undefined) void loadVersions(row.name);
  };
  // Reading the list here costs nothing when the tab already read it, and lets the section say
  // "a newer version exists" without the person unfolding anything.
  React.useEffect(() => {
    if (store.rows.get(row.name) === undefined) void loadVersions(row.name);
  }, [row.name]);
  const update = entry?.list === undefined ? null : updateOf(entry.list, current);
  const commit = shortSha(current.commit);
  const marker = sourceMarker(row, entry?.list);
  const markerText = marker === undefined ? '' : (typeof marker === 'string' ? marker : tr(marker.key, marker.params));
  // A pinned row already names the commit in its badge, so the sub-line does not repeat it.
  const pinned = marker !== undefined && marker !== null && typeof marker === 'object' && marker.key === 'source.pinned';
  const sub = [
    pinned ? '' : (commit.length === 0 ? tr('detail.noCommit') : tr('detail.currentCommit', { sha: commit })),
    markerText,
  ].filter(part => part.length > 0).join(' · ');
  return h('section', { className: 'gitv-section', 'aria-label': tr('detailTitle'), 'data-git-versions-detail': true }, [
    h('div', { key: 'head', className: 'gitv-section-head' }, [
      h('h4', { key: 'title', className: 'gitv-section-title' }, tr('detailTitle')),
      update === null || update === undefined
        ? null
        : h('span', {
          key: 'update',
          className: 'gitv-badge',
          'data-tone': 'accent',
          title: tr('update.hint'),
          'aria-label': tr('aria.update', { name: asText(row.name), version: asText(update.version) }),
        }, tr('update.available', { version: asText(update.version) })),
      h('div', { key: 'actions', className: 'gitv-actions' }, [
        buttonOf({ key: 'check', onClick: check }, entry?.list === undefined ? tr('action.checkOne') : tr('action.recheck')),
      ]),
    ]),
    row.error !== null && row.error !== undefined
      ? noteOf(tr('row.error', { reason: asText(row.error.message ?? row.error.code) }), 'error')
      : null,
    h(SatelliteList, { key: 'satellites', row, t: tr }),
    typeof row.satelliteWarning === 'string' && row.satelliteWarning.length > 0
      ? noteOf(tr('sat.warning', { reason: row.satelliteWarning }), 'warn')
      : null,
    // The card the page draws for registry versions, so a Git-sourced bundle reads the same: a
    // summary row carrying the installed version and commit, unfolding the switchable versions.
    h('div', { key: 'panel', className: 'gitv-panel' }, [
      h('button', {
        key: 'summary',
        type: 'button',
        className: 'gitv-panel-summary',
        'aria-expanded': open,
        onClick: toggle,
      }, [
        h('span', { key: 'text', className: 'gitv-panel-text' }, [
          h('span', { key: 'title', className: 'gitv-panel-title' }, tr('detail.currentVersion', { version: asText(current.version) })),
          h('span', { key: 'sub', className: 'gitv-panel-sub' }, sub),
        ]),
        h('span', { key: 'end', className: 'gitv-panel-end' }, [
          entry?.phase === 'loading' ? spinnerOf() : null,
          tr('action.switchVersions'),
          h('span', { key: 'chev', className: 'gitv-chevron', 'aria-hidden': true }),
        ]),
      ]),
      open
        ? h('div', { key: 'body', className: 'gitv-panel-body' }, [
          h(VersionList, { row, entry, t: tr, onSwitch: version => setDialog(version) }),
        ])
        : null,
    ]),
    dialog === undefined ? null : h(SwitchDialog, {
      key: 'dialog',
      row,
      version: dialog,
      t: tr,
      onClose: () => setDialog(undefined),
      onSettled: (name, target) => { void afterSwitch(name, target); },
    }),
  ]);
}

/**
 * One line per same-repository package that moved, was skipped, or failed. A switch reports them
 * beside the main bundle instead of folding them into a generic success.
 */
const satelliteNotesOf = (answer, tr) => {
  const list = Array.isArray(answer?.satellites) ? answer.satellites : [];
  const notes = [];
  let syncedSha = '';
  let failed = false;
  for (const item of list) {
    if (item?.skipped === true) { notes.push(tr('result.satelliteSkipped', { name: asText(item.name) })); continue; }
    if (item?.error !== null && item?.error !== undefined) {
      failed = true;
      notes.push(tr('result.satelliteFailed', { name: asText(item.name), message: asText(item.error.message ?? item.error.code) }));
    } else if (item?.unchanged !== true && typeof item?.to?.commit === 'string' && item.to.commit.length > 0) {
      syncedSha = shortSha(item.to.commit);
    }
    if (item?.rollback !== null && item?.rollback !== undefined) {
      notes.push(tr(item.rollback.ok === true ? 'result.satelliteRolledBack' : 'result.satelliteRollbackFailed', { name: asText(item.name) }));
    }
  }
  if (syncedSha.length > 0 && !failed) notes.push(tr('result.satelliteSynced', { sha: syncedSha }));
  for (const warning of Array.isArray(answer?.warnings) ? answer.warnings : []) notes.push(tr('result.warning', { text: asText(warning) }));
  return notes;
};

/** What a settled switch reads as. A restart-required answer is never reported as applied. */
const outcomeOf = (answer, target, current, translate) => {
  const tr = translate === undefined ? t : translate;
  if (answer === undefined || answer === null) return { tone: 'error', title: tr('result.failed'), detail: tr('failure.unknown') };
  const rollbackNote = (answer.rollback === null || answer.rollback === undefined)
    ? ''
    : (answer.rollback.ok === true ? tr('result.rolledBack') : tr('result.rollbackFailed'));
  const nextStep = typeof answer.nextStep === 'string' && answer.nextStep.length > 0 ? tr('result.nextStep.' + answer.nextStep) : '';
  const satelliteNotes = satelliteNotesOf(answer, tr).join(' ');
  if (answer.ok === true && answer.application !== 'failed' && answer.application !== 'cancelled') {
    if (answer.application === 'restart-required') {
      return {
        tone: 'warn',
        title: tr('result.restart', { version: asText(target?.version) }),
        detail: [tr('result.restartDetail'), satelliteNotes, nextStep].filter(part => part.length > 0).join(' '),
      };
    }
    return {
      tone: 'success',
      title: tr('result.success', { version: asText(target?.version) }),
      detail: [satelliteNotes, nextStep].filter(part => part.length > 0).join(' '),
    };
  }
  if (answer.application === 'cancelled') {
    return {
      tone: 'warn',
      title: tr('result.cancelled'),
      detail: [tr('result.cancelledDetail'), rollbackNote, satelliteNotes].filter(part => part.length > 0).join(' '),
    };
  }
  return {
    tone: 'error',
    title: tr('result.failed'),
    detail: [
      errorText(answer.error, tr),
      tr('result.detail', { version: asText(current?.version) }),
      rollbackNote,
      satelliteNotes,
      nextStep,
    ].filter(part => part.length > 0).join(' '),
  };
};

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
let dialogSeq = 0;
const newRequestId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
const portalOf = node => (typeof document === 'undefined' ? node : createPortal(node, document.body));

/**
 * The switch dialog: confirmation, the host's steps with its install log, the build-script approval gate, and the
 * outcome. It keeps its own request id so the SSE stream can drop events from any other switch running elsewhere.
 */
function SwitchDialog(props) {
  const { row, version, onClose, onSettled } = props;
  const tr = trOf(props);
  const current = currentOf(row);
  const compatibility = compatibilityOf(version);
  const [phase, setPhase] = React.useState('confirm');
  const [risked, setRisked] = React.useState(false);
  const [requiresRisk, setRequiresRisk] = React.useState(false);
  const [approved, setApproved] = React.useState({});
  const [pendingBuilds, setPendingBuilds] = React.useState([]);
  const [answer, setAnswer] = React.useState(undefined);
  const [failure, setFailure] = React.useState(undefined);
  const [logs, setLogs] = React.useState([]);
  const [step, setStep] = React.useState('installing');
  const [cancelState, setCancelState] = React.useState('idle');
  const [cancelNote, setCancelNote] = React.useState(undefined);
  const [logOpen, setLogOpen] = React.useState(false);
  const [satelliteSkips, setSatelliteSkips] = React.useState({});
  const satellites = Array.isArray(row?.satellites) ? row.satellites : [];
  const [titleId] = React.useState(() => { dialogSeq += 1; return 'gitv-dialog-title-' + String(dialogSeq); });
  const rootRef = React.useRef(null);
  // Captured during the render that the click schedules, while the trigger still holds focus.
  const openerRef = React.useRef(typeof document === 'undefined' ? null : document.activeElement);
  const requestRef = React.useRef(undefined);
  const phaseRef = React.useRef(phase);
  phaseRef.current = phase;
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  const settledRef = React.useRef(onSettled);
  settledRef.current = onSettled;

  const focusInside = () => {
    const root = rootRef.current;
    if (root === null) return;
    const target = root.querySelector('[data-gitv-autofocus]') ?? root;
    target.focus();
  };
  React.useEffect(() => {
    focusInside();
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        // A running switch belongs to the host; closing the view would only hide its progress.
        if (phaseRef.current !== 'running') closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = rootRef.current;
      if (root === null) return;
      const nodes = [...root.querySelectorAll(FOCUSABLE)];
      if (nodes.length === 0) { event.preventDefault(); root.focus(); return; }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && (document.activeElement === first || !nodes.includes(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !nodes.includes(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
  React.useEffect(() => { focusInside(); }, [phase]);
  React.useEffect(() => () => {
    closeEvents();
    const opener = openerRef.current;
    if (opener !== null && opener !== undefined && opener.isConnected === true && typeof opener.focus === 'function') opener.focus();
  }, []);

  const appendLog = text => {
    if (typeof text !== 'string' || text.length === 0) return;
    const lines = text.split('\n').filter(line => line.length > 0);
    if (lines.length === 0) return;
    setLogs(previous => [...previous, ...lines].slice(-60));
  };

  const settle = settled => {
    setAnswer(settled);
    setFailure(undefined);
    closeEvents();
    if (settled?.requiresRisk === true) {
      setRequiresRisk(true);
      setPhase('confirm');
      return;
    }
    const builds = Array.isArray(settled?.pendingBuilds) ? settled.pendingBuilds : [];
    if (builds.length > 0) {
      setPendingBuilds(builds);
      setApproved({});
      setPhase('builds');
      return;
    }
    setPhase('done');
    if (settled?.ok === true && typeof settledRef.current === 'function') {
      settledRef.current(row.name, { version: asText(version?.version), commit: version?.commit, application: settled.application });
    }
  };

  const run = async options => {
    const settings = options ?? {};
    const acceptRisk = settings.acceptRisk ?? risked;
    const builds = settings.approvedBuilds ?? pendingBuildSelection(pendingBuilds, approved).approved;
    const requestId = newRequestId();
    requestRef.current = requestId;
    setPhase('running');
    setStep('installing');
    setLogs([]);
    setAnswer(undefined);
    setFailure(undefined);
    setCancelState('idle');
    setCancelNote(undefined);
    openEvents(requestId, payload => {
      if (payload?.requestId !== requestId) return;
      if (payload.type === 'install-log') { appendLog(payload.text); return; }
      if (payload.type === 'install-state') {
        setStep(payload.phase === 'applying' ? 'applying' : payload.phase === 'cancelling' ? 'cancelling' : 'installing');
      }
    });
    const body = { name: row.name, version: asText(version?.version), acceptRisk: acceptRisk === true, requestId };
    if (typeof version?.commit === 'string' && version.commit.length > 0) body.commit = version.commit;
    // The branch this row was read from: the Host may not plan it any more, and without it the
    // target commit is not in the list the Host re-reads for the switch.
    if (typeof version?.branch === 'string' && version.branch !== '') body.branch = version.branch;
    if (builds.length > 0) body.approvedBuilds = builds;
    // Only the packages the person unchecked are left behind; the Host reads the plan itself, so
    // this list is a display hint rather than the switch's source of truth.
    const skippedSatellites = satellites.filter(item => satelliteSkips[item.name] === true).map(item => asText(item.name));
    if (skippedSatellites.length > 0) body.skipSatellites = skippedSatellites;
    // Switching this very bundle unloads the page that would draw the progress, so the note goes
    // onto <body> instead and outlives the module until the next activation removes it.
    const selfSwitch = isSelfRow(row.name);
    if (selfSwitch) showSelfUpdateOverlay(tr, asText(version?.version));
    try {
      const settled = await request('/switch', body);
      // Only a successful switch that removed the bundle is followed by the reload that clears the
      // note. Anything else (no-op, failure, restart pending) leaves this page in charge of it.
      const reloadComing = settled?.ok === true && settled?.removed === true && settled?.application !== 'restart-required';
      if (selfSwitch && !reloadComing) hideSelfUpdateOverlay();
      settle(settled);
    } catch (error) {
      closeEvents();
      if (selfSwitch) hideSelfUpdateOverlay();
      setFailure(error);
      setPhase('done');
    }
  };

  const cancel = async () => {
    const requestId = requestRef.current;
    if (requestId === undefined) return;
    setCancelState('requested');
    try {
      const reply = await request('/cancel', { requestId });
      if (reply?.status === 'too-late') { setCancelState('too-late'); setCancelNote(tr('dialog.cancelTooLate')); }
      else if (reply?.status === 'not-running') { setCancelState('idle'); setCancelNote(tr('dialog.cancelNotRunning')); }
      else setStep('cancelling');
    } catch (error) {
      setCancelState('idle');
      setCancelNote(asText(error?.message ?? error));
    }
  };

  const needsRisk = requiresRisk || compatibility.kind === 'incompatible';
  const selection = pendingBuildSelection(pendingBuilds, approved);
  const bodyParts = [];
  let footer = [];

  if (phase === 'confirm') {
    bodyParts.push(h('h2', { key: 'title', id: titleId, tabIndex: -1 }, tr('dialog.title', { version: asText(version?.version) })));
    bodyParts.push(h('p', { key: 'text' }, tr('dialog.transition', {
      from: asText(current.version),
      fromSha: shortSha(current.commit),
      to: asText(version?.version),
      toSha: shortSha(version?.commit),
    })));
    bodyParts.push(h('div', { key: 'versions', className: 'gitv-transition' }, [
      h('span', { key: 'from', 'data-old': true }, asText(current.version) + ' (' + shortSha(current.commit) + ')'),
      h('span', { key: 'arrow', className: 'gitv-arrow', 'aria-hidden': true }, '→'),
      h('span', { key: 'to' }, asText(version?.version) + ' (' + shortSha(version?.commit) + ')'),
    ]));
    if (satellites.length > 0) {
      bodyParts.push(h('div', { key: 'satellites', className: 'gitv-sat-check' }, [
        h('p', { key: 'text', className: 'gitv-sat-check-label' }, tr('dialog.satellites', {
          names: satellites.map(item => asText(item.name)).join('、'),
          sha: shortSha(version?.commit),
        })),
        h('ul', { key: 'list', className: 'gitv-builds' }, satellites.map(item => h('li', { key: asText(item.name) },
          h('label', { className: 'gitv-check' }, [
            h('input', {
              key: 'box',
              type: 'checkbox',
              checked: satelliteSkips[item.name] !== true,
              onChange: event => setSatelliteSkips(previous => ({ ...previous, [item.name]: !event.target.checked })),
            }),
            h('span', { key: 'label' }, tr('dialog.syncSatellite', {
              name: asText(item.name),
              sha: shortSha(item.installedCommit) || '—',
            })),
          ])))),
      ]));
    }
    bodyParts.push(h('p', { key: 'offline' }, tr('dialog.offlineNote')));
    if (isSelfRow(row.name)) bodyParts.push(noteOf(tr('self.confirm'), 'warn'));
    if (compatibility.kind === 'unknown') bodyParts.push(noteOf(tr('dialog.compatUnknown'), 'warn'));
    if (needsRisk) {
      bodyParts.push(h('div', { key: 'risk', className: 'gitv-warning' }, [
        h('span', { key: 'text' }, requiresRisk ? tr('dialog.riskRequired') + ' ' + tr('dialog.riskWarning') : tr('dialog.riskWarning')),
        h('label', { key: 'ack', className: 'gitv-check' }, [
          h('input', { key: 'box', type: 'checkbox', checked: risked, onChange: event => setRisked(event.target.checked) }),
          h('span', { key: 'label' }, tr('dialog.riskAck')),
        ]),
      ]));
    }
    footer = [
      buttonOf({ key: 'cancel', onClick: () => closeRef.current() }, tr('action.cancel')),
      buttonOf({
        key: 'confirm',
        variant: 'primary',
        disabled: needsRisk && !risked,
        'data-gitv-autofocus': true,
        onClick: () => { void run({}); },
      }, tr('action.confirm')),
    ];
  } else if (phase === 'running') {
    bodyParts.push(h('h2', { key: 'title', id: titleId, tabIndex: -1 }, tr('dialog.title', { version: asText(version?.version) })));
    bodyParts.push(h('p', { key: 'status', className: 'gitv-live', role: 'status', 'aria-live': 'polite' }, [spinnerOf(), ' ', tr('dialog.step.' + step)]));
    bodyParts.push(h('p', { key: 'offline' }, tr('dialog.offlineNote')));
    if (cancelNote !== undefined) bodyParts.push(noteOf(cancelNote, 'warn'));
    bodyParts.push(h('pre', {
      key: 'log',
      className: 'gitv-log',
      role: 'log',
      'aria-label': tr('aria.log'),
      tabIndex: 0,
    }, logs.length === 0 ? tr('dialog.logEmpty') : logs.join('\n')));
    footer = [buttonOf({
      key: 'cancel',
      variant: 'outline',
      disabled: cancelState !== 'idle',
      onClick: () => { void cancel(); },
    }, tr('action.cancelSwitch'))];
  } else if (phase === 'builds') {
    bodyParts.push(h('h2', { key: 'title', id: titleId, tabIndex: -1 }, tr('dialog.title', { version: asText(version?.version) })));
    bodyParts.push(h('p', { key: 'text' }, tr('dialog.pendingBuilds')));
    bodyParts.push(h('ul', { key: 'builds', className: 'gitv-builds' }, selection.names.map(name => h('li', { key: name },
      h('label', { className: 'gitv-check' }, [
        h('input', {
          key: 'box',
          type: 'checkbox',
          checked: approved[name] === true,
          onChange: event => setApproved(previous => ({ ...previous, [name]: event.target.checked })),
        }),
        h('span', { key: 'label' }, tr('dialog.buildAck', { name })),
      ])))));
    footer = [
      buttonOf({ key: 'cancel', onClick: () => closeRef.current() }, tr('action.cancel')),
      buttonOf({
        key: 'retry',
        variant: 'primary',
        disabled: !selection.allSelected,
        onClick: () => { void run({ approvedBuilds: selection.approved, acceptRisk: risked }); },
      }, tr('action.approveBuilds')),
    ];
  } else {
    const outcome = failure !== undefined
      ? { tone: 'error', title: tr('result.failed'), detail: errorText(failure, tr) }
      : outcomeOf(answer, version, current, tr);
    bodyParts.push(h('div', { key: 'outcome', className: 'gitv-outcome', 'data-tone': outcome.tone, role: 'status' }, [
      h('strong', { key: 'title', id: titleId, tabIndex: -1 }, outcome.title),
      outcome.detail.length > 0 ? h('p', { key: 'detail' }, outcome.detail) : null,
    ]));
    if (logs.length > 0) {
      bodyParts.push(buttonOf({
        key: 'logtoggle',
        inline: true,
        variant: 'outline',
        'aria-expanded': logOpen,
        onClick: () => setLogOpen(!logOpen),
      }, [logOpen ? tr('action.hideLog') : tr('action.showLog'), h('span', { key: 'chev', className: 'gitv-chevron', 'aria-hidden': true })]));
      if (logOpen) {
        bodyParts.push(h('pre', { key: 'log', className: 'gitv-log', role: 'log', 'aria-label': tr('aria.log'), tabIndex: 0 }, logs.join('\n')));
      }
    }
    footer = [buttonOf({ key: 'close', variant: 'primary', 'data-gitv-autofocus': true, onClick: () => closeRef.current() }, tr('action.close'))];
  }

  return portalOf(h('div', {
    className: 'gitv-scrim',
    onMouseDown: event => {
      if (event.target === event.currentTarget && phaseRef.current !== 'running') closeRef.current();
    },
  }, h('div', {
    className: 'gitv-dialog',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    'aria-label': tr('aria.dialog'),
    'data-phase': phase,
    ref: rootRef,
    tabIndex: -1,
  }, [
    ...bodyParts,
    h('div', { key: 'foot', className: 'gitv-foot' }, footer),
  ])));
}

/** The Loader row id the host half registers; `configForms.get` is keyed by it, not by the package name. */
const CONFIG_ROW_ID = 'git-versions';
const MIB = 1048576;
/** Bytes as the maintenance row shows them: KiB below one MiB, one decimal under ten, GiB above one. */
const formatBytes = bytes => {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const mib = value / MIB;
  if (mib < 1) return Math.round(value / 1024) + ' KiB';
  if (mib < 1024) return (mib < 10 ? mib.toFixed(1) : String(Math.round(mib))) + ' MiB';
  return (mib / 1024).toFixed(1) + ' GiB';
};
const CONFIG_FALLBACK = {
  includePrerelease: false,
  verifyManifests: true,
  maxVersions: 50,
  concurrency: 2,
  timeoutMs: 8000,
  indexTtlMs: 300000,
  cacheBytes: 536870912,
};
/** Every editable field in the order the form shows it; `min`/`max` are in the stored unit. */
const CONFIG_FIELDS = [
  { key: 'includePrerelease', kind: 'boolean' },
  { key: 'verifyManifests', kind: 'boolean' },
  { key: 'maxVersions', kind: 'number', min: 1, max: 500, unit: 'unit.count' },
  { key: 'concurrency', kind: 'number', min: 1, max: 8, unit: 'unit.count' },
  { key: 'timeoutMs', kind: 'number', min: 1000, max: 120000, unit: 'unit.ms' },
  { key: 'indexTtlMs', kind: 'number', min: 0, max: 86400000, unit: 'unit.ms' },
  { key: 'cacheBytes', kind: 'number', min: 1048576, unit: 'unit.mib', scale: 1048576 },
];
const CONFIG_FIELD_BY_KEY = new Map(CONFIG_FIELDS.map(field => [field.key, field]));

/** The cache limit is stored in bytes and edited in whole MiB, so both directions stay integers. */
const bytesToMiB = bytes => (typeof bytes === 'number' && Number.isFinite(bytes) ? Math.round(bytes / MIB) : 0);
const mibToBytes = mib => (typeof mib === 'number' && Number.isFinite(mib) ? Math.round(mib * MIB) : 0);
/** The host value, or the schema default when the form has not delivered a section yet. */
const configValueOf = (value, key) => {
  const found = value === undefined || value === null ? undefined : value[key];
  return found === undefined ? CONFIG_FALLBACK[key] : found;
};
/** One field as the input shows it: MiB for the cache limit, the stored number for everything else. */
const configTextOf = (key, value) => (key === 'cacheBytes' ? String(bytesToMiB(Number(value))) : String(value));
/**
 * Parse one number field's draft. Validation is local and total: an empty field, a non-number, a fraction or a
 * value outside the host's own range never reaches the wire, so the host answers only for accepted values.
 */
function normalizeConfigDraft(key, raw) {
  const field = CONFIG_FIELD_BY_KEY.get(key);
  if (field === undefined || field.kind !== 'number') return { ok: false, key: 'config.invalid.notNumber' };
  const text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (text.length === 0) return { ok: false, key: 'config.invalid.empty' };
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return { ok: false, key: 'config.invalid.notNumber' };
  if (!Number.isInteger(numeric)) return { ok: false, key: 'config.invalid.notInteger' };
  const scale = field.scale === undefined ? 1 : field.scale;
  if (field.min !== undefined && numeric < field.min / scale) return { ok: false, key: 'config.invalid.min', params: { min: field.min / scale } };
  if (field.max !== undefined && numeric > field.max / scale) return { ok: false, key: 'config.invalid.max', params: { max: field.max / scale } };
  return { ok: true, value: numeric * scale };
}
/** The one line an official card shows instead of the whole form. */
const configSummaryOf = (value, translate) => {
  const tr = translate === undefined ? t : translate;
  const state = configValueOf(value, 'includePrerelease') === true ? tr('config.stateOn') : tr('config.stateOff');
  return tr('config.summary', {
    state,
    count: configValueOf(value, 'maxVersions'),
    threads: configValueOf(value, 'concurrency'),
  });
};
const cacheDirTextOf = (value, translate) => {
  const tr = translate === undefined ? t : translate;
  const dir = value === undefined || value === null ? undefined : value.cacheDir;
  return typeof dir === 'string' && dir.length > 0
    ? tr('config.cacheDirNote') + ' ' + tr('config.cacheDirValue', { path: dir })
    : tr('config.cacheDirNote');
};

// The slot component never sees `ctx`, so `apply` leaves one reader here: the closure asks the service on every
// call, which also survives the settings plugin activating after this half.
let configFormOf = () => undefined;
let configSeq = 0;

/**
 * The plugin page's configuration form, keyed by the Loader row id. Writes are optimistic and then reconciled:
 * the host snapshot is authoritative, a refusal or a transport failure rolls the field back and says so.
 */
function ConfigPanel(props) {
  const tr = trOf(props);
  const page = props?.view !== 'summary';
  const form = configFormOf();
  const [snap, setSnap] = React.useState(() => (form === undefined ? undefined : form.getSnapshot()));
  const [overrides, setOverrides] = React.useState({});
  const [drafts, setDrafts] = React.useState({});
  const [problems, setProblems] = React.useState({});
  const [status, setStatus] = React.useState(undefined);
  const [prefix] = React.useState(() => { configSeq += 1; return 'gitv-cfg-' + String(configSeq); });
  const pendingRef = React.useRef(new Set());
  const lastRef = React.useRef({});
  const timerRef = React.useRef(undefined);
  React.useEffect(() => {
    if (form === undefined) return undefined;
    setSnap(form.getSnapshot());
    return form.subscribe(() => {
      const next = form.getSnapshot();
      setSnap(next);
      // The snapshot is the truth: only a write still on the wire keeps its optimistic value.
      setOverrides(previous => {
        const kept = {};
        for (const [key, item] of Object.entries(previous)) if (pendingRef.current.has(key)) kept[key] = item;
        return kept;
      });
    });
  }, [form]);
  React.useEffect(() => () => {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
  }, []);

  const showStatus = (tone, text) => {
    if (timerRef.current !== undefined) { clearTimeout(timerRef.current); timerRef.current = undefined; }
    setStatus({ tone, text });
    if (tone === 'success') {
      timerRef.current = setTimeout(() => { timerRef.current = undefined; setStatus(undefined); }, 2500);
    }
  };
  const valueOf = key => (Object.hasOwn(overrides, key) ? overrides[key] : configValueOf(snap === undefined ? undefined : snap.value, key));
  const draftOf = key => (Object.hasOwn(drafts, key) ? drafts[key] : configTextOf(key, valueOf(key)));
  const forget = key => {
    setOverrides(previous => { const copy = { ...previous }; delete copy[key]; return copy; });
    setDrafts(previous => { const copy = { ...previous }; delete copy[key]; return copy; });
    setProblems(previous => { const copy = { ...previous }; delete copy[key]; return copy; });
    delete lastRef.current[key];
  };
  const write = async (key, next) => {
    if (form === undefined) return;
    pendingRef.current.add(key);
    setOverrides(previous => ({ ...previous, [key]: next }));
    setProblems(previous => { const copy = { ...previous }; delete copy[key]; return copy; });
    let accepted;
    try {
      accepted = await form.set(key, next);
    } catch (error) {
      pendingRef.current.delete(key);
      forget(key);
      showStatus('error', tr('config.failed', { message: asText(error?.message ?? error) }));
      return;
    }
    pendingRef.current.delete(key);
    if (accepted === true) {
      // The controller folds the accepted value into the mirror before resolving, so the snapshot already holds it.
      forget(key);
      showStatus('success', tr('config.saved'));
      return;
    }
    forget(key);
    showStatus('error', tr('config.rejected'));
  };
  const commitNumber = key => {
    const raw = String(draftOf(key)).trim();
    if (lastRef.current[key] === raw) return;
    const verdict = normalizeConfigDraft(key, raw);
    if (verdict.ok !== true) {
      setProblems(previous => ({ ...previous, [key]: verdict }));
      setDrafts(previous => ({ ...previous, [key]: raw }));
      return;
    }
    lastRef.current[key] = raw;
    setProblems(previous => { const copy = { ...previous }; delete copy[key]; return copy; });
    setDrafts(previous => ({ ...previous, [key]: configTextOf(key, verdict.value) }));
    if (verdict.value === configValueOf(snap === undefined ? undefined : snap.value, key)) return;
    void write(key, verdict.value);
  };
  const toggle = key => { void write(key, valueOf(key) !== true); };

  if (!page) {
    if (form === undefined || snap === undefined || snap.status === 'loading') return h('p', { className: 'gitv-config-summary' }, tr('config.loading'));
    if (snap.status === 'unavailable') return h('p', { className: 'gitv-config-summary' }, tr('config.unavailable'));
    return h('p', { className: 'gitv-config-summary' }, configSummaryOf(snap.value, tr));
  }
  if (form === undefined) return h('div', { className: 'gitv-config' }, noteOf(tr('config.unavailable')));
  if (snap === undefined || snap.status === 'loading') {
    return h('p', { className: 'gitv-config gitv-live', 'aria-live': 'polite' }, [spinnerOf(), ' ', tr('config.loading')]);
  }
  if (snap.status === 'unavailable') return h('div', { className: 'gitv-config' }, noteOf(tr('config.unavailable')));

  const writable = snap.writable === true;
  const rows = CONFIG_FIELDS.map(field => {
    const id = prefix + '-' + field.key;
    if (field.kind === 'boolean') {
      const on = valueOf(field.key) === true;
      return h('div', { key: field.key, className: 'gitv-config-row' }, [
        h('span', { key: 'label', id, className: 'gitv-config-label' }, tr('config.' + field.key)),
        h('span', { key: 'control', className: 'gitv-config-control' }, h('button', {
          type: 'button',
          role: 'switch',
          className: 'gitv-switch',
          'aria-checked': on,
          'aria-labelledby': id,
          disabled: !writable,
          onClick: () => toggle(field.key),
        })),
      ]);
    }
    const problem = problems[field.key];
    const scale = field.scale === undefined ? 1 : field.scale;
    return h('div', { key: field.key, className: 'gitv-config-row' }, [
      h('label', { key: 'label', htmlFor: id, className: 'gitv-config-label' }, tr('config.' + field.key)),
      h('span', { key: 'control', className: 'gitv-config-control' }, [
        h('input', {
          key: 'input',
          id,
          className: 'gitv-input',
          type: 'number',
          inputMode: 'numeric',
          step: 1,
          min: field.min === undefined ? undefined : field.min / scale,
          max: field.max === undefined ? undefined : field.max / scale,
          value: draftOf(field.key),
          disabled: !writable,
          'data-invalid': problem !== undefined,
          'aria-invalid': problem !== undefined,
          'aria-describedby': problem === undefined ? undefined : id + '-hint',
          onChange: event => setDrafts(previous => ({ ...previous, [field.key]: event.target.value })),
          onBlur: () => commitNumber(field.key),
          onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); commitNumber(field.key); } },
        }),
        h('span', { key: 'unit', className: 'gitv-unit' }, tr(field.unit)),
      ]),
      problem === undefined ? null : h('span', { key: 'hint', id: id + '-hint', className: 'gitv-config-hint', 'data-tone': 'error' }, tr(problem.key, problem.params)),
    ]);
  });
  return h('div', { className: 'gitv-config', 'data-git-versions-config': true }, [
    writable ? null : h('div', { key: 'readonly' }, noteOf(tr('config.readOnly'), 'warn')),
    h('div', { key: 'fields', className: 'gitv-config-fields' }, rows),
    h('p', { key: 'cachedir', className: 'gitv-config-note' }, cacheDirTextOf(snap.value, tr)),
    status === undefined ? null : h('p', {
      key: 'status',
      className: 'gitv-statusline',
      'data-tone': status.tone,
      role: 'status',
      'aria-live': 'polite',
    }, status.text),
  ]);
}

const inject = ['slots', 'locale', 'configForms'];

function apply(ctx) {
  // A finished self-update leaves its corner note behind for whatever activation comes next.
  hideSelfUpdateOverlay();
  // Dictionaries are owned effects: unloading this half removes them again, and `bind` hands back one stable
  // translate function per namespace, which is what the module-level `t` calls after activation.
  const locale = ctx.locale;
  if (locale !== undefined && locale !== null) {
    if (typeof locale.register === 'function') {
      ctx.effect(() => locale.register(NS, { zh: dictOf(0), en: dictOf(1) }), NS + ': dictionaries');
    }
    if (typeof locale.bind === 'function') {
      ctx.effect(() => { bound = locale.bind(NS); return () => { bound = undefined; }; }, NS + ': translate');
    }
  }
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab',
    id: 'git-versions',
    order: 40,
    label: () => t('tabLabel'),
    locale: NS,
  }, GitVersionsTab));
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section',
    id: 'git-versions-detail',
    order: 60,
    locale: NS,
  }, GitVersionsDetailSection));
  // The slot component cannot see `ctx`, so this reader lives in a module-level closure. `ctx.effect` ties it
  // to this fiber's lifetime: HMR disposes it with everything else and the panel falls back to `unavailable`.
  ctx.effect(() => {
    configFormOf = () => {
      const forms = ctx.get('configForms');
      return forms === undefined || forms === null ? undefined : forms.get(CONFIG_ROW_ID);
    };
    return () => { configFormOf = () => undefined; };
  }, NS + ': configuration form');
  // Rendered on this bundle's page in Settings → Plugins, keyed by package name.
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'dsh-git-versions',
    locale: NS,
  }, ConfigPanel));
}

module.exports = {
  apply,
  inject,
  __internals: {
    t, NS, DICT, dictOf, fill,
    request, controlToken, loadOverview, loadVersions, checkAll, afterSwitch,
    inflight, REQUEST_TIMEOUT_MS, LIST_REQUEST_TIMEOUT_MS,
    store, subscribe, isSelfRow, showSelfUpdateOverlay, hideSelfUpdateOverlay, currentOf, markListCurrent, sourceMarker, refFromSpec,
    formatRelativeTime, shortSha, dateText, summaryOf, failureText, canSwitch, switchBlockedReason,
    pendingBuildSelection, buildNameOf, versionBadge, compatibilityOf, sortVersions, compareSemver, parseSemver,
    errorText, outcomeOf, newRequestId, closeEvents, openEvents, ERROR_KEYS, FAILURE_KEYS, CHANNEL_KEYS, updateOf,
    CSS, GitVersionsTab, CacheBar, formatBytes, GitVersionsDetailSection, DetailBody, GitRowView, SatelliteList, VersionList, VersionRow, SwitchDialog,
    VERSION_VIEWS, viewOf,
    satelliteNotesOf,
    ConfigPanel, CONFIG_FIELDS, CONFIG_FALLBACK, CONFIG_FIELD_BY_KEY, CONFIG_ROW_ID, MIB,
    bytesToMiB, mibToBytes, normalizeConfigDraft, configValueOf, configTextOf, configSummaryOf, cacheDirTextOf,
  },
};
