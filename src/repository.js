/**
 * One bare repository per remote URL under the plugin cache: fetched by depth, without file contents,
 * and read by object id. A working tree would run filters, hooks, LFS downloads, and symlink creation
 * from untrusted content; reading blobs straight out of a bare object store runs none of them.
 *
 * The clone is partial (blob:none): a fetch brings commits and trees of one level, and reading a file
 * lazily downloads that one blob. A server that refuses the filter gets a plain shallow fetch instead.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyGitFailure, gitDiagnostic, runGit } from './git.js';

/** A Git operation that failed in a way the caller reports rather than throws away. */
export class GitError extends Error {
  /**
   * @param {'network' | 'denied' | 'git-unavailable' | 'timeout' | 'too-large' | 'unknown'} kind
   * @param {string} message
   */
  constructor(kind, message) {
    super(message);
    this.name = 'GitError';
    this.kind = kind;
  }
}

/** @param {string} path */
async function directoryBytes(path) {
  let total = 0;
  /** @type {import('node:fs').Dirent[]} */
  let entries;
  try { entries = await readdir(path, { withFileTypes: true, recursive: true }); } catch { return 0; }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try { total += (await stat(join(entry.parentPath ?? entry.path ?? path, entry.name))).size; } catch { /* raced with removal */ }
  }
  return total;
}

/**
 * One Windows path as Explorer receives it. Explorer parses its own command line and splits
 * fields at commas and equals signs, so the path goes as a file URI with both escaped; non-ASCII
 * escapes are decoded back because Explorer rejects them in a file URI and opens Documents
 * instead. The same encoding DSH's own opener uses.
 * @param {string} windowsPath
 * @returns {string}
 */
export function explorerTarget(windowsPath) {
  return pathToFileURL(windowsPath, { windows: true }).href
    .replace(/(?:%[89A-F][0-9A-F])+/gi, escaped => decodeURIComponent(escaped))
    .replaceAll(',', '%2C')
    .replaceAll('=', '%3D');
}

/** A failure of git fetch that a wipe-and-retry can repair (an interrupted earlier fetch, a moved shallow file). */
const REPAIRABLE = /shallow|did not send all necessary objects|unable to read|index\.lock|bad object|corrupt|empty repository/i;
/** A server answer that says the partial-clone filter is not available, which a plain shallow fetch avoids. */
const FILTER_REFUSED = /filtering not recognized|does not support filter|filter.*(?:not supported|unsupported)|unexpected filter/i;
/** The marker that records the promisor configuration of one cached repository. */
const PARTIAL_MARKER = '.git-versions-partial';
/** The file that remembers the branch a switch came from, so a pinned spec can still list it. */
const BRANCH_HINTS = 'branches.json';
/** The file the resolver's version lists survive a Host restart in, beside the bare repositories. */
const LISTS_FILE = 'lists.json';
/** How many repository lists that file keeps; the oldest go first. */
const LISTS_LIMIT = 60;
/** How many repositories the hint file keeps; it is a hint, not a record worth growing. */
const BRANCH_HINT_LIMIT = 100;

/**
 * Bare repositories keyed by remote URL, with a shared size budget.
 */
export class RepositoryCache {
  /**
   * @param {{ dir: string, maxBytes?: number, timeoutMs?: number, logger?: { warn: Function } }} options
   */
  constructor(options) {
    this.dir = options.dir;
    this.config = options.config;
    this.maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxRepositoryBytes = Math.max(64 * 1024 * 1024, Math.floor(this.maxBytes / 4));
    this.logger = options.logger;
    this.applyConfig();
    /** Per-repository queues: one holder and the callers waiting for it. */
    /** @type {Map<string, { busy: boolean, waiters: { resolve: (release: () => void) => void, reject: (error: Error) => void, timer?: NodeJS.Timeout }[] }>} */
    this.locks = new Map();
    /** Test/constructor overrides for the lock deadline; undefined derives them from timeoutMs. */
    this.lockWaitMs = Number.isFinite(options.lockWaitMs) && options.lockWaitMs > 0 ? options.lockWaitMs : undefined;
    this.lockTaskMs = Number.isFinite(options.lockTaskMs) && options.lockTaskMs > 0 ? options.lockTaskMs : undefined;
    /** @type {Map<string, boolean>} */
    this.filterSupported = new Map();
    /** @type {boolean | undefined} */
    this.available = undefined;
    /** Serializes list-cache writes, so two parallel listings never drop each other's entry. */
    this.listWrites = Promise.resolve();
  }

  /** Re-read the live limits a saved settings form may have changed. */
  applyConfig() {
    const config = this.config;
    if (config === undefined) return;
    if (Number.isInteger(config.cacheBytes) && config.cacheBytes >= 1024 * 1024) {
      this.maxBytes = config.cacheBytes;
      this.maxRepositoryBytes = Math.max(64 * 1024 * 1024, Math.floor(this.maxBytes / 4));
    }
    if (Number.isInteger(config.timeoutMs) && config.timeoutMs >= 1000) this.timeoutMs = config.timeoutMs;
  }

  /** @param {string} url */
  keyOf(url) {
    return createHash('sha1').update(url).digest('hex');
  }

  /** @param {string} url */
  dirOf(url) {
    return join(this.dir, this.keyOf(url));
  }

  /**
   * The key branch hints are filed under: the same repository directory a source names.
   * @param {{ origin?: string, subdir?: string | null }} source
   */
  hintKey(source) {
    return String(source?.origin ?? '') + '#' + String(source?.subdir ?? '');
  }

  /** Every branch hint on disk, or nothing when the file is absent or unreadable. */
  async branchHints() {
    try {
      const doc = JSON.parse(await readFile(join(this.dir, BRANCH_HINTS), 'utf8'));
      return doc !== null && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    } catch { return {}; }
  }

  /**
   * The branch a bundle was last switched from, kept so the list can follow it after the spec was
   * pinned to a commit and lost the ref. The resolver only walks branches the remote still has, so
   * a stale hint costs one lookup and nothing else.
   * @param {{ origin?: string, subdir?: string | null }} source
   * @returns {Promise<string | undefined>}
   */
  async branchHint(source) {
    const branch = (await this.branchHints())[this.hintKey(source)];
    return typeof branch === 'string' && branch !== '' ? branch : undefined;
  }

  /**
   * Remember the branch one switch came from. A read-only cache must never fail a switch, so a
   * write error is swallowed: the hint only feeds the next listing.
   * @param {{ origin?: string, subdir?: string | null }} source
   * @param {string} branch
   */
  async setBranchHint(source, branch) {
    if (typeof branch !== 'string' || branch === '') return;
    const hints = await this.branchHints();
    hints[this.hintKey(source)] = branch;
    const kept = Object.fromEntries(Object.entries(hints).slice(-BRANCH_HINT_LIMIT));
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, BRANCH_HINTS), JSON.stringify(kept, undefined, 2) + '\n', 'utf8');
    } catch { /* the hint is an optimisation, never a fact the profile depends on */ }
  }

  /**
   * Run one operation with exclusive use of a repository directory, so two fetches never share an index.
   * Waiting and execution are both bounded: a task that never settles must not hold the lock (and
   * every later check queued behind it) forever. A timed-out task releases the lock; the git
   * commands it started still have their own deadline.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} task
   * @param {{ waitMs?: number, taskMs?: number }} [options]
   * @returns {Promise<T>}
   */
  async exclusive(key, task, options = {}) {
    const waitMs = Number.isFinite(options.waitMs) && options.waitMs > 0
      ? options.waitMs : this.lockWaitMs ?? Math.max(120_000, this.timeoutMs * 12);
    const taskMs = Number.isFinite(options.taskMs) && options.taskMs > 0
      ? options.taskMs : this.lockTaskMs ?? Math.max(120_000, this.timeoutMs * 6);
    const release = await this.acquire(key, waitMs);
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(task),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.logger?.warn?.('git-versions: repository task exceeded ' + String(taskMs) + ' ms; releasing its lock');
            reject(new GitError('timeout', 'the repository task timed out after ' + String(taskMs) + ' ms'));
          }, taskMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      release();
    }
  }

  /**
   * Take one place in a repository's queue. Resolves with the release callback, or rejects when
   * the wait exceeds waitMs so a stuck holder cannot queue callers forever.
   * @param {string} key
   * @param {number} waitMs
   * @returns {Promise<() => void>}
   */
  acquire(key, waitMs) {
    let gate = this.locks.get(key);
    if (gate === undefined) {
      gate = { busy: false, waiters: [] };
      this.locks.set(key, gate);
    }
    const makeRelease = () => {
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const next = gate.waiters.shift();
        if (next !== undefined) {
          clearTimeout(next.timer);
          next.resolve(makeRelease());
          return;
        }
        gate.busy = false;
        if (this.locks.get(key) === gate) this.locks.delete(key);
      };
    };
    if (!gate.busy) {
      gate.busy = true;
      return Promise.resolve(makeRelease());
    }
    return new Promise((resolve, reject) => {
      /** @type {{ resolve: (release: () => void) => void, reject: (error: Error) => void, timer?: NodeJS.Timeout }} */
      const waiter = { resolve, reject };
      waiter.timer = setTimeout(() => {
        const index = gate.waiters.indexOf(waiter);
        if (index !== -1) gate.waiters.splice(index, 1);
        reject(new GitError('timeout', 'timed out waiting ' + String(waitMs) + ' ms for the repository lock'));
      }, waitMs);
      gate.waiters.push(waiter);
    });
  }

  /** Confirm git runs at least once; Windows reports a missing command as an ordinary exit code. */
  async requireGit() {
    if (this.available !== undefined) return;
    const result = await runGit(['--version'], { timeoutMs: this.timeoutMs });
    if (result.missing || result.code !== 0) throw new GitError('git-unavailable', 'git is not available on PATH');
    this.available = true;
  }

  /**
   * Create the bare repository for one URL, or reuse and re-point the one already cached.
   * @param {string} url
   */
  async ensure(url) {
    const dir = this.dirOf(url);
    let created = false;
    try { await stat(join(dir, 'HEAD')); } catch {
      created = true;
      await rm(dir, { recursive: true, force: true });
      await mkdir(this.dir, { recursive: true });
      const init = await runGit(['init', '--bare', '--quiet', dir], { timeoutMs: this.timeoutMs });
      if (init.code !== 0) throw new GitError('unknown', gitDiagnostic(init, 'git init'));
    }
    // The promisor configuration makes a missing blob fetchable on read; without it a blobless fetch
    // would leave files permanently unreadable. It is written once per repository directory.
    if (created || !existsSync(join(dir, PARTIAL_MARKER))) {
      for (const [name, value] of [
        ['remote.origin.url', url],
        ['remote.origin.promisor', 'true'],
        ['remote.origin.partialclonefilter', 'blob:none'],
        ['extensions.partialClone', 'origin'],
      ]) {
        const configured = await runGit(['--git-dir', dir, 'config', name, value], { timeoutMs: this.timeoutMs });
        if (configured.code !== 0) throw new GitError('unknown', gitDiagnostic(configured, 'git config ' + name));
      }
      await writeFile(join(dir, PARTIAL_MARKER), new Date().toISOString() + '\n');
    }
    return dir;
  }

  /** Point the promisor remote at one transport of the same repository. */
  async setOrigin(url, dir) {
    await runGit(['--git-dir', dir, 'config', 'remote.origin.url', url], { timeoutMs: this.timeoutMs });
  }

  /**
   * List a remote's refs without fetching objects. https is tried first, then the SSH form of the same
   * repository, which is what a private host that refuses https needs.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {{ signal?: AbortSignal, refresh?: boolean }} [options]
   * @returns {Promise<string>}
   */
  async lsRemote(source, options = {}) {
    this.applyConfig();
    await this.requireGit();
    const urls = [source.url, ...source.sshUrl === undefined ? [] : [source.sshUrl]];
    /** @type {{ kind: string, message: string } | undefined} */
    let failure;
    for (const url of urls) {
      const result = await runGit(['ls-remote', '--symref', '--', url, 'refs/heads/*', 'refs/tags/*', 'HEAD'], {
        timeoutMs: this.timeoutMs, signal: options.signal, maxBytes: 4 * 1024 * 1024,
      });
      if (result.code === 0) return result.stdout;
      failure = { kind: classifyGitFailure(result.stderr + result.stdout, result), message: gitDiagnostic(result, 'git ls-remote') };
    }
    throw new GitError(failure?.kind ?? 'unknown', failure?.message ?? 'git ls-remote failed');
  }

  /**
   * Fetch one ref at a bounded depth and return the commit it names.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {string} ref full ref name, such as refs/tags/v1.0.0
   * @param {{ depth?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<string>}
   */
  async fetchRef(source, ref, options = {}) {
    this.applyConfig();
    const key = this.keyOf(source.url);
    return this.exclusive(key, async () => {
      const dir = await this.ensure(source.url);
      const local = 'refs/git-versions/' + createHash('sha1').update(ref).digest('hex');
      const depth = String(options.depth ?? 1);
      const run = async (url, filter) => {
        const args = ['fetch', '--quiet', '--no-tags', '--depth', depth];
        if (filter) args.push('--filter=blob:none');
        args.push(url, '+' + ref + ':' + local);
        return runGit(args, { cwd: dir, timeoutMs: Math.max(this.timeoutMs, 15000), signal: options.signal, maxBytes: 1024 * 1024 });
      };
      const filter = this.filterSupported.get(source.url) !== false;
      let result = await run(source.url, filter);
      if (result.code !== 0 && filter && FILTER_REFUSED.test(result.stderr + result.stdout)) {
        // A server without filter support is cached as such, so later fetches go straight to shallow.
        this.filterSupported.set(source.url, false);
        result = await run(source.url, false);
      }
      if (result.code !== 0 && REPAIRABLE.test(result.stderr + result.stdout)) {
        await rm(dir, { recursive: true, force: true });
        result = await run(source.url, this.filterSupported.get(source.url) !== false);
      }
      if (result.code !== 0 && source.sshUrl !== undefined) {
        await this.setOrigin(source.sshUrl, dir);
        result = await run(source.sshUrl, this.filterSupported.get(source.url) !== false);
      }
      if (result.code !== 0) throw new GitError(classifyGitFailure(result.stderr + result.stdout, result), gitDiagnostic(result, 'git fetch ' + ref));
      const resolved = await runGit(['rev-parse', local + '^{commit}'], { cwd: dir, timeoutMs: this.timeoutMs });
      const commit = resolved.stdout.trim();
      if (resolved.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) throw new GitError('unknown', 'git could not resolve ' + ref);
      await this.touch(dir);
      const bytes = await directoryBytes(dir);
      if (bytes > this.maxRepositoryBytes) {
        await rm(dir, { recursive: true, force: true });
        throw new GitError('too-large', 'the repository exceeds ' + String(this.maxRepositoryBytes) + ' bytes at depth ' + depth);
      }
      await this.enforceBudget();
      return commit;
    });
  }

  /**
   * Make one commit reachable when only its id is known, as an annotated tag's peeled line gives.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {string} commit
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<boolean>}
   */
  async fetchCommit(source, commit, options = {}) {
    this.applyConfig();
    const key = this.keyOf(source.url);
    return this.exclusive(key, async () => {
      const dir = await this.ensure(source.url);
      const filter = this.filterSupported.get(source.url) !== false ? ['--filter=blob:none'] : [];
      let result = await runGit(['fetch', '--quiet', '--no-tags', '--depth', '1', ...filter, source.url, commit], {
        cwd: dir, timeoutMs: Math.max(this.timeoutMs, 15000), signal: options.signal, maxBytes: 512 * 1024,
      });
      if (result.code === 0) { await this.touch(dir); return true; }
      if (source.sshUrl !== undefined) {
        await this.setOrigin(source.sshUrl, dir);
        result = await runGit(['fetch', '--quiet', '--no-tags', '--depth', '1', source.sshUrl, commit], {
          cwd: dir, timeoutMs: Math.max(this.timeoutMs, 15000), signal: options.signal, maxBytes: 512 * 1024,
        });
        if (result.code === 0) { await this.touch(dir); return true; }
      }
      return false;
    });
  }

  /**
   * Read one file out of a commit without a working tree; a missing blob is fetched lazily from the
   * promisor remote, which is why the origin URL is kept current.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {string} commit
   * @param {string} path slash-separated path inside the repository
   * @param {{ signal?: AbortSignal, maxBytes?: number }} [options]
   * @returns {Promise<{ text: string, truncated: boolean }>}
   */
  async readFile(source, commit, path, options = {}) {
    this.applyConfig();
    const dir = this.dirOf(source.url);
    const maxBytes = options.maxBytes ?? 1024 * 1024;
    const result = await runGit(['show', commit + ':' + path], { cwd: dir, timeoutMs: Math.max(this.timeoutMs, 15000), signal: options.signal, maxBytes });
    if (result.code !== 0) {
      const text = result.stderr + result.stdout;
      if (/could not fetch|unable to fetch|remote|packfile/i.test(text)) {
        throw new GitError(classifyGitFailure(text, result), gitDiagnostic(result, 'git show ' + path));
      }
      throw new GitError('unknown', gitDiagnostic(result, 'git show ' + path));
    }
    if (result.overflowed) throw new GitError('too-large', path + ' exceeds ' + String(maxBytes) + ' bytes');
    return { text: result.stdout, truncated: false };
  }

  /**
   * The committer date of one commit, as milliseconds since the epoch.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {string} commit
   * @returns {Promise<number | undefined>}
   */
  async commitDate(source, commit) {
    this.applyConfig();
    const dir = this.dirOf(source.url);
    const result = await runGit(['log', '-1', '--format=%cI', commit], { cwd: dir, timeoutMs: this.timeoutMs });
    if (result.code !== 0) return undefined;
    const at = Date.parse(result.stdout.trim());
    return Number.isFinite(at) ? at : undefined;
  }

  /**
   * The newest commits reachable from one ref, newest first.
   * @param {ReturnType<import('./spec.js').parseGitSource>} source
   * @param {string} ref
   * @param {number} limit
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<{ commit: string, date: number | undefined }[]>}
   */
  async recentCommits(source, ref, limit, options = {}) {
    this.applyConfig();
    const commit = await this.fetchRef(source, ref, { depth: limit, signal: options.signal });
    const dir = this.dirOf(source.url);
    const result = await runGit(['log', '-n' + String(limit), '--format=%H%x09%cI', commit], { cwd: dir, timeoutMs: this.timeoutMs });
    if (result.code !== 0) return [{ commit, date: await this.commitDate(source, commit) }];
    return result.stdout.split(/\r?\n/).filter(line => line.trim() !== '').flatMap((line) => {
      const [sha, date] = line.split('\t');
      if (sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) return [];
      const at = date === undefined ? Number.NaN : Date.parse(date);
      return [{ commit: sha, date: Number.isFinite(at) ? at : undefined }];
    });
  }

  /** @param {string} dir */
  async touch(dir) {
    const now = new Date();
    try { await utimes(dir, now, now); } catch { /* a repository just removed by the budget */ }
  }

  /** Remove least recently used repositories until the cache fits its budget again. */
  async enforceBudget() {
    this.applyConfig();
    /** @type {{ path: string, bytes: number, at: number }[]} */
    const entries = [];
    let entriesOnDisk;
    try { entriesOnDisk = await readdir(this.dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entriesOnDisk) {
      if (!entry.isDirectory()) continue;
      const path = join(this.dir, entry.name);
      let at = 0;
      try { at = (await stat(path)).mtimeMs; } catch { continue; }
      entries.push({ path, bytes: await directoryBytes(path), at });
    }
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    if (total <= this.maxBytes) return;
    entries.sort((a, b) => a.at - b.at);
    for (const entry of entries) {
      if (total <= this.maxBytes * 0.8) break;
      try { await rm(entry.path, { recursive: true, force: true }); total -= entry.bytes; } catch { /* in use */ }
    }
    this.logger?.warn?.('git-versions: cache trimmed to ' + String(total) + ' bytes');
  }

  /**
   * What the cache holds on disk, for the maintenance row: the directory itself, how many bare
   * repositories sit in it, their total size, and the configured budget they are evicted against.
   * A directory that does not exist yet reads as empty rather than as an error.
   * @returns {Promise<{ dir: string, bytes: number, repositories: number, maxBytes: number }>}
   */
  async stats() {
    this.applyConfig();
    const stats = { dir: this.dir, bytes: 0, repositories: 0, maxBytes: this.maxBytes };
    let entries;
    try { entries = await readdir(this.dir, { withFileTypes: true }); } catch { return stats; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      stats.repositories += 1;
      stats.bytes += await directoryBytes(join(this.dir, entry.name));
    }
    return stats;
  }

  /**
   * Show the cache directory in the platform file manager. Windows hands Explorer a file URI with
   * no SW_HIDE: hiding this child also hides the folder window it would raise, and a bare path is
   * misread at its commas. A launcher that cannot start rejects, so the page can say so instead of
   * reporting a success that never happened.
   * @returns {Promise<string>} the directory that was opened
   */
  async openDirectory() {
    await mkdir(this.dir, { recursive: true });
    const command = process.platform === 'win32' ? 'explorer.exe'
      : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? [explorerTarget(this.dir)] : [this.dir];
    await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      child.once('error', error => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch { /* already gone */ }
        resolve();
      });
    });
    return this.dir;
  }

  /** Every persisted version list, or nothing when the file is absent or unreadable. */
  async listCache() {
    try {
      const doc = JSON.parse(await readFile(join(this.dir, LISTS_FILE), 'utf8'));
      return doc !== null && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    } catch { return {}; }
  }

  /**
   * One persisted list, when the file holds an entry for that key.
   * @param {string} key
   * @returns {Promise<{ at: number, list: any } | undefined>}
   */
  async readListCache(key) {
    const entry = (await this.listCache())[key];
    if (entry === null || typeof entry !== 'object') return undefined;
    return typeof entry.at === 'number' && entry.list !== undefined ? { at: entry.at, list: entry.list } : undefined;
  }

  /**
   * Persist one list so a Host restart does not forget what was just read. Writes are serialized and
   * never fail a listing: the file is an optimisation, not a fact the profile depends on.
   * @param {string} key
   * @param {{ at: number, list: any }} entry
   */
  async writeListCache(key, entry) {
    const task = async () => {
      const cache = await this.listCache();
      cache[key] = entry;
      const kept = Object.fromEntries(Object.entries(cache).slice(-LISTS_LIMIT));
      try {
        await mkdir(this.dir, { recursive: true });
        await writeFile(join(this.dir, LISTS_FILE), JSON.stringify(kept), 'utf8');
      } catch { /* a read-only cache must not fail a listing */ }
    };
    this.listWrites = this.listWrites.then(task, task);
    await this.listWrites;
  }

  /** Forget every persisted version list without touching the bare repositories. */
  async clearListCache() {
    try { await rm(join(this.dir, LISTS_FILE), { force: true }); } catch { /* absent */ }
  }

  /** Drop every cached repository, as a maintenance action offers. */
  async clear() {
    try { await rm(this.dir, { recursive: true, force: true }); } catch { /* absent */ }
  }
}
