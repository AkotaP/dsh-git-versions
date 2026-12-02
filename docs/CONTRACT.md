# dsh-git-versions 接口契约

本文件是宿主半与客户端半之间的冻结契约。两端各自实现，任何字段增删都要先改本文件。

## 1. 运行形态

- 包名 `dsh-git-versions`，宿主半入口 `index.js`（Node ESM），客户端半入口 `client.js`（由 `src/client.js` 经 `tools/build-client.mjs` 包装成 `window.__ModuleLoader__.load`）。
- 宿主半注入 `webServer`、`pluginManager`，并在 `ctx.profileContext` 存在时读取 profile 目录与安装清单。
- 客户端半注入 `slots`、`locale`，注册 `plugins.tab` 与 `plugins.detail.section` 两个槽位条目。
- 浏览器通过同源 HTTP 前缀 `/git-versions` 访问宿主半；不直接使用 Typert 远程客户端。

## 2. 鉴权

三条校验同时成立才受理请求，缺一返回 403 JSON `{ "error": "..." }`。

1. `req.socket.remoteAddress` 属于回环地址（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`）。
2. 同源：存在 `Sec-Fetch-Site` 时必须是 `same-origin` 或 `none`；存在 `Origin` 时其 host 必须等于 `Host` 头。
3. 进程级令牌：请求头 `x-git-versions-token` 等于宿主注入页面的令牌；`/handshake` 与 SSE 的 `?token=` 例外。

宿主用 `webServer.tapIndex` 在 `</head>` 前注入 `window.__DSH_GIT_VERSIONS_TOKEN__ = "<token>"`，令牌每个宿主进程一个，插件热重载不失效。

## 3. 路由

`transport` 为 `file` 时 `url` 是 `file:///…` 本地仓库地址，`sshUrl` 为 `undefined`；本地仓库同样支持列出与切换。

所有响应 `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`；未知路径 404，方法不符 405。

### 3.1 `GET /git-versions/handshake`

返回 `{ "token": string }`。用于页面在插件激活前就已加载、因此拿不到注入令牌的情形。

### 3.2 `GET /git-versions/overview[?refresh=1]`

返回：

```json
{
  "dshVersion": "0.2.3-alpha.2",
  "profile": "desktop",
  "self": "dsh-git-versions",
  "fetchedAt": 1764316800000,
  "rows": [GitRow],
  "notes": [string]
}
```

`GitRow`：

```json
{
  "name": "@noob-stupid/dsh-plugin-console",
  "version": "0.5.12",
  "spec": "git+https://github.com/Noob-stupid/dsh-plugin-hub.git",
  "enabled": true,
  "installed": true,
  "removable": true,
  "title": "Plugin console",
  "description": "…",
  "git": {
    "origin": "github.com/Noob-stupid/dsh-plugin-hub",
    "url": "https://github.com/Noob-stupid/dsh-plugin-hub.git",
    "subdir": "packages/console",
    "pinned": null,
    "transport": "https"
  },
  "installedCommit": "21eb297b47c0a9957f9a7107b0a4738356c371c2",
  "satellites": [
    {
      "name": "dsh-chime-xp",
      "spec": "github:AkotaP/dsh-chime#playground&path:/components/xp",
      "subdir": "components/xp",
      "version": "0.7.1-playground.1",
      "installedCommit": "9c2dd63d45c164979119ae4a708fe9793c837b7d",
      "synced": false
    }
  ],
  "satelliteWarning": null,
  "error": null
}
```

- `rows` 只含来源是 Git、且 profile `dependencies` 仍声明该名字的依赖（列出前会核对一次，卸载残留不会出现），按名称升序。`pinned` 是已保存规格里固定到的完整 40 位 commit，没有固定则为 `null`。
- `self` 是本插件自身的包名。切换这一行会把本插件的客户端半卸载，界面据此改用页面外的进度提示（见 §5）。
- `spec` 是 profile 里保存的依赖值，UI 的「分支 / 固定」标记从它读。
- `installedCommit` 尽力而为：优先从 `node_modules/.modules.yaml` 的 `hoistedLocations` 键里取（`#<sha>`、`tarball/<sha>`、`.../tar.gz/<sha>#path:/x`），该文件没有记录时退回已保存规格里固定的 commit；都取不到为 `null`，不编造。
- `satellites` 是同一个仓库里、装在不同目录的其他依赖（如 `dsh-chime-xp` 在 `dsh-chime` 仓库的 `components/xp`）。它们不是 bundle，只出现在主行的这个数组里：`installedCommit` 同上，`version` 读 `node_modules/<name>/package.json`（缺失为 `null`），`synced` 表示已装提交与主行一致。识别只看 profile 顶层依赖：必须解析得出 Git 来源、带 `path:`、与主行同仓库且目录不同；npm 注册表依赖、`link:` 依赖、同目录的重复声明都不算。
- `satelliteWarning` 为字符串或 `null`：profile 清单读不出来时说明原因，此时 `satellites` 为空，不能据此认为没有子包。
- `error` 为 `{ "code": string, "message": string }` 或 `null`；出现时该行仍要显示，但禁用切换。

### 3.3 `GET /git-versions/health`

无令牌也可读，仅限回环。返回 `{ "loaded": true, "profile": string | null, "dshVersion": string | null, "rows": number, "config": { "service": boolean, "found": boolean, "revision": number | null } }`，用于确认宿主半已加载、settings 是否已把本插件的行投影成可编辑表单。不泄漏包名、版本内容或配置值。

### 3.4 `GET /git-versions/versions?name=<pkg>[&refresh=1][&includePrerelease=1][&branch=<分支>][&view=all|tags|commits][&limit=N][&stale=1]`

返回 `VersionList`：

```json
{
  "name": "graph-memory",
  "url": "https://github.com/adoresever/graph-memory.git",
  "subdir": null,
  "fetchedAt": 1764316800000,
  "hasTags": true,
  "defaultBranch": "main",
  "branches": ["main"],
  "heads": ["main", "playground"],
  "requestedBranch": null,
  "view": "all",
  "limit": 50,
  "more": false,
  "installedVersion": "0.9.1",
  "installedCommit": "5841b1987c3967998818764c9d4238add5f3aa7c",
  "versions": [GitVersion],
  "omitted": 0,
  "failure": null
}
```

`view` 是要显示的来源，取 `all`（默认，界面显示为「自动」：tag + 被跟踪分支）、`tags`（只列 tag，完全不读分支）或 `commits`（只列被跟踪分支的提交，有 tag 时也会读默认分支）；无法识别的值按 `all` 处理。缓存键包含 `view`，三种视图互不串列表。额度按「先留被跟踪分支的行，tag 再填剩余名额」分配，所以 tag 多的仓库也不会把分支行挤掉；`omitted` 如实统计两种来源少列的数量。

`limit` 是**这一次读取**的行数上限（1–500，缺省用配置的 `maxVersions`），页面上的「展开更多」就是把它翻倍后再读一次；它不改动保存的配置。`limit` 同样参与缓存键。返回里的 `limit` 是实际生效的上限，`more: true` 表示还有没读的行（未列出的 tag，或比分支窗口更老的提交），页面据此显示「展开更多」；`omitted` 只统计已经读过、但因额度被截掉的数量。分支窗口同样跟随 `limit` 加深。展开后的列表只留在进程内存，不写入 `lists.json`；只有按默认 `maxVersions` 读取的那一份会落盘，避免每点一次就多一条磁盘记录。

`GitVersion`：

```json
{
  "version": "0.9.1",
  "commit": "5841b1987c3967998818764c9d4238add5f3aa7c",
  "ref": "v0.9.1",
  "branch": null,
  "channel": "stable",
  "publishedAt": 1759363200000,
  "manifestVersion": "0.9.1",
  "tagMismatch": false,
  "compatibility": { "compatible": true, "unknown": false, "runtimeVersion": "0.2.3-alpha.2", "requirements": {} },
  "hasBuildScript": false,
  "installed": true
}
```

- `channel`：`stable` | `prerelease` | `branch`。默认只返回 `stable`；`includePrerelease=1` 时连同 `prerelease`。`branch` 是分支提交：仓库没有 semver 标签时是退化结果；此外保存的规格点名了分支（如 `#playground`）、切换记住过该分支、或已装 commit 正好是某分支尖端时，也会返回对应分支的行。
- `ref` 只给 tag 名，分支行该字段为 undefined；分支行的分支名在 `branch`，tag 行的 `branch` 为 null。
- `defaultBranch` 是远端的默认分支；`branches` 是这次实际读的分支（按优先级排列，最多 4 条）；只有规格分支、记住的分支和尖端匹配都没有时，才退回默认分支。
- `heads` 是远端全部分支名（默认分支在前），界面据此画分支选择器；`requestedBranch` 是 `branch` 参数真的生效时的分支名，否则为 `null`。
- 带 `branch=<分支>` 时只读这一条分支（不存在则退回自动计划）：切换把规格固定成提交之后，界面靠它读回别的分支。显式分支的列表按分支缓存，不随已装 commit 变化。
- 带 `stale=1` 时只读缓存、不碰远端：内存或 `lists.json` 里的最后一次列表，**无视 TTL**；一条缓存都没有时返回 404。界面先用它把行画出来（带读取中的转圈），再按 TTL 正常刷新。
- `compatible` 为 `false` 时允许切换，但必须带 `acceptRisk: true`。`unknown: true` 表示本机无法判定（例如清单读不出），UI 按“未知”显示，不当作不兼容。
- `omitted` 是因为额度截断、已经读过却没列出的数量；更老的提交或更多 tag 还没读时看 `more`。
- `failure` 为 `{ "kind": "network" | "denied" | "git-unavailable" | "timeout" | "too-large" | "unknown", "message": string }` 或 `null`；非空时 `versions` 仍可能是部分结果。

### 3.5 `POST /git-versions/switch`

请求体：

```json
{ "name": "graph-memory", "version": "0.9.0", "commit": "<40 位 sha>", "branch": "playground", "acceptRisk": false, "approvedBuilds": [], "skipSatellites": ["dsh-chime-xp"], "requestId": "uuid" }
```

`commit` 可选但推荐：省略时由宿主按 `name` 与 `version` 重新解析一次版本列表取对应 commit。

`branch` 可选：界面把该行所在的分支传过来，宿主用它重新读列表。即使不带，宿主在列表里找不到这个 commit 时也会**直接按 commit 取回并读清单**（兼容性与构建脚本照样检查），所以一个确实存在的提交不会因为列表只读了别的分支而被拒绝。

`skipSatellites` 可选：界面勾掉「一起同步」的子包名。它只是提示，宿主每次切换都会重新读 profile 组装计划；不认识的名字会进 `warnings`，不会报错。

返回 `SwitchResult`：

```json
{
  "name": "graph-memory",
  "requestId": "uuid",
  "from": { "version": "0.9.1", "commit": "5841…" },
  "to": { "version": "0.9.0", "commit": "a1b2…" },
  "ok": true,
  "application": "applied",
  "removed": true,
  "installed": true,
  "rollback": null,
  "satellites": [
    {
      "name": "dsh-chime-xp",
      "subdir": "components/xp",
      "from": { "version": "0.7.0", "commit": "9c2dd63…" },
      "to": { "version": "0.7.1-playground.1", "commit": "a1b2…" },
      "ok": true,
      "skipped": false,
      "unchanged": false,
      "error": null,
      "rollback": null
    }
  ],
  "warnings": [],
  "pendingBuilds": [],
  "requiresRisk": false,
  "exemption": null,
  "error": null,
  "nextStep": null
}
```

- `application` 取 `ChangeResult.application` 的值：`applied` | `restart-required` | `overridden` | `failed` | `cancelled`。
- `requiresRisk: true` 表示目标版本与当前 DSH 不兼容而请求没带 `acceptRisk`；此时未执行任何操作，`ok: false`，`error.code = "incompatible-version"`。
- `pendingBuilds` 非空表示目标包有未批准的构建脚本、安装已回滚；UI 逐项勾选后带 `approvedBuilds` 重试。
- `rollback` 非空表示主包安装失败后执行过回滚，其结构同 `{ "application": string, "ok": boolean, "error": {…} | null }`；子包自己的回滚结果在 `satellites[i].rollback`（`{ "ok": boolean, "error": {…} | null } | null`）。
- `satellites` 是这次一起处理的同仓库子包，顺序稳定（按名称）。规则：先装子包、后切主包；子包失败时主包一个字节都不动，已装的子包按**切换前的已装提交**回滚；主包失败时主包先回滚，再回滚子包；某一步回滚失败也如实写进对应条目，不假装成功。`skipped: true` 表示这次按请求豁免、保持原提交；`unchanged: true` 表示本来就在目标提交。子包在目标提交里不存在、目录缺失或提交对不上时，`error` 为 `{ "code", "message" }`。
- `warnings` 是给用户看的补充说明（profile 清单读不出、子包被豁免、回滚未全部成功等）；它不为空不影响 `ok`。
- `exemption` 为 `{ "granted": boolean, "packageVersion": string, "runtimeVersion": string } | null`。目标版本与当前 DSH 不兼容且请求带了 `acceptRisk: true` 时，宿主先写入该版本豁免再安装；安装与回滚都失败时撤销这次新写的豁免，原本已存在的豁免不动。
- `nextStep` 是给用户看的一句话（已本地化的键见客户端字典：宿主只回 `restart-required` / `retry` / `null`）。

### 3.6 `POST /git-versions/cancel`

请求体 `{ "requestId": string }`，返回 `{ "status": "cancelled" | "too-late" | "not-running" }`。

### 3.7 `GET /git-versions/events?token=<token>`

SSE。事件名 `message`，`data` 为 JSON，`type` 字段区分：

```json
{ "type": "install-log", "requestId": "uuid", "stream": "stdout", "text": "…" }
{ "type": "install-state", "requestId": "uuid", "phase": "installing" | "applying" | "cancelling", "attempt": { "registry": null, "index": 1, "total": 1 } }
```

连接建立时先发 `{ "type": "ready" }`，每 15 秒发一次注释行 `: ping`。客户端断线后按 1s、2s、5s 退避重连。

### 3.8 `GET /git-versions/cache`

缓存目录的现状（只读）：

```json
{ "dir": "<DSH_HOME>/cache/git-versions", "bytes": 12345678, "repositories": 4, "maxBytes": 536870912 }
```

### 3.9 `POST /git-versions/cache/clear`

删掉缓存目录下的全部裸仓库，并丢弃进程内的标签缓存；返回清理后的同一份统计。

### 3.10 `POST /git-versions/cache/open`

用平台文件管理器打开缓存目录（目录不存在时先创建），返回 `{ "opened": "<目录>" }`。三个缓存路由与其余业务路由一样要求令牌头，因此只有本插件的页面能触发。

## 4. 宿主模块接口

### 4.1 `src/spec.js`

```js
parseGitSource(spec) -> GitSource | undefined
// GitSource = { spec, origin, url, sshUrl, subdir, pinned, ref, transport: 'https' | 'ssh' | 'file' }
// ref 是规格 fragment 里点名的分支或 tag；是完整 commit 或 semver: 范围时为 undefined
pinnedSpec(source, commit) -> string     // codeload tarball 来源会改写成 github:owner/repo#<commit>
canonicalOrigin(source) -> string        // 归一化后的仓库标识，忽略协议、大小写与 codeload 包装
sameRepository(a, b) -> boolean          // 同一个仓库（忽略目录）；sameOrigin 仍表示同一个包目录
isSemverTag(name) -> { version, prerelease } | undefined
stripUserInfo(text) -> string
shortSha(sha) -> string
```

### 4.2 `src/git.js`

```js
gitEnv(env) -> Record<string,string>
runGit(args, options) -> Promise<{ code, stdout, stderr, timedOut, overflowed }>
classifyGitFailure(text) -> "network" | "denied" | "git-unavailable" | "timeout"
```

### 4.3 `src/repository.js`

```js
// Windows 上交给资源管理器的目标：文件 URI，逗号/等号转义，非 ASCII 原样
explorerTarget(windowsPath) -> string

class RepositoryCache {
  constructor({ dir, maxBytes, timeoutMs, logger })
  async ensure(source)
  async lsRemote(source, { signal }) -> string
  async fetchRef(source, ref, { depth, signal }) -> string   // ref 为完整 ref 名，返回解析后的 commit
  async fetchCommit(source, commit, { signal }) -> boolean
  async readFile(source, commit, path, { signal }) -> { text, truncated }
  async commitDate(source, commit) -> number | undefined
  async recentCommits(source, ref, limit) -> [{ commit, date }]
  async readListCache(key) -> { at, list } | undefined   // 落盘的版本列表
  async writeListCache(key, entry) -> void
  async clearListCache() -> void
  async stats() -> { dir, bytes, repositories, maxBytes }
  async openDirectory() -> string
  async clear()
}
```

### 4.4 `src/versions.js`

```js
parseLsRemote(text) -> { head, symref, tags: [{ name, sha }], branches: [{ name, sha }] }
collapseVersions(entries) -> Version[]      // 按 version 去重，保留 commit 更新者
compareSemver(a, b) -> number
satisfiesRange(version, range) -> boolean
class VersionResolver {
  constructor({ repository, runtimeVersion, config, logger })
  async list(source, options) -> VersionList
  async tagRowsOf(source, candidates, budget, prerelease, options) -> rows         // 标签片段（按候选前缀增量校验）
  async branchRowsOf(source, branch, tip, window, options) -> { rows, truncated }  // 分支片段（存原始提交行）
  async resolveCommit(source, { version, signal }) -> string | undefined
  async rememberBranch(source, branch) -> void    // 记住切换来源的分支，供下一次列表继续读
  clear() -> Promise<void>                        // 同时丢弃内存与落盘的列表缓存、数据片段
}
```

缓存分三层：`refs`（按仓库，TTL）、数据片段（标签行 / 分支提交行，内存）、最终列表（内存 + `lists.json`）。换分支、换来源、改上限时先查最终列表，未命中再用片段拼装：只读取缺失的片段，已有片段直接复用（显式分支与自动跟随落到同一条分支时共用分支片段；已装提交不会让分支片段失效，折叠在拼装时重算）。`refresh=1` 会清掉该仓库的 `refs` 与数据片段，保证手动检查真的重读。

### 4.5 `src/switch.js`

```js
class SwitchExecutor {
  constructor({ pluginManager, versions, runtimeVersion, logger, profileDir, profileContext, plan, add, emit })
  async switchBundle(row, { version, commit, branch, acceptRisk, approvedBuilds, skipSatellites, requestId, signal }) -> SwitchResult
  async cancel(requestId) -> { status: "cancelled" | "too-late" | "not-running" }
}
```

- `plan(row)` 返回 `{ satellites, warning }`；默认读 profile 清单（见 4.7）。`add({ name, spec, signal, onLog })` 是 pnpm 的注入点，默认走 4.8；测试用它替身。
- `emit(type, payload)` 转发 `install-log` / `install-state`，与插件管理器的事件同名，页面用同一个 SSE 通道显示子包输出。
- 子包失败时 `application` 为 `failed`（取消时为 `cancelled`），`error.code` 为 `satellite-failed` 或 `satellite-missing` / `satellite-commit-mismatch` / `satellite-timeout`。

### 4.6 `src/profile.js`

```js
declaredDependencies(profileDir) -> Record<string, unknown> | undefined   // package.json 读不出来时为 undefined
installedCommits(profileDir) -> Map<string, string>                      // .modules.yaml 的 hoistedLocations
installedVersion(profileDir, name) -> string | null                     // node_modules/<name>/package.json
```

### 4.7 `src/satellites.js`

```js
planSatellites(profileDir, name, rowSource, knownCommits?) -> { satellites, warning }
// satellites: [{ name, spec, subdir, installedCommit, version, __source }]
publicSatellites(satellites) -> satellites 去掉 __source
```

### 4.8 `src/pnpm.js`

```js
addProfileDependency({ profileContext, profileDir, name, spec, signal, onLog, timeoutMs })
  -> { code, signal, output, timedOut, aborted, error }
```

用启动器给的 pnpm（Desktop 内置 11.28，支持 `path:`），没有时退回 `PATH` 上的 `pnpm`（Windows 经 `cmd /c` 并给参数加引号）。`pnpm add` 的退出码不单独作为成功标准：调用方随后核对 profile 里的规格与已装包。

## 5. 客户端半

- `src/client.js` 是模块体：`const React = require("react")`，末尾 `module.exports = { apply, inject, __internals }`。
- `inject = ["slots", "locale", "configForms"]`。
- 槽位 1：`{ name: "plugins.tab", id: "git-versions", order: 40, label: () => t("tabLabel"), locale: "dsh-git-versions" }`。
- 槽位 2：`{ name: "plugins.detail.section", id: "git-versions-detail", order: 60, locale: "dsh-git-versions" }`；subject 不是 Git 来源包时返回 `null`。
- 版本列表上方有两个选择器：**显示**（自动 / 只看标签 / 只看提交；只在仓库有 tag 时出现）与**分支**（自动跟随 / 具体分支；只看标签时隐藏）。两者都按行记住，刷新、重试与切换后保持当前选择。
- 样式：模块作用域建一个 `style[data-plugin-css="dsh-git-versions/ui.css"]`，类名一律 `gitv-` 前缀，只用 `--dsw-alias-*` 与 `--dsw-radius-*` 主题变量，不 import `@deepseek-ai/dsh-client-ui-primitives`。
- 文案：`ctx.locale.register("dsh-git-versions", { zh: {...}, en: {...} })` 后 `ctx.locale.bind("dsh-git-versions")`；字典键即本文件的语义键。
- 自更新提示：切换 `self` 那一条时，客户端在 React 之外往 `<body>` 挂一个 `#dsh-gitv-self-update` 遮罩对话框（与确认弹窗同款：`bg-mask-1` 遮罩 + `bg-layer-3` 卡片 + 标题/步骤/说明；自带 `<style>`，不随插件卸载移除）；下一次激活的 `apply` 删除它。请求若没有真正卸载插件（无变化或 `restart-required`），由发起页自己删除。

## 6. 配置项（`cordis.patch.yml` 的 `config`）

| 键 | 默认 | 说明 |
|---|---|---|
| `indexTtlMs` | 300000 | `ls-remote` 结果缓存时长 |
| `verifyManifests` | true | 是否逐版本浅取并读 `package.json` |
| `maxVersions` | 50 | 单仓库默认返回的版本数（「展开更多」只提高单次读取） |
| `concurrency` | 2 | 并发浅取数 |
| `timeoutMs` | 8000 | 单条 git 命令超时 |
| `cacheBytes` | 536870912 | 裸仓库缓存上限 |
| `includePrerelease` | false | 默认是否列出预发布 |
| `cacheDir` | `<DSH_HOME>/cache/git-versions` | 裸仓库缓存目录 |

配置缺失或类型不对时逐项回落默认值，不抛错。

## 7. 配置通道（volatile）

宿主半导出 schemastery \`Config\`，可编辑字段全部 \`.volatile()\`；Loader 行 id 为 \`git-versions\`，这就是设置的命名空间。

字段（名称、类型、默认、范围）：

| 字段 | 类型 | 默认 | 范围 |
|---|---|---|---|
| \`includePrerelease\` | boolean | false | — |
| \`verifyManifests\` | boolean | true | — |
| \`maxVersions\` | number | 50 | 1–500 |
| \`concurrency\` | number | 2 | 1–8 |
| \`timeoutMs\` | number | 8000 | 1000–120000 |
| \`indexTtlMs\` | number | 300000 | 0–86400000 |
| \`cacheBytes\` | number | 536870912 | ≥1048576 |
| \`cacheDir\` | string | 空 | 不 volatile，只在 patch 中配置 |

客户端半：

- \`inject\` 包含 \`configForms\`；
- 用 \`ctx.get('configForms')?.get('git-versions')\` 取表单（参数是行 id）；
- \`getSnapshot()\` 返回 \`{ status: 'loading' | 'ready' | 'unavailable', value, base, user, revision, writable }\`；
- \`subscribe(listener)\`、\`set(field, value) -> Promise<boolean>\`、\`unset(field)\`；
- 注册 \`plugins.bundle.config\`，\`key\` 为包名 \`dsh-git-versions\`，\`summary\` 一行、\`page\` 完整表单。

宿主半通过 \`liveConfig\` 读 volatile 引用（\`ref.get()\`），缓存与解析器在每次请求前重新读取配置，因此保存后无需重载插件。
