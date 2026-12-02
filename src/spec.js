/**
 * Git install-spec reading: which repository a saved dependency names, where its package sits in
 * that repository, and which commit (if any) the saved spec pins.
 *
 * The saved value comes from `BundleInfo.source`, which the plugin manager has already stripped of
 * user information and made absolute. Every shape pnpm accepts is read here so the resolver and the
 * switcher speak one vocabulary; anything that is not a Git address returns undefined and is ignored.
 */

/** Hosts pnpm's shorthands stand for. */
const SHORTHAND_HOSTS = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org',
  gist: 'gist.github.com',
};

const FULL_COMMIT = /^[0-9a-f]{40}$/i;
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

/**
 * Remove the credentials of an http(s) URL: everything up to the last `@` before the path.
 * @param {string} text
 * @returns {string}
 */
export function stripUserInfo(text) {
  return String(text).replace(/^((?:git\+)?https?:\/\/)[^/]*@/i, '$1');
}

/**
 * The first seven characters of a commit, or the value itself when it is not a full commit.
 * @param {string | undefined} sha
 * @returns {string}
 */
export function shortSha(sha) {
  if (typeof sha !== 'string' || sha.length === 0) return '';
  return sha.slice(0, 7);
}

/**
 * Whether a tag name is a semantic version, and whether it names a prerelease.
 * @param {string} name
 * @returns {{ version: string, prerelease: boolean } | undefined}
 */
export function isSemverTag(name) {
  const match = SEMVER.exec(String(name).trim());
  if (match === null) return undefined;
  const version = `${match[1]}.${match[2]}.${match[3]}${match[4] === undefined ? '' : `-${match[4]}`}${match[5] === undefined ? '' : `+${match[5]}`}`;
  return { version, prerelease: match[4] !== undefined };
}

/**
 * Read one saved dependency value into the repository it names.
 * @param {string} raw
 * @returns {{ spec: string, transport: 'https' | 'ssh' | 'file', origin: string, url: string, sshUrl: string | undefined, subdir: string | undefined, pinned: string | undefined, ref: string | undefined } | undefined}
 */
export function parseGitSource(raw) {
  if (typeof raw !== 'string') return undefined;
  const spec = stripUserInfo(raw.trim());
  if (spec === '') return undefined;
  const hash = spec.indexOf('#');
  const location = hash === -1 ? spec : spec.slice(0, hash);
  const fragment = hash === -1 ? '' : spec.slice(hash + 1);
  const parameters = fragment === '' ? [] : fragment.split('&');
  const paths = parameters.filter(part => part.startsWith('path:'));
  const commits = parameters.filter(part => !part.startsWith('path:'));
  // pnpm reads the last of repeated parameters, so a spec naming two commits names none.
  const pinned = commits.length === 1 && FULL_COMMIT.test(commits[0]) ? commits[0].toLowerCase() : undefined;
  // A fragment that is neither a commit nor a semver range names the branch or tag pnpm installed
  // from: `github:owner/repo#playground`. The version list follows that ref instead of only the
  // default branch, which is the one thing the saved spec alone can tell it.
  const ref = pinned === undefined && commits.length === 1 && commits[0].trim() !== '' && !/^semver:/i.test(commits[0])
    ? commits[0].trim()
    : undefined;
  const subdir = paths.length === 0 ? undefined : paths.at(-1).slice('path:'.length).replace(/^\/+|\/+$/g, '') || undefined;

  const shorthand = /^([a-z]+):(.*)$/i.exec(location);
  const shorthandHost = shorthand === null ? undefined : SHORTHAND_HOSTS[shorthand[1].toLowerCase()];
  if (shorthandHost !== undefined) {
    const path = shorthand[2].replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (path === '') return undefined;
    const url = `https://${shorthandHost}/${path}.git`;
    return { spec, transport: 'https', origin: `${shorthandHost}/${path}`, url, sshUrl: `ssh://git@${shorthandHost}/${path}.git`, subdir, pinned, ref };
  }

  const scp = /^([^@/\s]+)@([^:/\s]+):(.*)$/.exec(location);
  if (scp !== null && !/^[a-z][a-z0-9+.-]*:\/\//i.test(location)) {
    const path = scp[3].replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (path === '') return undefined;
    return {
      spec, transport: 'ssh', origin: `${scp[2].toLowerCase()}/${path}`,
      url: `ssh://${scp[1]}@${scp[2]}/${path}.git`, sshUrl: undefined, subdir, pinned, ref,
    };
  }

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(location);
  if (scheme === null) return undefined;
  const protocol = scheme[1].toLowerCase().replace(/^git\+/, '');
  if (protocol === 'file') {
    // A local repository is a legitimate Git source; keep the URL as given, which is what pnpm saved.
    const raw = location.replace(/^git\+/i, '');
    const pathname = new URL(raw).pathname.replace(/\\/g, '/');
    return { spec, transport: 'file', origin: ('file://' + pathname).toLowerCase(), url: raw, sshUrl: undefined, subdir, pinned, ref };
  }
  let parsed;
  try { parsed = new URL(location.replace(/^git\+/i, '')); } catch { return undefined; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'ssh:') return undefined;
  const host = parsed.host;
  const path = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  if (host === '' || path === '') return undefined;
  const sshUrl = parsed.protocol === 'ssh:' ? undefined : `ssh://git@${host}/${path}.git`;
  const url = parsed.protocol === 'ssh:'
    ? `ssh://${parsed.username === '' ? 'git@' : `${parsed.username}@`}${host}/${path}.git`
    : `${parsed.protocol}//${host}/${path}.git`;
  return {
    spec, transport: parsed.protocol === 'ssh:' ? 'ssh' : 'https',
    origin: `${host.toLowerCase()}/${path}`, url, sshUrl, subdir, pinned, ref,
  };
}

/**
 * The address pnpm accepts for this source, without the commit: a codeload tarball URL names a
 * snapshot, so it is rewritten to the GitHub shorthand that names the same repository.
 * @param {ReturnType<typeof parseGitSource>} source
 * @returns {string}
 */
function installableBase(source) {
  const tarball = /^codeload\.github\.com\/([^/]+\/[^/]+)\/tar\.gz\//i.exec(source.origin ?? '');
  if (tarball !== null) return 'github:' + tarball[1];
  return source.transport === 'ssh' ? source.url : `git+${source.url}`;
}

/**
 * The install spec that pins one commit of the same repository directory the source names.
 * @param {ReturnType<typeof parseGitSource>} source
 * @param {string} commit
 * @returns {string}
 */
export function pinnedSpec(source, commit) {
  const base = installableBase(source);
  const path = source.subdir === undefined || source.subdir === null ? '' : `&path:${source.subdir}`;
  return `${base}#${commit}${path}`;
}

/**
 * The install spec that installs the source at whatever its default branch now holds.
 * @param {ReturnType<typeof parseGitSource>} source
 * @returns {string}
 */
export function floatingSpec(source) {
  return installableBase(source);
}

/**
 * Whether two sources name the same repository directory.
 * @param {{ origin: string, subdir?: string }} a
 * @param {{ origin: string, subdir?: string }} b
 * @returns {boolean}
 */
export function sameOrigin(a, b) {
  return a.origin.toLowerCase() === b.origin.toLowerCase() && (a.subdir ?? '') === (b.subdir ?? '');
}

/**
 * The canonical identity of the repository a source comes from: lower-case host and path, without
 * the protocol or the codeload wrapping. The same repository is saved as `github:owner/repo`,
 * `git+https://github.com/owner/repo.git`, `git@github.com:owner/repo` or a codeload tarball
 * URL depending on who wrote the dependency, and all of them have to compare equal.
 * @param {{ origin: string }} source
 * @returns {string}
 */
export function canonicalOrigin(source) {
  const origin = String(source?.origin ?? '').toLowerCase();
  const tarball = /^codeload\.github\.com\/([^/]+\/[^/]+)\/tar\.gz\//.exec(origin);
  if (tarball !== null) return `github.com/${tarball[1]}`;
  return origin.replace(/^www\./, '');
}

/**
 * Whether two sources come from the same Git repository, whatever directory and transport each
 * uses. `sameOrigin` compares package directories; this compares repositories, which is what a
 * satellite group needs.
 * @param {{ origin: string }} a
 * @param {{ origin: string }} b
 * @returns {boolean}
 */
export function sameRepository(a, b) {
  return canonicalOrigin(a) === canonicalOrigin(b);
}
