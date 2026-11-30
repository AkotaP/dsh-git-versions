/**
 * The one place Git processes are started: a scrubbed environment, a hard deadline, and a bounded
 * output buffer. Only read-only plumbing commands run through here (ls-remote, fetch, show, log);
 * nothing from a fetched repository is ever executed.
 */
import { spawn } from 'node:child_process';

/** Variables a Git child needs on this platform; everything else comes from the parent unchanged. */
const ENV_KEEP = [
  'PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'WINDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
  'LANG', 'LC_ALL', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'SSH_AUTH_SOCK', 'GIT_SSH', 'GIT_SSH_COMMAND',
  // A proxy is the user's own network setup, not an override of what this process does: a machine
  // that reaches GitHub only through HTTP(S)_PROXY must hand the same variables to the git child,
  // or every read here fails while the Host's own install (which inherits the full environment,
  // and honours the same variables) succeeds.
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'FTP_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'ftp_proxy',
];

/**
 * The environment of every Git command: no caller-supplied `GIT_*` override, no interactive prompt,
 * no LFS download, and a stable message locale so failure classification can match its text.
 * @param {NodeJS.ProcessEnv} [parent]
 * @returns {Record<string, string>}
 */
export function gitEnv(parent = process.env) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const name of ENV_KEEP) {
    const value = parent[name];
    if (typeof value === 'string' && value !== '') env[name] = value;
  }
  return {
    ...env,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_LITERAL_PATHSPECS: '1',
    ...env.GIT_SSH === undefined && env.GIT_SSH_COMMAND === undefined ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } : {},
  };
}

/**
 * Run one Git command.
 * @param {readonly string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, maxBytes?: number, signal?: AbortSignal, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, timedOut: boolean, overflowed: boolean, missing: boolean }>}
 */
export function runGit(args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  return new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn('git', [...args], {
        cwd: options.cwd,
        env: gitEnv(options.env),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: String(error), timedOut: false, overflowed: false, missing: true });
      return;
    }
    let stdout = '';
    let stderr = '';
    let overflowed = false;
    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      resolve({ code, stdout, stderr, timedOut, overflowed, missing: false });
    };
    const collect = (stream, chunk) => {
      const text = String(chunk);
      if (stream === 'stdout') {
        if (stdout.length + text.length > maxBytes) { overflowed = true; return; }
        stdout += text;
      } else {
        if (stderr.length + text.length > maxBytes) { overflowed = true; return; }
        stderr += text;
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);
    const abort = () => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted === true) abort();
    child.stdout?.on('data', chunk => { collect('stdout', chunk); });
    child.stderr?.on('data', chunk => { collect('stderr', chunk); });
    child.on('error', error => { stderr += String(error); finish(null); });
    child.on('close', code => { finish(code); });
  });
}

/** Output that names a connection failure or a deadline rather than a refusal by the server. */
const NETWORK_FAILURE = /Could not resolve host|Failed to connect|Connection (?:refused|reset|timed out)|Network is unreachable|Connection timed out|SSL|TLS|Could not read from remote repository|unable to access/i;
/** Output that names an authentication or authorization refusal. */
const DENIED_FAILURE = /Authentication failed|Permission denied|could not read Username|could not read Password|terminal prompts disabled|Repository not found|not found|access denied|403|401|Host key verification failed/i;

/**
 * Classify a failed Git command for the version list's `failure.kind`.
 * @param {string} text
 * @param {{ timedOut?: boolean, missing?: boolean }} [facts]
 * @returns {'network' | 'denied' | 'git-unavailable' | 'timeout'}
 */
export function classifyGitFailure(text, facts = {}) {
  if (facts.missing === true) return 'git-unavailable';
  if (facts.timedOut === true) return 'timeout';
  if (NETWORK_FAILURE.test(text)) return 'network';
  if (DENIED_FAILURE.test(text)) return 'denied';
  return 'network';
}

/**
 * One sentence for a failed command: its own last line, or the kind when it printed nothing.
 * @param {{ stdout: string, stderr: string, timedOut: boolean }} result
 * @param {string} label
 * @returns {string}
 */
export function gitDiagnostic(result, label) {
  const text = (result.stderr.trim() === '' ? result.stdout : result.stderr).trim();
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
  // Git's own refusal is the informative line; the lines after it are hints.
  const last = lines.find(line => /^(?:fatal|error):/i.test(line.trim())) ?? lines.at(-1) ?? '';
  if (last !== '') return `${label}: ${last.trim()}`;
  return result.timedOut ? `${label}: the command timed out` : `${label}: git exited without a diagnostic`;
}
