# dsh-git-versions

English | [简体中文](README.md)

A DSH plugin for managing the versions of plugins installed from Git: list a repository’s versions, downgrade, re-install another commit of the same version, and roll back when a switch fails.

## Features

- A **Git plugin versions** tab listing every Git-sourced bundle in the current profile with its installed version and commit, and the versions its repository offers (semantic tags, or branch commits collapsed by manifest version). Automatic following reads the branch this plugin tracks (named by the install spec, remembered from a switch, or the one holding the installed commit) and falls back to the default branch only when none exists; the selector above the version list reads any other branch. Each row has its own **Recheck** that bypasses the short-lived cache, and the version list has a branch switcher (automatic or one named branch) that keeps another branch reachable after a switch pinned the spec.
- A bundle detail section, shown only for a bundle that came from Git and styled like the page’s own version card (the installed version in one row, unfolding the versions to switch to).
- Source switch: a repository with releases offers **Automatic / Tags only / Commits only** above its version list, and a large number of tags can no longer push the branch commits out of the list. **Show more** at the bottom doubles one read's limit (up to 500) without changing the saved setting.
- Cache maintenance: the tab shows the cache folder, its size and the repository count, with open-folder and clear actions; version lists are persisted, so a restarted Host paints the last result first and refreshes behind it instead of resetting every row to “not checked yet”.
- Same-repository packages: other packages in the same repository (such as `components/xp` of `dsh-chime`) appear under the main row with their installed version, commit and sync state. A switch installs them first, verifies them together, rolls the whole group back on failure, and lets the dialog leave one behind.
- Newer version hint: when the installed version is below the newest one a repository offers, the row says "x.y.z available" so nothing has to be unfolded and compared by hand (a hint only; nothing updates by itself).
- No stuck checks: a timed-out git command takes its helpers down with it, repository locks are bounded too, and a page request that gets no answer within 60 seconds aborts with the old list kept and a retry offered.
- Self-update notice: switching the plugin itself shows a progress dialog styled like the confirmation, and the UI returns once the install finishes.
- Switching with an explicit confirmation, a downtime notice, a compatibility risk checkbox, per-item build-script approval, and automatic rollback on failure.
- A read-only agent tool, `git_plugin_versions`.

Full reference: [docs/DETAIL.en.md](docs/DETAIL.en.md).

## Install

Repository: [github.com/AkotaP/dsh-git-versions](https://github.com/AkotaP/dsh-git-versions). The package is a standard DSH bundle (`dsh.bundle.patch` + `dsh.client`); install it from the repository in any of these ways:

1. **Settings → Plugins → Add plugin**, paste the repository address: `https://github.com/AkotaP/dsh-git-versions`. The shorthand `github:AkotaP/dsh-git-versions` and the `git+https://…` form work just as well.
2. With the plugin management tool mounted, pass the same spec as `install_bundle`'s `target`.
3. **By hand**: put
   `"dsh-git-versions": "github:AkotaP/dsh-git-versions"` (the `git+https://…` form works too)
   into the profile `dependencies`, add the name to `dsh.profile.bundles`, then run `pnpm install` in the profile directory.
4. For local development, `"dsh-git-versions": "link:<this directory>"` still works.

Pin a commit with `https://github.com/AkotaP/dsh-git-versions#<40-character commit>` (the `git+https://…` prefix works too); the plugin itself recognises and manages that pinned form.

For GitHub, GitLab and Bitbucket a plain `https://` address is enough: pnpm stores it as the `github:…` shorthand. On a self-hosted Git server keep the `git+https://` prefix so pnpm knows it is a Git repository.

`engines.dsh` requires `>=0.2.3-alpha.2`.

## Configuration

The package page of `dsh-git-versions` (Settings → Plugins → Installed) carries the form; a save applies immediately. Keys and defaults are in [docs/DETAIL.en.md](docs/DETAIL.en.md#configuration). The row's `config` in the profile `cordis.patch.yml` overrides the same keys.

## Development

```bash
node tools/build-client.mjs        # builds client.js from src/client.js
node --test --test-isolation=none "test/**/*.test.js"
```

Read-only health route on the Host half: `GET /git-versions/health` (loopback only).

## License

MIT
