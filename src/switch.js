/**
 * Switching one bundle to one commit of its own repository, with the rollback point recorded before
 * anything is removed.
 *
 * The Host's updateBundle deliberately refuses a downgrade and a re-install of an unpinned Git spec,
 * because it cannot guarantee a rollback. This executor owns that guarantee instead: it removes the
 * bundle through the same pnpm path the Plugins page uses, installs the pinned commit, verifies the
 * dependency, and reinstalls the recorded commit when the target fails.
 */
import { pinnedSpec } from './spec.js';

/** @param {unknown} error */
function messageOf(error) {
  if (error instanceof Error && error.message !== '') return error.message;
  return String(error);
}

/**
 * One switch's outcome, in the shape the route returns.
 * @typedef {{ name: string, requestId: string | null, from: { version: string | null, commit: string | null },
 *   to: { version: string, commit: string }, ok: boolean, application: string, removed: boolean, installed: boolean,
 *   rollback: { application: string, ok: boolean, error: { code: string, message: string } | null } | null,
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
   * @param {{ pluginManager: any, versions: import('./versions.js').VersionResolver, runtimeVersion: string, logger?: { warn: Function } }} options
   */
  constructor(options) {
    this.pluginManager = options.pluginManager;
    this.versions = options.versions;
    this.runtimeVersion = options.runtimeVersion;
    this.logger = options.logger;
  }

  /**
   * Switch one bundle to one commit.
   * @param {any} row overview row: { name, git (parsed source), spec, version, installedCommit, enabled, removable }
   * @param {{ version: string, commit?: string, branch?: string, acceptRisk?: boolean, approvedBuilds?: string[], requestId?: string, signal?: AbortSignal }} request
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
    if (row.installedCommit !== null && row.installedCommit !== undefined && row.installedCommit === commit) {
      result.ok = true;
      result.application = 'applied';
      return result;
    }
    if (target.compatibility.compatible === false && request.acceptRisk !== true) {
      result.requiresRisk = true;
      result.error = {
        code: 'incompatible-version',
        message: target.version + ' requires '
          + Object.entries(target.compatibility.requirements).map(entry => entry[0] + ' ' + entry[1]).join(', '),
      };
      return result;
    }

    // 2. An incompatible target needs a saved exemption before the manager will load it; the risk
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

    // 3. Record the rollback point from what is installed now.
    const rollback = {
      enabled: row.enabled === true,
      version: row.version ?? null,
      commit: row.installedCommit ?? null,
      spec: row.installedCommit === null || row.installedCommit === undefined
        ? row.spec
        : pinnedSpec(source, row.installedCommit),
    };

    // 4. Remove, then install the pinned target.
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

    // 5. A pending build script is not a failure: the person approves it and the call retries.
    if (result.pendingBuilds.length > 0) {
      result.error = errorOf(installed);
      return result;
    }
    result.error = errorOf(installed) ?? { code: 'unknown', message: 'the installation failed without a diagnostic' };

    // 6. Roll back to the recorded commit, and report both outcomes honestly.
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
   * Stop one running installation; the manager restores the profile files itself.
   * @param {string} requestId
   */
  async cancel(requestId) {
    return this.pluginManager.cancelInstall(requestId);
  }
}
