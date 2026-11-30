/**
 * Version discovery: one remote's tags and heads in, a de-duplicated and sorted list of installable
 * versions out, each with the commit it names, the manifest version it actually declares, and whether
 * the running DSH accepts it.
 *
 * A tag name is only a hint. The manifest at that commit decides the version that is displayed, because
 * repositories rename tags, cut releases from a branch, or carry several packages in one tree.
 */
import { GitError } from './repository.js';
import { isSemverTag } from './spec.js';

/** @typedef {{ version: string, commit: string, ref: string | undefined, channel: 'stable' | 'prerelease' | 'branch', publishedAt: number | undefined, manifestVersion: string | undefined, tagMismatch: boolean, compatibility: { compatible: boolean, unknown: boolean, runtimeVersion: string, requirements: Record<string, string> }, hasBuildScript: boolean, installed: boolean }} GitVersion */

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
/** How many branches one listing walks: each costs a shallow fetch and a manifest read per commit. */
const MAX_BRANCHES = 4;

/** @param {string} version */
export function parseSemver(version) {
  const match = SEMVER.exec(String(version).trim());
  if (match === null) return undefined;
  const prerelease = match[4] === undefined ? [] : match[4].split('.');
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease };
}

/** @param {string[]} a @param {string[]} b */
function compareIdentifiers(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNumber = /^\d+$/.test(left);
    const rightNumber = /^\d+$/.test(right);
    if (leftNumber && rightNumber) {
      const difference = Number(left) - Number(right);
      if (difference !== 0) return difference < 0 ? -1 : 1;
    } else if (leftNumber !== rightNumber) {
      return leftNumber ? -1 : 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Compare two semantic versions, prerelease rules included and build metadata ignored.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (left === undefined || right === undefined) return a === b ? 0 : a < b ? -1 : 1;
  for (const field of ['major', 'minor', 'patch']) {
    if (left[field] !== right[field]) return left[field] < right[field] ? -1 : 1;
  }
  return compareIdentifiers(left.prerelease, right.prerelease);
}

/** A comparator whose version may be partial: `>=0.2` compares 0.2.0 and up. @param {string} text */
function comparatorOf(text) {
  const match = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(text);
  if (match === null) return undefined;
  const major = Number(match[2]);
  const minor = match[3] === undefined ? 0 : Number(match[3]);
  const patch = match[4] === undefined ? 0 : Number(match[4]);
  return { operator: match[1] ?? '=', major, minor, patch, partial: match[3] === undefined || match[4] === undefined, prerelease: match[5] };
}

/** @param {{ major: number, minor: number, patch: number, prerelease?: string }} version */
function textOf(version) {
  return `${version.major}.${version.minor}.${version.patch}${version.prerelease === undefined ? '' : `-${version.prerelease}`}`;
}

/**
 * Whether one version satisfies one comparator. Prerelease versions participate (the Host evaluates its
 * own requirements with includePrerelease), so a prerelease of the required version is accepted.
 * @param {string} version
 * @param {{ operator: string, major: number, minor: number, patch: number, partial: boolean, prerelease?: string }} comparator
 * @returns {boolean}
 */
function satisfiesComparator(version, comparator) {
  const parsed = parseSemver(version);
  if (parsed === undefined) return false;
  const base = textOf(comparator);
  const order = compareSemver(version, base);
  switch (comparator.operator) {
    case '>': return order > 0;
    case '>=': return order >= 0;
    case '<': return order < 0;
    case '<=': return order <= 0;
    case '^': {
      if (order < 0) return false;
      const ceiling = comparator.major > 0
        ? `${comparator.major + 1}.0.0`
        : comparator.minor > 0 ? `0.${comparator.minor + 1}.0` : `0.0.${comparator.patch + 1}`;
      return compareSemver(version, ceiling) < 0;
    }
    case '~': {
      if (order < 0) return false;
      const ceiling = `${comparator.major}.${comparator.minor + 1}.0`;
      return compareSemver(version, ceiling) < 0;
    }
    default:
      if (comparator.partial) {
        return parsed.major === comparator.major && parsed.minor === comparator.minor;
      }
      return compareSemver(version, base) === 0;
  }
}

/**
 * Whether a version meets one range. `||` joins alternatives; `a - b` and `>=… <…` both work. An
 * unreadable range answers true so a malformed requirement never hides a version the Host might accept;
 * callers that need three-valued truth use {@link rangeIsReadable} first.
 * @param {string} version
 * @param {string} range
 * @returns {boolean}
 */
export function satisfiesRange(version, range) {
  const text = String(range).trim();
  if (text === '' || text === '*' || text.toLowerCase() === 'latest') return true;
  return text.split('||').some(alternative => {
    const part = alternative.trim();
    if (part === '') return false;
    const hyphen = /^([^\s]+)\s+-\s+([^\s]+)$/.exec(part);
    if (hyphen !== null) {
      const low = comparatorOf(hyphen[1]);
      const high = comparatorOf(hyphen[2]);
      if (low === undefined || high === undefined) return true;
      return compareSemver(version, textOf(low)) >= 0 && compareSemver(version, textOf(high)) <= 0;
    }
    const tokens = part.split(/\s+/).filter(token => token !== '');
    const comparators = tokens.map(comparatorOf);
    if (comparators.some(item => item === undefined)) return true;
    return comparators.every(item => satisfiesComparator(version, item));
  });
}

/**
 * Whether a range is one this resolver fully understands; a false answer makes compatibility unknown
 * rather than wrongly compatible.
 * @param {string} range
 * @returns {boolean}
 */
export function rangeIsReadable(range) {
  const text = String(range).trim();
  if (text === '' || text === '*' || text.toLowerCase() === 'latest') return true;
  return text.split('||').every(alternative => {
    const part = alternative.trim();
    const hyphen = /^([^\s]+)\s+-\s+([^\s]+)$/.exec(part);
    if (hyphen !== null) return comparatorOf(hyphen[1]) !== undefined && comparatorOf(hyphen[2]) !== undefined;
    return part.split(/\s+/).filter(token => token !== '').every(token => comparatorOf(token) !== undefined);
  });
}

/**
 * Read a manifest's DSH requirements the way the Host does: an own `engines.dsh` range decides alone,
 * otherwise each `@deepseek-ai/dsh*` peer must match.
 * @param {Record<string, unknown>} manifest
 * @param {string} runtimeVersion
 * @returns {{ compatible: boolean, unknown: boolean, runtimeVersion: string, requirements: Record<string, string> }}
 */
export function compatibilityOf(manifest, runtimeVersion) {
  /** @type {Record<string, string>} */
  const requirements = {};
  let unknown = false;
  const engines = manifest.engines;
  if (engines !== null && typeof engines === 'object' && Object.hasOwn(engines, 'dsh')) {
    const range = /** @type {Record<string, unknown>} */ (engines).dsh;
    if (typeof range !== 'string') return { compatible: false, unknown: true, runtimeVersion, requirements: { 'engines.dsh': String(range) } };
    if (!rangeIsReadable(range)) unknown = true;
    else if (!satisfiesRange(runtimeVersion, range)) requirements['engines.dsh'] = range;
    return { compatible: Object.keys(requirements).length === 0, unknown, runtimeVersion, requirements };
  }
  const peers = manifest.peerDependencies;
  if (peers !== null && typeof peers === 'object') {
    for (const [name, raw] of Object.entries(/** @type {Record<string, unknown>} */ (peers))) {
      if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue;
      if (typeof raw !== 'string') { unknown = true; requirements[name] = String(raw); continue; }
      const range = ['workspace:^', 'workspace:~', 'workspace:*'].includes(raw) ? runtimeVersion : raw;
      if (!rangeIsReadable(range)) unknown = true;
      else if (!satisfiesRange(runtimeVersion, range)) requirements[name] = raw;
    }
  }
  return { compatible: Object.keys(requirements).length === 0, unknown, runtimeVersion, requirements };
}

/**
 * Split `git ls-remote --tags --heads --symref` output.
 * @param {string} text
 * @returns {{ head: string | undefined, symref: string | undefined, tags: { name: string, sha: string }[], branches: { name: string, sha: string }[] }}
 */
export function parseLsRemote(text) {
  /** @type {string | undefined} */ let head;
  /** @type {string | undefined} */ let symref;
  /** @type {Map<string, string>} */ const tags = new Map();
  /** @type {Map<string, string>} */ const peeled = new Map();
  /** @type {{ name: string, sha: string }[]} */ const branches = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const symrefMatch = /^ref:\s+(\S+)\s+HEAD$/.exec(line);
    if (symrefMatch !== null) {
      symref = symrefMatch[1].replace(/^refs\/heads\//, '');
      continue;
    }
    const match = /^([0-9a-f]{40})\t(\S+)$/.exec(line);
    if (match === null) continue;
    const [, sha, ref] = match;
    if (ref === 'HEAD') { head = sha; continue; }
    if (ref.startsWith('refs/tags/')) {
      const name = ref.slice('refs/tags/'.length);
      if (name.endsWith('^{}')) peeled.set(name.slice(0, -3), sha);
      else tags.set(name, sha);
      continue;
    }
    if (ref.startsWith('refs/heads/')) branches.push({ name: ref.slice('refs/heads/'.length), sha });
  }
  return {
    head, symref,
    tags: [...tags.entries()].map(([name, sha]) => ({ name, sha: peeled.get(name) ?? sha })),
    branches,
  };
}

/**
 * Collapse candidate versions that share a version number, keeping the candidate whose commit is newest
 * (a release re-tagged, or a branch commit that carries a version already released).
 * @template {{ version: string, commit: string, publishedAt?: number }} T
 * @param {T[]} entries
 * @returns {T[]}
 */
export function collapseVersions(entries) {
  /** @type {Map<string, T>} */ const kept = new Map();
  for (const entry of entries) {
    const current = kept.get(entry.version);
    if (current === undefined) { kept.set(entry.version, entry); continue; }
    const left = current.publishedAt ?? 0;
    const right = entry.publishedAt ?? 0;
    if (right > left) kept.set(entry.version, entry);
  }
  return [...kept.values()];
}

/**
 * A manifest's install-time scripts, which pnpm may ask the user to approve.
 * @param {Record<string, unknown>} manifest
 * @returns {boolean}
 */
export function hasBuildScript(manifest) {
  const scripts = manifest.scripts;
  if (scripts === null || typeof scripts !== 'object') return false;
  return ['preinstall', 'install', 'postinstall', 'prepare'].some(name => typeof (/** @type {Record<string, unknown>} */ (scripts))[name] === 'string');
}

/**
 * One remote's versions, cached by origin, pre-release preference and branch plan for a short while.
 */
export class VersionResolver {
  /**
   * @param {{ repository: import('./repository.js').RepositoryCache, runtimeVersion: string, config: { indexTtlMs?: number, verifyManifests?: boolean, maxVersions?: number, concurrency?: number, timeoutMs?: number, includePrerelease?: boolean }, logger?: { warn: Function } }} options
   */
  constructor(options) {
    this.repository = options.repository;
    this.runtimeVersion = options.runtimeVersion;
    this.config = options.config ?? {};
    this.logger = options.logger;
    /** @type {Map<string, { at: number, list: any }>} */
    this.cache = new Map();
    /** @type {Map<string, { at: number, refs: ReturnType<typeof parseLsRemote> }>} */
    this.refs = new Map();
    this.applyConfig();
  }

  /** Re-read the live limits a saved settings form may have changed. */
  applyConfig() {
    const config = this.config;
    this.indexTtlMs = Number.isInteger(config.indexTtlMs) ? config.indexTtlMs : 300000;
    this.verifyManifests = config.verifyManifests !== false;
    this.maxVersions = Number.isInteger(config.maxVersions) ? config.maxVersions : 50;
    this.concurrency = Math.max(1, Number.isInteger(config.concurrency) ? config.concurrency : 2);
    this.timeoutMs = Number.isInteger(config.timeoutMs) ? config.timeoutMs : 8000;
    this.includePrerelease = config.includePrerelease === true;
  }

  /**
   * The key names every local fact a listing depends on, so a spec that names another branch, a
   * branch a switch remembered, or another installed commit never reuses this list.
   * @param {any} source
   * @param {boolean} prerelease
   * @param {string | undefined} hint
   * @param {string | null | undefined} installedCommit
   */
  cacheKey(source, prerelease, hint, installedCommit, requested) {
    // An explicit branch is read on its own: the remembered branch and the installed commit only
    // shape the automatic plan, so they must not invalidate that branch's cached list.
    if (typeof requested === 'string' && requested !== '') {
      return [source.origin, source.subdir ?? '', prerelease ? 'pre' : 'stable', 'branch:' + requested].join('#');
    }
    return [source.origin, source.subdir ?? '', prerelease ? 'pre' : 'stable',
      source.ref ?? '', hint ?? '', installedCommit ?? ''].join('#');
  }

  /** Drop every cached list, memory and disk, so an explicit refresh really goes to the remote. */
  clear() {
    this.cache.clear();
    this.refs.clear();
    return this.repository.clearListCache?.() ?? Promise.resolve();
  }

  /**
   * The empty list a failed read returns, in the same shape a successful one has.
   * @param {any} source
   * @param {{ installedVersion?: string, installedCommit?: string | null }} options
   */
  emptyList(source, options) {
    return {
      name: '', url: source.url, subdir: source.subdir ?? null,
      fetchedAt: Date.now(), hasTags: false, defaultBranch: null, branches: [],
      heads: [], requestedBranch: null,
      installedVersion: options.installedVersion ?? null, installedCommit: options.installedCommit ?? null,
      versions: [], omitted: 0, failure: null,
    };
  }

  /**
   * The branches one listing walks. An explicit request wins and is the only branch read, which is
   * what makes a branch reachable again after a switch pinned the spec; otherwise the plan is the
   * branch the saved spec installed from, the branch a switch last came from, and any branch whose
   * tip is the installed commit. The default branch is only the fallback when none of those exists:
   * once the page offers a branch selector, "automatic" should mean the branch this plugin tracks,
   * not that branch mixed with the default one.
   * @param {any} source
   * @param {ReturnType<typeof parseLsRemote>} refs
   * @param {string | null | undefined} installedCommit
   * @param {string | undefined} hint
   * @param {string | undefined} requested
   * @returns {{ defaultBranch: string, names: string[] }}
   */
  branchPlan(source, refs, installedCommit, hint, requested) {
    const defaultBranch = refs.symref ?? 'main';
    const heads = new Map(refs.branches.map(branch => [branch.name, branch.sha]));
    /** @type {string[]} */
    const names = [];
    if (typeof requested === 'string' && requested !== '' && heads.has(requested)) {
      return { defaultBranch, names: [requested] };
    }
    const add = name => {
      if (typeof name !== 'string' || name === '' || !heads.has(name) || names.includes(name)) return;
      if (names.length >= MAX_BRANCHES) return;
      names.push(name);
    };
    add(source?.ref);
    add(hint);
    if (typeof installedCommit === 'string' && installedCommit !== '') {
      for (const branch of refs.branches) if (branch.sha === installedCommit) add(branch.name);
    }
    // Nothing above named a branch, so the default one is the line this repository is tracked on.
    if (names.length === 0 && heads.has(defaultBranch)) names.push(defaultBranch);
    return { defaultBranch, names };
  }

  /**
   * Keep the branch a switch came from, so the next listing still follows it once the spec is
   * pinned to a commit and no longer carries the ref.
   * @param {any} source
   * @param {string | undefined} branch
   */
  async rememberBranch(source, branch) {
    await this.repository.setBranchHint?.(source, branch);
  }

  /**
   * @param {any} source
   * @param {{ signal?: AbortSignal }} [options]
   */
  async refsOf(source, options = {}) {
    this.applyConfig();
    const key = source.origin;
    const cached = this.refs.get(key);
    if (cached !== undefined && Date.now() - cached.at < this.indexTtlMs) return cached.refs;
    const text = await this.repository.lsRemote(source, options);
    const refs = parseLsRemote(text);
    this.refs.set(key, { at: Date.now(), refs });
    return refs;
  }

  /**
   * The last list read for one source and branch, whatever its age, so the page can paint what it
   * already knows while a fresh read runs. Memory first, then the persisted file; undefined when
   * this profile has never read that repository (or that branch).
   * @param {any} source
   * @param {{ includePrerelease?: boolean, branch?: string, installedVersion?: string, installedCommit?: string | null }} [options]
   * @returns {Promise<any | undefined>}
   */
  async cached(source, options = {}) {
    this.applyConfig();
    const prerelease = options.includePrerelease === true || this.includePrerelease;
    const requested = typeof options.branch === 'string' && options.branch !== '' ? options.branch : undefined;
    const hint = await this.repository.branchHint?.(source);
    const key = this.cacheKey(source, prerelease, hint, options.installedCommit, requested);
    const memory = this.cache.get(key);
    if (memory !== undefined) return this.markInstalled(memory.list, options);
    const stored = await this.repository.readListCache?.(key);
    if (stored === undefined) return undefined;
    return this.markInstalled({ ...stored.list, cachedAt: stored.at }, options);
  }

  /**
   * The versions one repository offers.
   * @param {any} source
   * @param {{ refresh?: boolean, includePrerelease?: boolean, signal?: AbortSignal, installedVersion?: string, installedCommit?: string | null }} [options]
   * @returns {Promise<any>}
   */
  async list(source, options = {}) {
    this.applyConfig();
    const prerelease = options.includePrerelease === true || this.includePrerelease;
    const requested = typeof options.branch === 'string' && options.branch !== '' ? options.branch : undefined;
    const hint = await this.repository.branchHint?.(source);
    const key = this.cacheKey(source, prerelease, hint, options.installedCommit, requested);
    const cached = this.cache.get(key);
    if (cached !== undefined && options.refresh !== true && Date.now() - cached.at < this.indexTtlMs) {
      return this.markInstalled(cached.list, options);
    }
    // The list a previous Host process persisted: a restart inside the window shows versions
    // instead of every row reading "not checked yet".
    const stored = options.refresh === true ? undefined : await this.repository.readListCache?.(key);
    if (stored !== undefined && Date.now() - stored.at < this.indexTtlMs) {
      this.cache.set(key, stored);
      return this.markInstalled(stored.list, options);
    }
    let refs;
    try {
      if (options.refresh === true) this.refs.delete(source.origin);
      refs = await this.refsOf(source, options);
    } catch (error) {
      const failure = error instanceof GitError
        ? { kind: error.kind, message: error.message }
        : { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
      // A failed refresh keeps whatever the profile already saw, even when that list is stale.
      const fallback = cached ?? stored;
      if (fallback !== undefined) return this.markInstalled({ ...fallback.list, failure, fetchedAt: Date.now() }, options);
      return { ...this.emptyList(source, options), failure };
    }
    const plan = this.branchPlan(source, refs, options.installedCommit, hint, requested);
    const heads = refs.branches.map(branch => branch.name)
      .sort((left, right) => left === plan.defaultBranch ? -1 : right === plan.defaultBranch ? 1 : left.localeCompare(right));
    const explicit = requested !== undefined && plan.names.length === 1 && plan.names[0] === requested;
    const base = {
      ...this.emptyList(source, options),
      fetchedAt: Date.now(), defaultBranch: plan.defaultBranch, branches: plan.names,
      heads, requestedBranch: explicit ? requested : null,
    };
    const tagCandidates = refs.tags
      .map(tag => ({ ...tag, semver: isSemverTag(tag.name) }))
      .filter(tag => tag.semver !== undefined)
      .filter(tag => prerelease || tag.semver.prerelease === false)
      .sort((a, b) => compareSemver(b.semver.version, a.semver.version));
    base.hasTags = refs.tags.some(tag => isSemverTag(tag.name) !== undefined);
    /** @type {any[]} */
    let versions = [];
    let omitted = 0;
    if (tagCandidates.length > 0) {
      versions = await this.verifyTags(source, tagCandidates.slice(0, this.maxVersions), options);
      omitted = Math.max(0, tagCandidates.length - this.maxVersions);
    }
    // A release tag is what a tag-carrying repository lists, and its default branch would only
    // repeat points already covered, so that branch is walked only for a repository without
    // releases. A branch the spec names, or the one a switch came from, is always worth reading.
    const walk = explicit || !base.hasTags ? plan.names : plan.names.filter(name => name !== plan.defaultBranch);
    /** @type {{ kind: string, message: string } | null} */
    let branchFailure = null;
    for (const branch of walk) {
      try {
        for (const row of await this.verifyBranch(source, branch, options)) {
          if (versions.some(version => version.commit === row.commit)) continue;
          versions.push(row);
        }
      } catch (error) {
        branchFailure ??= error instanceof GitError
          ? { kind: error.kind, message: error.message }
          : { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (versions.length > this.maxVersions) {
      omitted += versions.length - this.maxVersions;
      versions = versions.slice(0, this.maxVersions);
    }
    base.omitted = omitted;
    base.versions = versions;
    if (base.failure === null && branchFailure !== null) base.failure = branchFailure;
    const at = Date.now();
    this.cache.set(key, { at, list: base });
    await this.repository.writeListCache?.(key, { at, list: base });
    return this.markInstalled(base, options);
  }

  /**
   * Read each tag's manifest, two at a time, and build one row per distinct commit.
   * @param {any} source @param {any[]} candidates @param {{ signal?: AbortSignal }} options
   */
  async verifyTags(source, candidates, options) {
    /** @type {Map<string, any>} */
    const commits = new Map();
    /** @type {any[]} */
    const rows = [];
    const queue = [...candidates];
    const worker = async () => {
      for (;;) {
        const candidate = queue.shift();
        if (candidate === undefined) return;
        const tagRef = `refs/tags/${candidate.name}`;
        try {
          const commit = commits.get(candidate.sha) ?? await this.repository.fetchRef(source, tagRef, { signal: options.signal });
          commits.set(candidate.sha, commit);
          const row = await this.rowFor(source, commit, tagRef, candidate.semver, options);
          rows.push(row);
        } catch (error) {
          // A tag that cannot be fetched still names a commit; show it, unverified, instead of dropping it.
          this.logger?.warn?.(`git-versions: could not verify tag ${candidate.name}: ${error instanceof Error ? error.message : String(error)}`);
          rows.push({
            version: candidate.semver.version, commit: candidate.sha, ref: candidate.name,
            channel: candidate.semver.prerelease ? 'prerelease' : 'stable', publishedAt: undefined,
            manifestVersion: undefined, tagMismatch: false,
            compatibility: { compatible: true, unknown: true, runtimeVersion: this.runtimeVersion, requirements: {} },
            hasBuildScript: false, installed: false,
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, candidates.length) }, worker));
    return collapseVersions(rows).sort((a, b) => compareSemver(b.version, a.version));
  }

  /**
   * Read the newest commits of one branch and keep the point where each version appeared.
   * @param {any} source @param {string} branch @param {{ signal?: AbortSignal }} options
   */
  async verifyBranch(source, branch, options) {
    const limit = Math.min(this.maxVersions, 50);
    // A branch that cannot be read is the caller's failure to report, not an empty branch: the
    // page must not say "no versions" when the read itself failed.
    const commits = await this.repository.recentCommits(source, `refs/heads/${branch}`, limit, options);
    /** @type {any[]} */
    const rows = [];
    for (const entry of commits) {
      try {
        const row = await this.rowFor(source, entry.commit, undefined, undefined, options);
        rows.push({ ...row, channel: 'branch', branch, publishedAt: entry.date });
      } catch (error) {
        this.logger?.warn?.(`git-versions: unreadable manifest at ${entry.commit}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Walking newest to oldest, the first commit of a version is the one to offer; the installed
    // commit wins over it, so the row the page marks as current is the one the profile runs.
    /** @type {Map<string, any>} */
    const kept = new Map();
    for (const row of rows) {
      const current = kept.get(row.version);
      if (current === undefined) { kept.set(row.version, row); continue; }
      if (row.commit === options.installedCommit && current.commit !== options.installedCommit) kept.set(row.version, row);
    }
    return [...kept.values()];
  }

  /**
   * One version row from one commit.
   * @param {any} source @param {string} commit @param {string | undefined} tagRef @param {{ version: string, prerelease: boolean } | undefined} semver @param {{ signal?: AbortSignal }} options
   */
  async rowFor(source, commit, tagRef, semver, options) {
    const path = `${source.subdir === undefined ? '' : `${source.subdir}/`}package.json`;
    /** @type {Record<string, unknown> | undefined} */
    let manifest;
    if (this.verifyManifests) {
      const file = await this.repository.readFile(source, commit, path, { signal: options.signal, maxBytes: 1024 * 1024 });
      try { manifest = JSON.parse(file.text); } catch { manifest = undefined; }
    }
    const version = typeof manifest?.version === 'string' && manifest.version.trim() !== ''
      ? manifest.version.trim()
      : semver?.version ?? '0.0.0';
    const tagVersion = semver?.version;
    const parsedVersion = parseSemver(version);
    const prerelease = parsedVersion !== undefined && parsedVersion.prerelease.length > 0;
    return {
      version, commit, ref: tagRef === undefined ? undefined : tagRef.replace(/^refs\/tags\//, ''),
      channel: prerelease ? 'prerelease' : 'stable',
      publishedAt: await this.repository.commitDate(source, commit),
      manifestVersion: typeof manifest?.version === 'string' ? manifest.version : undefined,
      tagMismatch: tagVersion !== undefined && tagVersion !== version,
      compatibility: manifest === undefined
        ? { compatible: true, unknown: true, runtimeVersion: this.runtimeVersion, requirements: {} }
        : compatibilityOf(manifest, this.runtimeVersion),
      hasBuildScript: manifest === undefined ? false : hasBuildScript(manifest),
      installed: false,
    };
  }

  /**
   * One version row read straight from a commit the page already showed. A switch uses it when its
   * fresh list no longer holds that commit (the page read another branch, or the commit left a
   * shallow window): the commit is fetched by id and its manifest read, so compatibility and build
   * scripts are still checked before anything is removed.
   * @param {any} source
   * @param {string} commit
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<any | undefined>}
   */
  async rowForCommit(source, commit, options = {}) {
    if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/i.test(commit)) return undefined;
    const sha = commit.toLowerCase();
    const fetched = await this.repository.fetchCommit(source, sha, { signal: options.signal });
    if (fetched !== true) return undefined;
    const row = await this.rowFor(source, sha, undefined, undefined, options);
    return { ...row, channel: 'branch' };
  }

  /**
   * Mark the row the profile currently runs, preferring the commit when both facts are known.
   * @param {any} list @param {{ installedVersion?: string, installedCommit?: string | null }} options
   */
  markInstalled(list, options) {
    const commit = options.installedCommit ?? list.installedCommit;
    const version = options.installedVersion ?? list.installedVersion;
    return {
      ...list,
      installedVersion: version ?? null,
      installedCommit: commit ?? null,
      versions: list.versions.map(row => ({
        ...row,
        installed: commit !== undefined && commit !== null ? row.commit === commit : version !== undefined && row.version === version,
      })),
    };
  }

  /**
   * The commit one version resolves to, reading the remote again only when the cached list predates it.
   * @param {any} source
   * @param {{ version: string, signal?: AbortSignal }} options
   * @returns {Promise<string | undefined>}
   */
  async resolveCommit(source, options) {
    let list = await this.list(source, { signal: options.signal });
    let row = list.versions.find(candidate => candidate.version === options.version);
    if (row === undefined && list.failure === null) {
      list = await this.list(source, { signal: options.signal, refresh: true });
      row = list.versions.find(candidate => candidate.version === options.version);
    }
    return row?.commit;
  }
}
