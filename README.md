# dsh-git-versions

简体中文 | [English](README.en.md)

DSH 插件：管理从 Git 安装的插件版本。Host 自带的更新只能把插件升到某个指定提交，不能降级、也不能在同一版本内换提交；本插件补上这些操作：列出仓库版本、降级、平级换 commit，并在失败时回滚。

## 功能

- 「Git 插件版本」标签页：列出当前 profile 的 Git 来源插件、已装版本与 commit、可用版本（语义化标签，或按清单版本折叠的分支提交）。自动跟随只读当前跟踪的分支（安装规格点名的、切换记住的，或已装提交所在的那条），一条都没有时才用默认分支；其它分支用版本列表上方的分支选择器读取。每行可单独「重新检查」，忽略短缓存；版本列表上方可切换要读取的分支（自动跟随 / 指定分支），切到 main 后也能读回 playground。
- 插件详情页区块：只在当前包来自 Git 时出现，卡片样式与插件页自己的版本卡片一致（当前版本一行，点开即可切换）。
- 显示来源切换：有 tag 的仓库可在版本列表上方选「自动 / 只看标签 / 只看提交」；tag 再多也不会把分支提交挤出列表。列表底部还有「展开更多」，每次把本次读取上限翻倍（最高 500），不改动保存的配置。
- 缓存维护：标签页底部显示缓存目录、占用与仓库数，可直接打开目录或一键清理；版本列表会落盘，宿主重启后不会先空着——先显示上次结果，再后台刷新。
- 同仓库子包：一个仓库里除主包外的其他包（例如 `dsh-chime` 仓库里的 `components/xp`）列在主行下方，显示已装版本与提交、是否同步；切主包时先装子包、一起校验，失败整组回滚，确认框里可以逐项取消。
- 自更新提示：切换本插件自己时，显示与确认弹窗同款的进度对话框，安装完成后界面自动恢复。
- 有新版本提示：已装版本低于仓库里的最新版本时，行名旁直接标出「有新版本 x.y.z」，不用逐行展开比对（只提示，不会自动更新）。
- 检查不会卡死：git 命令超时会连同派生的子进程一起清掉，仓库锁的排队与执行都有时限；页面请求 60 秒没有结果会中止并保留旧列表，可直接重试。
- 切换：确认弹窗写清源与目标、离线提示、兼容性风险确认、构建脚本逐项批准；失败自动回滚。
- 只读 Agent 工具 `git_plugin_versions`。

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)（英文见 [docs/DETAIL.en.md](docs/DETAIL.en.md)）。

## 安装

仓库：[github.com/AkotaP/dsh-git-versions](https://github.com/AkotaP/dsh-git-versions)。本包是标准 DSH bundle（`dsh.bundle.patch` + `dsh.client`），从仓库安装有以下方式：

1. **设置 → 插件 → 添加插件**，粘贴仓库地址即可：`https://github.com/AkotaP/dsh-git-versions`。`github:AkotaP/dsh-git-versions` 简写和 `git+https://…` 写法同样有效。
2. 有插件管理工具时，`install_bundle` 的 `target` 传同一个 spec。
3. **手工**：profile `package.json` 的 `dependencies` 写
   `"dsh-git-versions": "github:AkotaP/dsh-git-versions"`（`git+https://…` 也行），
   `dsh.profile.bundles` 加入 `"dsh-git-versions"`，再在 profile 目录执行 `pnpm install`。
4. 本地开发仍可用 `"dsh-git-versions": "link:<本目录>"`。

固定到某个提交：`https://github.com/AkotaP/dsh-git-versions#<40 位 commit>`（`git+https://…` 前缀也认；本插件自己也能识别并管理这种固定到提交的来源）。

GitHub / GitLab / Bitbucket 这类站点直接写 `https://` 地址就行，pnpm 会自动保存成 `github:…` 这类简写；自建的 Git 服务建议保留 `git+https://` 前缀，明确告诉 pnpm 那是 Git 仓库。

`engines.dsh` 要求 `>=0.2.3-alpha.2`。

## 配置

设置 → 插件 → 已安装 → `dsh-git-versions` 的包页面里有配置区，保存即生效；键与默认值见 [docs/DETAIL.md](docs/DETAIL.md#配置)。也可在 profile 的 `cordis.patch.yml` 覆盖 `git-versions` 行的 `config`。

## 开发

```bash
node tools/build-client.mjs        # 由 src/client.js 生成 client.js
node --test --test-isolation=none "test/**/*.test.js"
```

宿主半的只读健康路由：`GET /git-versions/health`（仅回环）。

## 许可

MIT
