/**
 * Running pnpm in the profile for a dependency the plugin manager cannot install.
 *
 * A satellite has no `dsh.bundle`, so `pluginManager.installBundle` rejects it with `not-bundle`;
 * it must go through pnpm directly. The launcher's own pnpm is used when the profile supplies one
 * (Desktop ships 11.28.5, and its `path:` support is what makes satellites installable at all),
 * otherwise the one on `PATH`.
 */
import { spawn } from 'node:child_process';

/** Bound on one `pnpm add`; a Git clone over a slow link is the reason this is generous. */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/** How much of pnpm's output is kept for the diagnostic returned to the page. */
const MAX_OUTPUT_CHARS = 20000;

/**
 * Whether the command needs a shell wrapper: `pnpm` on Windows is a `.cmd`, which cannot be
 * spawned directly, and the spec contains `&`, so the argument is quoted instead of split.
 * @param {any} manager
 * @param {string} argument
 * @returns {{ command: string, args: string[] }}
 */
function commandLine(manager, argument) {
  if (manager !== undefined && typeof manager.command === 'string' && manager.command !== '') {
    return { command: manager.command, args: [...(Array.isArray(manager.args) ? manager.args : []), 'add', argument] };
  }
  if (process.platform === 'win32') {
    return {
      command: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', 'pnpm add "' + argument.replaceAll('"', '\\"') + '"'],
    };
  }
  return { command: 'pnpm', args: ['add', argument] };
}

/**
 * Install one dependency at one spec in the profile.
 * @param {{
 *   profileContext?: any, profileDir: string, name: string, spec: string,
 *   signal?: AbortSignal, onLog?: (text: string) => void, timeoutMs?: number,
 * }} options
 * @returns {Promise<{ code: number | null, signal: string | null, output: string, timedOut: boolean, aborted: boolean, error: string | null }>}
 */
export function addProfileDependency(options) {
  const manager = options.profileContext?.packageManager;
  const env = { ...process.env, ...(manager !== undefined && typeof manager.env === 'object' ? manager.env : {}) };
  const { command, args } = commandLine(manager, options.name + '@' + options.spec);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise(resolve => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn(command, args, { cwd: options.profileDir, env, windowsHide: true });
    } catch (error) {
      resolve({ code: null, signal: null, output: '', timedOut: false, aborted: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    let output = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const append = chunk => {
      const text = String(chunk);
      output = (output + text).slice(-MAX_OUTPUT_CHARS);
      options.onLog?.(text);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    const onAbort = () => { aborted = true; child.kill(); };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal, output, timedOut, aborted, error: null });
    };
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ code: null, signal: null, output, timedOut, aborted, error: error instanceof Error ? error.message : String(error) });
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}
