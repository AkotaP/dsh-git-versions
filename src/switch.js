/**
 * Switching one bundle to one commit of its own repository, with the rollback point recorded before
 * anything is removed.
 *
 * The Host's updateBundle deliberately refuses a downgrade and a re-install of an unpinned Git spec,
 * because it cannot guarantee a rollback. This executor owns that guarantee instead: it removes the
 * bundle through the same pnpm path the Plugins page uses, installs the pinned commit, verifies the
 * dependency, and reinstalls the recorded commit when the target fails.
 *
 * A bundle can share its repository with packages that are not bundles at all (a client-only
 * component, say). Those cannot go through the plugin manager, so they are installed with pnpm
 * directly. They are installed first: a satellite that fails leaves the main bundle untouched, and
 * the main bundle is never briefly running against a satellite from another commit.
 */
import { declaredDependencies, installedCommits, installedVersion } from './profile.js';
import { addProfileDependency } from './pnpm.js';
import { planSatellites } from './satellites.js';
import { parseGitSource, pinnedSpec, shortSha } from './spec.js';

/** @param {unknown} error */
function messageOf(error) {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

/** The last lines of a package manager run, as the page shows them beside the failure. */
function tailOf(output) {
  return String(output ?? '').trim().split(/\r?\n/).slice(-3).join('\n');
}

/**
 * One same-repository package's part in a switch.
 * @typedef {{ name: string, subdir: string, from: { version: string | null, commit: string | null },
 *   to: { version: string | null, commit: string }, ok: boolean, skipped: boolean, unchanged: boolean,
 *   error: { code: string, message: string } | null,
 *   rollback: { ok: boolean, error: { code: string, message: string } | null } | null }} SatelliteResult
 */

/**
 * One switch's outcome, in the shape the route returns.
 * @typedef {{ name: string, requestId: string | null, from: { version: string | null, commit: string | null },
 *   to: { version: string, commit: string }, ok: boolean, application: string, removed: boolean, installed: boolean,
 *   rollback: { application: string, ok: boolean, error: { code: string, message: string } | null } | null,
 *   satellites: SatelliteResult[], warnings: string[],
 *   pendingBuilds: string[], requiresRisk: boolean, error: { code: string, message: string } | null,
 *   nextStep: string | null, exemption?: { granted: boolean, packageVersion: string, runtimeVersion: string } }} SwitchResult
 */

/**
 * The failure a ChangeResult carries, or a generic one when it carries none.
 * @param {any} result
 * @returns {{ code: string, message: string } | null}
 */
function errorOf(result) {
  if (result === undefined || result === null) return null;
  if (result.application !== 'failed' && result.application !== 'cancelled') return null;
  const error = result.error;
  if (error !== null && typeof error === 'object') {
    return {
      code: typeof error.code === 'string' ? error.code : 'operation-error',
      message: typeof error.diagnostic === 'string' ? error.diagnostic : JSON.stringify(error),
    };
  }
  const pkg = result.packageResult;
  const text = pkg !== null && typeof pkg === 'object' && typeof pkg.output === 'string'
    ? pkg.output.trim().split(/\r?\n/).slice(-3).join('\n')
    : '';
  return {
    code: result.application === 'cancelled' ? 'cancelled' : 'operation-error',
    message: text !== '' ? text : 'the package operation failed',
  };
}

export class SwitchExecutor {
  /**
   * @param {{
   *   pluginManager: any, versions: import('./versions.js').VersionResolver, runtimeVersion: string,
   *   logger?: { warn: Function }, profileDir?: string, profileContext?: any,
   *   plan?: (row: any) => { satellites: any[], warning: string | null },
   *   add?: (request: any) => Promise<any>, emit?: (type: string, payload: any) => void,
   * }} options
   */
  constructor(options) {
    this.pluginManager = options.pluginManager;
    this.versions = options.versions;
    this.runtimeVersion = options.runtimeVersion;
    this.logger = options.logger;
    this.profileDir = options.profileDir;
    this.profileContext = options.profileContext;
    this.plan = options.plan ?? (row => (this.profileDir === undefined || row.git === undefined
      ? { satellites: [], warning: null }
      : planSatellites(this.profileDir, row.name, row.git)));
    this.add = options.add ?? (request => addProfileDependency({
      profileContext: this.profileContext, profileDir: this.profileDir, ...request,
    }));
    this.emit = options.emit ?? (() => {});
    /** Running switches, so a cancellation can stop the satellite install it is in. */
    this.requests = new Map();
  }

  /**
   * Install one satellite at one commit and verify it landed there.
   *
   * pnpm's exit code alone is not trusted: a profile can exit non-zero over unrelated ignored build
   * scripts while the install itself succeeded, and the reverse (exit 0 with the wrong commit) is
   * what a rollback must catch. The profile files decide.
   * @param {any} satellite the plan entry, with its parsed source under __source
   * @param {string} commit
   * @param {string | null} requestId
   * @param {AbortSignal} signal
   * @returns {Promise<{ error: { code: string, message: string } | null, outcome: any }>}
   */
  async installSatellite(satellite, commit, requestId, signal) {
    const spec = pinnedSpec(satellite.__source, commit);
    this.emit('install-state', { requestId, phase: 'installing' });
    this.emit('install-log', { requestId, stream: 'stdout', text: 'git-versions: pnpm add ' + satellite.name + '@' + spec + '\n' });
    const outcome = await this.add({
      name: satellite.name,
      spec,
      signal,
      onLog: text => this.emit('install-log', { requestId, stream: 'stdout', text }),
    });
    return { error: this.verifySatellite(satellite.name, commit, outcome), outcome };
  }

  /**
   * Why an install did not take, or null when the profile holds the expected commit. A satellite
   * without a recorded commit (never installed, or installed by another package manager) only has
   * to exist; an explicit commit must match.
   * @param {string} name
   * @param {string | null} commit
   * @param {any} outcome
   * @returns {{ code: string, message: string } | null}
   */
  verifySatellite(name, commit, outcome) {
    if (outcome?.aborted === true) return { code: 'cancelled', message: 'the switch was cancelled' };
    if (outcome?.timedOut === true) return { code: 'satellite-timeout', message: 'pnpm did not finish in time' };
    const version = this.profileDir === undefined ? null : installedVersion(this.profileDir, name);
    if (version === null) {
      const detail = tailOf(outcome?.output) || messageOf(outcome?.error ?? 'pnpm add failed');
      return { code: 'satellite-missing', message: 'the package is not installed: ' + detail };
    }
    if (commit === null) return null;
    const declared = this.profileDir === undefined ? undefined : installedCommits(this.profileDir).get(name);
    const saved = this.savedSpecOf(name);
    const actual = declared ?? saved?.pinned ?? null;
    if (actual !== null && actual !== commit) {
      return {
        code: 'satellite-commit-mismatch',
        message: 'the profile holds ' + shortSha(actual) + ' instead of ' + shortSha(commit),
      };
    }
    return null;
  }

  /**
   * The dependency spec the profile currently saves for one package, parsed.
   * @param {string} name
   */
  savedSpecOf(name) {
    if (this.profileDir === undefined) return undefined;
    const spec = declaredDependencies(this.profileDir)?.[name];
    return typeof spec === 'string' ? parseGitSource(spec) : undefined;
  }

  /**
   * Put every touched satellite back to the commit it was installed at before the switch. Each
   * entry records its own outcome so the page can show one line per package.
   * @param {any[]} planned
   * @param {SatelliteResult[]} entries
   * @param {number[]} touched
   * @param {string | null} requestId
   * @returns {Promise<{ ok: boolean, error: { code: string, message: string } | null }>}
   */
  async rollbackSatellites(planned, entries, touched, requestId) {
    let ok = true;
    let firstError = null;
    for (const index of [...touched].reverse()) {
      const satellite = planned[index];
      const entry = entries[index];
      const spec = satellite.installedCommit === null || satellite.installedCommit === undefined
        ? satellite.spec
        : pinnedSpec(satellite.__source, satellite.installedCommit);
      this.emit('install-state', { requestId, phase: 'installing' });
      this.emit('install-log', {
        requestId, stream: 'stdout',
        text: 'git-versions: rollback ' + satellite.name + '@' + spec + '\n',
      });
      let outcome;
      try {
        // The restore is deliberately not cancellable: a half-restored profile is worse than a
        // rollback that takes a few seconds longer than the person expects.
        outcome = await this.add({
          name: satellite.name,
          spec,
          onLog: text => this.emit('install-log', { requestId, stream: 'stdout', text }),
        });
      } catch (error) {
        outcome = { output: '', error: messageOf(error) };
      }
      const failure = this.verifySatellite(satellite.name, satellite.installedCommit ?? null, outcome);
      entry.rollback = { ok: failure === null, error: failure };
      if (failure !== null) {
        ok = false;
        firstError ??= failure;
        this.logger?.warn?.('git-versions: rollback of satellite ' + satellite.name + ' failed: ' + failure.message);
      }
    }
    return { ok, error: firstError };
  }

  /**
   * Switch one bundle to one commit, together with the same-repository packages it shares a
   * repository with.
   * @param {any} row overview row: { name, git (parsed source), spec, version, installedCommit, enabled, removable, satellites? }
   * @param {{ version: string, commit?: string, branch?: string, acceptRisk?: boolean, approvedBuilds?: string[], skipSatellites?: string[], requestId?: string, signal?: AbortSignal }} request
   * @returns {Promise<SwitchResult>}
   */
  async switchBundle(row, request) {
    const requestId = request.requestId ?? null;
    /** @type {SwitchResult} */
    const result = {
      name: row.name, requestId,
      from: { version: row.version ?? null, commit: row.installedCommit ?? null },
      to: { version: request.version, commit: request.commit ?? '' },
      ok: false, application: 'failed', removed: false, installed: false, rollback: null,
      satellites: [], warnings: [],
      pendingBuilds: [], requiresRisk: false, error: null, nextStep: null,
    };
    if (row.error !== null && row.error !== undefined) {
      result.error = { code: 'unavailable', message: row.error.message ?? String(row.error) };
      return result;
    }
    if (row.removable !== true) {
      result.error = { code: 'not-removable', message: row.name + ' carries plugin management and cannot be replaced' };
      return result;
    }

    // 1. Resolve and read the target before anything is touched. The branch the page had selected
    // is passed through: the automatic plan may no longer include it, and matching a commit against
    // a list that never read that branch fails for a version the page clearly showed.
    const source = row.git;
    let commit = request.commit;
    const listOptions = {
      signal: request.signal, installedVersion: row.version, installedCommit: row.installedCommit,
      ...typeof request.branch === 'string' && request.branch !== '' ? { branch: request.branch } : {},
    };
    /** @type {any} */
    let list;
    try {
      list = await this.versions.list(source, listOptions);
    } catch (error) {
      result.error = { code: 'version-list-failed', message: messageOf(error) };
      return result;
    }
    const matches = candidate => commit !== undefined ? candidate.commit === commit : candidate.version === request.version;
    let target = list.versions.find(matches);
    if (target === undefined) {
      try {
        list = await this.versions.list(source, { ...listOptions, refresh: true });
      } catch (error) {
        result.error = { code: 'version-list-failed', message: messageOf(error) };
        return result;
      }
      target = list.versions.find(matches);
    }
    // A commit the page showed may sit outside the fresh list (another branch was read, or it left
    // the shallow window): fetch the commit by id and read its manifest instead of refusing it.
    if (target === undefined && commit !== undefined) {
      try {
        target = await this.versions.rowForCommit(source, commit, { signal: request.signal });
      } catch { target = undefined; }
    }
    if (target === undefined) {
      result.error = { code: 'unknown-version', message: 'no version ' + request.version + ' is offered by ' + source.origin };
      return result;
    }
    commit = target.commit;
    result.to = { version: target.version, commit };
    if (target.compatibility.compatible === false && request.acceptRisk !== true) {
      result.requiresRisk = true;
      result.error = {
        code: 'incompatible-version',
        message: target.version + ' requires '
          + Object.entries(target.compatibility.requirements).map(entry => entry[0] + ' ' + entry[1]).join(', '),
      };
      return result;
    }

    // 2. Plan the same-repository packages against the target, not against the page's snapshot:
    // the profile may have changed since the overview was read, and the switch must not rely on a
    // plan the page sends.
    const plan = this.plan(row);
    if (plan.warning !== null && plan.warning !== undefined) result.warnings.push(plan.warning);
    const skip = new Set([
      ...Array.isArray(request.skipSatellites) ? request.skipSatellites.filter(item => typeof item === 'string') : [],
      ...Array.isArray(row.skipSatellites) ? row.skipSatellites.filter(item => typeof item === 'string') : [],
    ]);
    for (const name of skip) {
      if (!plan.satellites.some(satellite => satellite.name === name)) {
        result.warnings.push(name + ' is not a same-repository package of ' + row.name + '; nothing was skipped for it');
      }
    }
    result.satellites = plan.satellites.map(satellite => ({
      name: satellite.name,
      subdir: satellite.subdir,
      from: { version: satellite.version ?? null, commit: satellite.installedCommit ?? null },
      to: { version: null, commit },
      ok: false,
      skipped: skip.has(satellite.name),
      unchanged: false,
      error: null,
      rollback: null,
    }));

    const mainAtTarget = row.installedCommit !== null && row.installedCommit !== undefined && row.installedCommit === commit;
    const satellitesReady = plan.satellites.every((satellite, index) => result.satellites[index].skipped
      || (satellite.installedCommit === commit && satellite.version !== null));
    if (mainAtTarget && satellitesReady) {
      result.ok = true;
      result.application = 'applied';
      return result;
    }

    // 3. An incompatible target needs a saved exemption before the manager will load it; the risk
    // was accepted in the page, and the grant is revoked again if the switch does not take.
    let grantedExemption = false;
    if (target.compatibility.compatible === false && this.runtimeVersion !== undefined) {
      try {
        const existing = await this.pluginManager.listVersionExemptions();
        const key = row.name + '@' + target.version;
        const already = Array.isArray(existing?.exemptions?.[key]) && existing.exemptions[key].includes(this.runtimeVersion);
        if (!already) {
          const granted = await this.pluginManager.setVersionExemption(key, this.runtimeVersion, true, true);
          if (granted?.application === 'failed' || granted?.application === 'cancelled') {
            result.error = errorOf(granted) ?? { code: 'exemption-failed', message: 'the version exemption could not be saved' };
            return result;
          }
          grantedExemption = true;
        }
        result.exemption = { granted: grantedExemption, packageVersion: key, runtimeVersion: this.runtimeVersion };
      } catch (error) {
        result.error = { code: 'exemption-failed', message: messageOf(error) };
        return result;
      }
    }

    // 4. Same-repository packages first. A failure here leaves the main bundle exactly as it was.
    const controller = new AbortController();
    if (requestId !== null) this.requests.set(requestId, { abort: controller, phase: 'satellites' });
    const forwardAbort = () => controller.abort();
    if (request.signal?.aborted === true) controller.abort();
    else request.signal?.addEventListener('abort', forwardAbort, { once: true });
    const signal = controller.signal;
    const touched = [];
    try {
      for (const [index, satellite] of plan.satellites.entries()) {
        const entry = result.satellites[index];
        if (entry.skipped) {
          entry.ok = true;
          result.warnings.push('kept ' + satellite.name + ' at ' + (satellite.installedCommit === null ? 'its current commit' : shortSha(satellite.installedCommit)));
          continue;
        }
        if (satellite.installedCommit === commit && satellite.version !== null) {
          entry.ok = true;
          entry.unchanged = true;
          entry.to.version = satellite.version;
          continue;
        }
        touched.push(index);
        /** @type {{ error: { code: string, message: string } | null }} */
        let outcome;
        try {
          outcome = await this.installSatellite(satellite, commit, requestId, signal);
        } catch (error) {
          // A broken package runner must fail this switch, not the request behind it.
          outcome = { error: { code: 'satellite-failed', message: messageOf(error) } };
        }
        entry.to.version = this.profileDir === undefined ? null : installedVersion(this.profileDir, satellite.name);
        if (outcome.error !== null) {
          entry.error = outcome.error;
          const restored = await this.rollbackSatellites(plan.satellites, result.satellites, touched, requestId);
          result.error = {
            code: outcome.error.code === 'cancelled' ? 'cancelled' : 'satellite-failed',
            message: satellite.name + ': ' + outcome.error.message,
          };
          if (outcome.error.code === 'cancelled') result.application = 'cancelled';
          if (restored.ok !== true) result.warnings.push('not every same-repository package could be put back');
          return result;
        }
        entry.ok = true;
      }
    } finally {
      if (requestId !== null) this.requests.delete(requestId);
      request.signal?.removeEventListener('abort', forwardAbort);
    }

    // The main bundle already sits at the target: the satellites were the drift, and they are now
    // fixed. Nothing is removed, so nothing has to be put back.
    if (mainAtTarget) {
      result.ok = true;
      result.application = 'applied';
      result.installed = false;
      return result;
    }

    // 5. Record the rollback point from what is installed now.
    const rollback = {
      enabled: row.enabled === true,
      version: row.version ?? null,
      commit: row.installedCommit ?? null,
      spec: row.installedCommit === null || row.installedCommit === undefined
        ? row.spec
        : pinnedSpec(source, row.installedCommit),
    };

    // 6. Remove, then install the pinned target. From here the plugin manager owns the pnpm run,
    // so a cancellation is forwarded to it rather than to the satellite controller.
    try {
      const removal = await this.pluginManager.removeBundle(row.name);
      if (removal?.application === 'failed' || removal?.application === 'cancelled') {
        result.error = errorOf(removal) ?? { code: 'remove-failed', message: 'the installed version could not be removed' };
        return result;
      }
      result.removed = true;
    } catch (error) {
      result.error = { code: 'remove-failed', message: messageOf(error) };
      return result;
    }

    /** @type {any} */
    let installed;
    try {
      installed = await this.pluginManager.installBundle(pinnedSpec(source, commit), {
        enabled: rollback.enabled,
        expected: { name: row.name, version: target.version },
        ...requestId === null ? {} : { requestId },
        ...(request.approvedBuilds ?? []).length === 0 ? {} : { approvedBuilds: request.approvedBuilds },
      });
    } catch (error) {
      // A thrown installation is reported like a failed one; both were undone by the manager.
      installed = {
        changed: false, application: 'failed', stage: 'install', target: row.name,
        error: { code: 'operation-error', diagnostic: messageOf(error) },
      };
    }

    result.application = typeof installed?.application === 'string' ? installed.application : 'failed';
    result.pendingBuilds = Array.isArray(installed?.pendingBuilds) ? installed.pendingBuilds : [];
    if (installed?.application === 'applied' || installed?.application === 'restart-required') {
      result.installed = true;
      result.ok = true;
      result.nextStep = installed.application === 'restart-required' ? 'restart-required' : null;
      // The install pins a commit, which drops the ref from the spec; remember the branch so the
      // next listing still offers it instead of falling back to the default branch alone.
      const branch = typeof target.branch === 'string' && target.branch !== '' ? target.branch : request.branch;
      if (typeof branch === 'string' && branch !== '') await this.versions.rememberBranch(source, branch);
      return result;
    }

    // 7. A pending build script is not a failure: the person approves it and the call retries. The
    // manager rolled the main install back, so the satellites go back too: the group never stays
    // split across two commits while it waits for an approval.
    if (result.pendingBuilds.length > 0) {
      result.error = errorOf(installed);
      const satelliteRestore = await this.rollbackSatellites(plan.satellites, result.satellites, touched, requestId);
      if (satelliteRestore.ok !== true) result.warnings.push('not every same-repository package could be put back');
      return result;
    }
    result.error = errorOf(installed) ?? { code: 'unknown', message: 'the installation failed without a diagnostic' };

    // 8. Roll back to the recorded commit, and report both outcomes honestly. The main bundle goes
    // back first: the satellites are useless without the bundle that expects them at that commit.
    /** @type {{ application: string, ok: boolean, error: { code: string, message: string } | null }} */
    let restored = { application: 'failed', ok: false, error: null };
    try {
      const rollbackResult = await this.pluginManager.installBundle(rollback.spec, {
        enabled: rollback.enabled,
        ...rollback.version === null ? {} : { expected: { name: row.name, version: rollback.version } },
      });
      restored = {
        application: typeof rollbackResult?.application === 'string' ? rollbackResult.application : 'failed',
        ok: rollbackResult?.application === 'applied' || rollbackResult?.application === 'restart-required',
        error: errorOf(rollbackResult),
      };
    } catch (error) {
      restored = { application: 'failed', ok: false, error: { code: 'rollback-failed', message: messageOf(error) } };
      this.logger?.warn?.('git-versions: rollback of ' + row.name + ' failed: ' + messageOf(error));
    }
    result.rollback = restored;
    const satelliteRestore = await this.rollbackSatellites(plan.satellites, result.satellites, touched, requestId);
    if (satelliteRestore.ok !== true) result.warnings.push('not every same-repository package could be put back');
    if (grantedExemption && this.runtimeVersion !== undefined) {
      try {
        await this.pluginManager.setVersionExemption(row.name + '@' + target.version, this.runtimeVersion, false);
        result.exemption = { granted: false, packageVersion: row.name + '@' + target.version, runtimeVersion: this.runtimeVersion };
      } catch (error) {
        this.logger?.warn?.('git-versions: could not revoke the exemption: ' + messageOf(error));
      }
    }
    return result;
  }

  /**
   * Stop one running switch. A switch still installing satellites is owned here; once the main
   * bundle is being changed the plugin manager owns the pnpm run and restores the profile files.
   * @param {string} requestId
   */
  async cancel(requestId) {
    const control = this.requests.get(requestId);
    if (control !== undefined && control.phase === 'satellites') {
      control.abort.abort();
      return { status: 'cancelled' };
    }
    const result = this.pluginManager === undefined
      ? { status: 'not-running' }
      : await this.pluginManager.cancelInstall(requestId);
    if (control !== undefined) control.abort.abort();
    if (control !== undefined && result?.status === 'not-running') return { status: 'cancelled' };
    return result;
  }
}
