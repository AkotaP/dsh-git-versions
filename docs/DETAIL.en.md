# Git plugin versions

English | [简体中文](DETAIL.md)

Lists the plugins in the current profile that were installed from Git, reads the versions their repositories offer, and switches one plugin to any of them, downgrades included. A switch checks compatibility first and rolls back to the previous version when the target fails; packages that share the repository move to the same commit with it.

## Install

From the repository: **Settings → Plugins → Add plugin**, and paste `https://github.com/AkotaP/dsh-git-versions` (the `github:…` shorthand and the `git+https://…` form work too). The manual profile-dependency form and how to pin a commit are in the [README](../README.en.md#install).

## Where it appears

- **Settings → Plugins → Git plugin versions**: every Git-sourced bundle with its installed version and commit; the profile is re-read on every open (an uninstalled bundle cannot linger), each row has **Recheck** to bypass the short-lived cache, one button checks all, and the version list carries a branch switcher (automatic following or one named branch), so a branch is still reachable after a switch pinned the spec to a commit. A repository with releases also gets a **Show** choice beside it: **Automatic** (tags plus the tracked branch), **Tags only** (no branch is read; faster), or **Commits only** (the tracked branch, default branch included when releases exist). Both choices are remembered per row, so refresh and retry keep them.
- **Newer version hint**: when a row's list holds a version above the installed one, the row shows a "x.y.z available" badge (the detail section shows it too). It only informs — nothing updates by itself and no extra remote read is made, because it uses the list the page already has. It stays hidden when the version number cannot be read, or when the installed copy is already the newest, including a branch commit newer than every tag.
- **Bundle detail page → Git plugin versions section**: shown only for a bundle that came from Git; same data as the tab, styled like the page's own version card: one row for the installed version and commit, unfolding the versions to switch to.
- An empty tab means the profile has no Git dependency. Registry versions stay in the plugin page section that already lists them.

## Same-repository packages

One repository can hold several packages, but only the main one carries `dsh.bundle` (for example `dsh-chime` and the `components/xp` package in its repository). The others are not bundles and never become rows of their own; this plugin finds them in the profile's top-level dependencies: a Git source in the same repository, a `path:` subdirectory, and a directory other than the main package's.

- Each main row lists its packages underneath: installed version, short commit, and **in sync / behind / missing**.
- A switch installs them first and the main bundle second. If any package fails, the main bundle is left untouched and the packages already installed go back to the commit they had before the switch; if the main bundle fails, it is rolled back first and the packages follow.
- The confirmation dialog lists every package that will move and can leave one behind (unchecked, this time). The Host re-reads the profile on every switch instead of trusting the page's plan.
- These packages have no `dsh.bundle`, so the plugin manager cannot install them: the Host runs the launcher's own pnpm (the Desktop's bundled pnpm understands the `path:` subdirectory form). Registry dependencies and `link:` dependencies are unaffected.
- The installed commit comes from pnpm's module manifest, then from a commit the dependency spec pins. Without either, only the version is known and a rollback falls back to the saved spec.

## Where versions come from

1. `git ls-remote` reads tags and heads; tag names are filtered by semantic version first.
2. Each candidate tag is fetched at depth 1 and its `package.json` is read: the manifest `version` is displayed, and the tag name only orders the list.
3. A tag name that disagrees with the manifest is displayed by the manifest and marked as mismatched.
4. A repository without semantic tags falls back to walking branches and collapsing on manifest version changes. Automatic following reads the branch the saved spec names (`#playground`), the branch a switch last came from, and any branch whose tip is the installed commit (at most four); the default branch stands in only when none of those exists, and the branch selector above the version list reads any other branch.
5. Two commits of one version collapse to the one with the newer commit date, unless that version is the installed one, in which case the installed commit is the row. A commit that is both tagged and on a walked branch is listed once, as its tag.
6. A repository with tags lists the tags by default and does not walk the default branch, whose points the tags already cover. The commits of a non-default branch are added as branch rows when the saved spec names it, a switch came from it, or the installed commit is its tip. Use the **Show** choice to see one source alone.
7. The tracked branch's rows claim their slots first and tags fill the rest, so a repository with many tags can no longer hide every branch commit; "N more versions are not listed" still reports what was left out.

Bare repositories live under `<DSH_HOME>/cache/git-versions/<sha1 of the url>`, evicted least-recently-used first within a 512 MiB budget. `ls-remote` answers and version lists are cached in process for `indexTtlMs` (five minutes by default), and each list is also written to `lists.json` in the same directory: a restarted Host reuses it inside that window. The configured `maxVersions` is only the default page size: when rows remain unread, **Show more** appears under the list and doubles the limit of that one read (10 → 20 → 40 …, up to 500) without touching the saved setting; changing the branch or the **Show** choice returns to the default. Expanding tags costs a shallow fetch and a manifest read per new tag, and expanding commits digs deeper into the branch window, which is why it doubles instead of loading everything at once; an expanded list stays in memory and is not written to `lists.json`. Cache entries are reused as **data parts**: release rows and walked branch commits are kept apart, an explicit branch and an automatic read that lands on the same branch share one branch part, and switching the **Show** source reads only the part that is genuinely missing (an automatic view skips the default branch when releases cover it, so "Commits only" is the case that reads it). Only an expired part (`indexTtlMs`), a manual **Recheck**, or the first read of a branch or some tags reaches the remote; changing the installed version no longer invalidates a branch part, because the version collapse is recomputed against the current installed commit. Parts live in process memory only: after a Host restart, lists read before are painted immediately from `lists.json`, while a source, branch or limit never read before must fill its parts again. The tab paints each row from a `stale=1` read first (memory or disk, whatever the age) and then refreshes by TTL, so a restart never opens on an empty list: it shows the last result with a spinner until the fresh read lands. Each branch's list is cached on its own, and an explicit branch's entry does not change with the installed commit: the first read of a branch pays for the fetch (`ls-remote`, that branch's shallow fetch, first manifest reads), and later visits hit the cache, including after a switch. The branch a switch came from is remembered in `branches.json` beside them; both are hints, and clearing the cache removes both. The tab ends with a cache row: the folder, its size, the repository count and the configured limit, plus **Open cache folder** and **Clear cache**. Clearing removes the repositories together with the in-process version cache, so the next check reads the remote again.

## Network and proxies

Every remote read runs through a `git` child process this plugin starts, and that child keeps the caller's `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` (either case), so a machine that reaches GitHub only through an environment proxy behaves like the Host's own plugin install. A proxy set in git configuration (`git config --global http.proxy`) works as well. `timeoutMs` bounds each command: at its deadline the child is killed together with the ssh / remote helpers it started, and the caller is answered after at most one more second whether or not the pipes closed. Repository tasks also queue and run under their own deadlines and release their slot on timeout, so a later check never waits behind a stuck one forever. Requests from the page that get no answer within 60 seconds are aborted, keeping the row's previous list and showing a retryable error.

## What a switch does

1. Resolve the target version to a full commit and read that commit manifest (the page passes the branch the row came from; a commit the list no longer holds is fetched by id and read the same way).
2. Judge DSH compatibility from the manifest; an incompatible target requires the risk checkbox in the UI.
3. Install the same-repository packages first: one `pnpm add "<name>@<spec pinned to the target>"` each, verified against the profile's spec and the installed package. A failure rolls those back and leaves the main bundle completely untouched.
4. Record the installed version, commit and enablement as the main bundle's rollback point.
5. Remove the dependency through the plugin manager.
6. Install `git+<repository>#<commit>` (plus `&path:<subdir>` for a monorepo) and verify that the installed package and version are the requested ones.
7. On failure, roll the main bundle back first, then reinstall the packages at the commits they had before the switch, and report both outcomes honestly.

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
| `maxVersions` | `50` | ✓ | Default versions returned per repository (1–500); **Show more** raises one read |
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
