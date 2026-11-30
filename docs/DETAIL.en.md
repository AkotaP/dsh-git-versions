# Git plugin versions

English | [简体中文](DETAIL.md)

Lists the plugins in the current profile that were installed from Git, reads the versions their repositories offer, and switches one plugin to any of them, downgrades included. A switch checks compatibility first and rolls back to the previous version when the target fails.

## Install

From the repository: **Settings → Plugins → Add plugin**, and paste `https://github.com/AkotaP/dsh-git-versions` (the `github:…` shorthand and the `git+https://…` form work too). The manual profile-dependency form and how to pin a commit are in the [README](../README.en.md#install).

## Where it appears

- **Settings → Plugins → Git plugin versions**: every Git-sourced bundle with its installed version and commit; the profile is re-read on every open (an uninstalled bundle cannot linger), each row has **Recheck** to bypass the short-lived cache, one button checks all, and the version list carries a branch switcher (automatic following or one named branch), so a branch is still reachable after a switch pinned the spec to a commit.
- **Bundle detail page → Git plugin versions section**: shown only for a bundle that came from Git; same data as the tab, styled like the page's own version card: one row for the installed version and commit, unfolding the versions to switch to.
- An empty tab means the profile has no Git dependency. Registry versions stay in the plugin page section that already lists them.

## Where versions come from

1. `git ls-remote` reads tags and heads; tag names are filtered by semantic version first.
2. Each candidate tag is fetched at depth 1 and its `package.json` is read: the manifest `version` is displayed, and the tag name only orders the list.
3. A tag name that disagrees with the manifest is displayed by the manifest and marked as mismatched.
4. A repository without semantic tags falls back to walking branches and collapsing on manifest version changes. Automatic following reads the branch the saved spec names (`#playground`), the branch a switch last came from, and any branch whose tip is the installed commit (at most four); the default branch stands in only when none of those exists, and the branch selector above the version list reads any other branch.
5. Two commits of one version collapse to the one with the newer commit date, unless that version is the installed one, in which case the installed commit is the row. A commit that is both tagged and on a walked branch is listed once, as its tag.

Bare repositories live under `<DSH_HOME>/cache/git-versions/<sha1 of the url>`, evicted least-recently-used first within a 512 MiB budget. `ls-remote` answers and version lists are cached in process for `indexTtlMs` (five minutes by default), and each list is also written to `lists.json` in the same directory: a restarted Host reuses it inside that window. The tab paints each row from a `stale=1` read first (memory or disk, whatever the age) and then refreshes by TTL, so a restart never opens on an empty list: it shows the last result with a spinner until the fresh read lands. Each branch's list is cached on its own, and an explicit branch's entry does not change with the installed commit: the first read of a branch pays for the fetch (`ls-remote`, that branch's shallow fetch, first manifest reads), and later visits hit the cache, including after a switch. The branch a switch came from is remembered in `branches.json` beside them; both are hints, and clearing the cache removes both. The tab ends with a cache row: the folder, its size, the repository count and the configured limit, plus **Open cache folder** and **Clear cache**. Clearing removes the repositories together with the in-process version cache, so the next check reads the remote again.

## Network and proxies

Every remote read runs through a `git` child process this plugin starts, and that child keeps the caller's `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` (either case), so a machine that reaches GitHub only through an environment proxy behaves like the Host's own plugin install. A proxy set in git configuration (`git config --global http.proxy`) works as well. `timeoutMs` bounds each command.

## What a switch does

1. Resolve the target version to a full commit and read that commit manifest (the page passes the branch the row came from; a commit the list no longer holds is fetched by id and read the same way).
2. Judge DSH compatibility from the manifest; an incompatible target requires the risk checkbox in the UI.
3. Record the installed version, commit and enablement as the rollback point.
4. Remove the dependency through the plugin manager.
5. Install `git+<repository>#<commit>` (plus `&path:<subdir>` for a monorepo) and verify that the installed package and version are the requested ones.
6. On failure, reinstall the recorded commit and report both outcomes honestly.

A target that declares install scripts stops for per-item approval; nothing is approved by default. A profile without hot reload reports that DSH must be restarted.

Switching this plugin itself unmounts its own UI while the install runs. The confirmation says so, the progress notice becomes a modal dialog styled like the confirmation (outside React, so unloading the plugin does not remove it), and the next activation clears it.

## Compatibility

`engines.dsh` decides alone; otherwise each `@deepseek-ai/dsh*` peer range is checked. The running version is read from the DSH installation manifest. An unreadable range shows as unknown rather than blocking the switch, because the plugin manager validates again during installation.

## Configuration

Open **Settings → Plugins → Installed → `dsh-git-versions` → the configuration area on this package page**. Changes apply on save: the fields are volatile, they are written to the profile patch layer, and they survive plugin upgrades. The form carries zh/en copy, a success/failure status line, and a read-only notice; a deployment without the settings service shows "unavailable" instead of crashing.

The same keys may be overridden under the row's `config` in the profile `cordis.patch.yml`; a missing or malformed value falls back to its default.

| Key | Default | Form | Meaning |
|---|---|---|---|
| `includePrerelease` | `false` | ✓ | List pre-release tags by default |
| `verifyManifests` | `true` | ✓ | Fetch each version and read its manifest |
| `maxVersions` | `50` | ✓ | Versions returned per repository (1–500) |
| `concurrency` | `2` | ✓ | Concurrent shallow fetches (1–8) |
| `timeoutMs` | `8000` | ✓ | Deadline of one Git command (1000–120000) |
| `indexTtlMs` | `300000` | ✓ | `ls-remote` cache lifetime (0–86400000) |
| `cacheBytes` | `536870912` | ✓ (entered in MiB) | Bare repository cache budget |
| `cacheDir` | `<DSH_HOME>/cache/git-versions` | — | Cache location; patch only, takes effect after a reload |

| Key | Default | Meaning |
|---|---|---|

## Safety boundaries

- Only read-only Git plumbing runs (`ls-remote`, `fetch`, `show`, `log`); no script from a repository is executed. Without a working tree there is no filter, hook, LFS download, or symlink creation.
- Git children get a scrubbed environment: no inherited `GIT_*` override, no terminal prompt, no askpass. Credentials stay with the system Git configuration.
- The HTTP route admits loopback peers, same-origin requests and a per-process token injected into the page; a write also requires the page confirmation.
- URLs are shown and logged without user information; the plugin stores no credentials.

## Known limits

- Only the current profile is managed. Another profile needs this plugin enabled in it.
- `git` must be on PATH; when it is missing the version list reports that, and installed plugins keep running.
- No registry versions, no automatic upgrade, no background polling.
- For an unpinned Git dependency the installed commit is read best-effort from pnpm module metadata; without it the version alone is shown and the rollback uses the saved spec.
- A private repository needs credentials the system Git already holds; the plugin never asks interactively.

## Troubleshooting

- Empty tab: check that the profile `dependencies` hold a `git+…`, `github:…` or `https://…` value.
- A version list reports a network failure: run the same `git ls-remote <url>` in a terminal.
- `bundle-in-use`: disable the layer that holds the package first.
- `restart-required`: restart DSH; the UI never claims the switch is already in effect.
