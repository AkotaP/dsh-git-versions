/**
 * Host half: read the profile's Git-installed bundles, discover the versions their repositories
 * offer, and switch one bundle to another commit with a rollback point.
 *
 * Nothing here imports another DSH package: the plugin manager arrives as the pluginManager
 * service and the HTTP listener as webServer, so the plugin keeps working across DSH upgrades
 * that move internal packages around.
 */
import z from '@deepseek-ai/schemastery';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RepositoryCache } from './src/repository.js';
import { parseGitSource } from './src/spec.js';
import { SwitchExecutor } from './src/switch.js';
import { VersionResolver } from './src/versions.js';
import { installWebControl } from './src/web.js';

export const name = 'git-versions';

/**
 * Options the Plugins page edits. Every field is volatile, so the settings service projects it
 * into this bundle's own configuration form and a save reaches the running plugin in place,
 * without remounting it.
 */
export const Config = z.object({
  includePrerelease: z.boolean().default(false).volatile()
    .description('默认列出预发布版本'),
  verifyManifests: z.boolean().default(true).volatile()
    .description('逐版本读取 package.json 校正版本号（关闭后只按标签名判断，更快但可能不准）'),
  maxVersions: z.number().step(1).min(1).max(500).default(50).volatile()
    .description('单仓库最多列出的版本数'),
  concurrency: z.number().step(1).min(1).max(8).default(2).volatile()
    .description('并发浅取数'),
  timeoutMs: z.number().step(1).min(1000).max(120000).default(8000).volatile()
    .description('单条 git 命令超时（毫秒）'),
  indexTtlMs: z.number().step(1).min(0).max(86400000).default(300000).volatile()
    .description('远程标签列表缓存时长（毫秒，0 表示每次都重新读取）'),
  cacheBytes: z.number().step(1).min(1048576).default(536870912).volatile()
    .description('裸仓库缓存上限（字节），超出后按最近最少使用淘汰'),
  cacheDir: z.string()
    .description('缓存目录；只在此处配置，不进入设置页（修改后需重载插件）'),
});

/** The value each field falls back to when a profile patch holds nothing usable. */
const FIELD_DEFAULTS = {
  indexTtlMs: 300000,
  verifyManifests: true,
  maxVersions: 50,
  concurrency: 2,
  timeoutMs: 8000,
  cacheBytes: 536870912,
  includePrerelease: false,
};

/**
 * Validate one field, falling back to its default rather than failing activation: a profile
 * hand-edited before this schema existed must still boot.
 * @param {string} field
 * @param {unknown} value
 */
function normalizeField(field, value) {
  const fallback = FIELD_DEFAULTS[field];
  switch (field) {
    case 'verifyManifests':
    case 'includePrerelease':
      return typeof value === 'boolean' ? value : fallback;
    case 'maxVersions':
      return Number.isInteger(value) && value > 0 && value <= 500 ? value : fallback;
    case 'concurrency':
      return Number.isInteger(value) && value > 0 && value <= 8 ? value : fallback;
    case 'timeoutMs':
      return Number.isInteger(value) && value >= 1000 && value <= 120000 ? value : fallback;
    case 'indexTtlMs':
      return Number.isInteger(value) && value >= 0 && value <= 86400000 ? value : fallback;
    case 'cacheBytes':
      return Number.isInteger(value) && value >= 1048576 ? value : fallback;
    default:
      return fallback;
  }
}

/**
 * A live view of the activation config.
 *
 * Cordis resolves a volatile field into an immutable reference updated in place when the
 * settings service saves the form, so its value is only reachable through get(). Reading
 * through this view means a saved field applies to the next request instead of the next mount.
 * @param {Record<string, unknown>} config
 */
function liveConfig(config) {
  const view = {
    cacheDir: typeof config?.cacheDir === 'string' && config.cacheDir !== '' ? config.cacheDir : undefined,
  };
  for (const field of Object.keys(FIELD_DEFAULTS)) {
    const reference = /** @type {{ get?: () => unknown } | undefined} */ (config?.[field]);
    const read = () => typeof reference?.get === 'function' ? reference.get() : config?.[field];
    Object.defineProperty(view, field, { enumerable: true, get: () => normalizeField(field, read()) });
  }
  return view;
}

/**
 * The dependencies the profile manifest declares right now. A bundle the manager still lists is
 * only trusted while its name is here: an uninstall whose manifest write has not landed yet would
 * otherwise leave a switchable row for a package that is gone. `undefined` means the manifest could
 * not be read, in which case the manager's own verdict is used unchanged.
 * @param {string} profileDir
 * @returns {Record<string, unknown> | undefined}
 */
function declaredDependencies(profileDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    const dependencies = manifest?.dependencies;
    return dependencies !== null && typeof dependencies === 'object' ? dependencies : {};
  } catch { return undefined; }
}

/**
 * The exact commit pnpm installed for each dependency, read from pnpm's own module manifest.
 * The value is a best-effort fact used for display and rollback; a profile written by another
 * package manager simply has no map, and the UI then shows the version without a commit.
 * @param {string} profileDir
 * @returns {Map<string, string>}
 */
function installedCommits(profileDir) {
  const commits = new Map();
  let doc;
  try { doc = JSON.parse(readFileSync(join(profileDir, 'node_modules', '.modules.yaml'), 'utf8')); }
  catch { return commits; }
  const hoisted = doc?.hoistedLocations;
  if (hoisted === null || typeof hoisted !== 'object') return commits;
  for (const key of Object.keys(hoisted)) {
    // A scoped name itself contains one @, so the name ends at the @ that precedes the spec.
    const match = /^((?:@[^/]+\/)?[^@]+)@(.+)$/.exec(key);
    if (match === null) continue;
    const [, dependency, spec] = match;
    const sha = /#([0-9a-f]{40})$/i.exec(spec)?.[1]
      ?? /\/(?:tar\.gz|tarball)\/([0-9a-f]{40})/i.exec(spec)?.[1]
      ?? /\/([0-9a-f]{40})(?:$|[/#])/i.exec(spec)?.[1];
    if (sha !== undefined) commits.set(dependency, sha.toLowerCase());
  }
  return commits;
}

/**
 * This bundle's own package name. The page needs it because switching this very plugin unloads
 * the client half mid-request, and the page keeps the progress visible outside React for exactly
 * that one row.
 * @returns {string | null}
 */
function ownPackageName() {
  try {
    const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
    return typeof manifest.name === 'string' && manifest.name !== '' ? manifest.name : null;
  } catch { return null; }
}

/**
 * The DSH version this process runs, read from the installation manifest the profile was launched
 * with. An unreadable manifest makes compatibility unknown rather than wrongly acceptable.
 * @param {any} profileContext
 * @returns {string | undefined}
 */
function runtimeVersionOf(profileContext) {
  try {
    const manifest = JSON.parse(readFileSync(profileContext.installAnchor, 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : undefined;
  } catch { return undefined; }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig
 */
export function apply(ctx, rawConfig) {
  const config = liveConfig(rawConfig);
  const logger = ctx.logger;
  const profileContext = ctx.get('profileContext');
  const home = profileContext?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
  const profileDir = profileContext?.dir;
  const profileName = profileContext?.name ?? null;
  const runtimeVersion = profileContext === undefined ? undefined : runtimeVersionOf(profileContext);
  const cacheDir = config.cacheDir ?? join(home, 'cache', 'git-versions');
  /** The one row that leaves this page behind while it switches itself. */
  const selfName = ownPackageName();

  const repository = new RepositoryCache({ dir: cacheDir, config, logger });
  const versions = new VersionResolver({
    repository, runtimeVersion: runtimeVersion ?? '0.0.0', config, logger,
  });

  /**
   * Every installed profile dependency that came from Git, as the tabs and the routes see it.
   * @param {{ refresh?: boolean }} [options]
   */
  async function overview(options = {}) {
    const pluginManager = ctx.get('pluginManager');
    if (pluginManager === undefined) {
      return { dshVersion: runtimeVersion ?? null, profile: profileName, fetchedAt: Date.now(), rows: [], notes: ['plugin-manager is not mounted'], self: selfName };
    }
    if (profileDir === undefined) {
      return { dshVersion: runtimeVersion ?? null, profile: profileName, fetchedAt: Date.now(), rows: [], notes: ['no profile is launching this session'], self: selfName };
    }
    let bundles;
    try { bundles = await pluginManager.listBundles(); }
    catch (error) {
      logger?.warn?.('git-versions: could not list bundles: ' + (error instanceof Error ? error.message : String(error)));
      return { dshVersion: runtimeVersion ?? null, profile: profileName, fetchedAt: Date.now(), rows: [], notes: ['the profile could not be read'], self: selfName };
    }
    const commits = installedCommits(profileDir);
    const declared = declaredDependencies(profileDir);
    const rows = [];
    for (const bundle of bundles) {
      if (bundle?.installed !== true || bundle.availability !== 'profile') continue;
      // Verify the install against the profile before listing it: a name the manifest no longer
      // declares is an uninstall the manager has not dropped yet.
      if (declared !== undefined && !Object.hasOwn(declared, bundle.name)) continue;
      const source = parseGitSource(bundle.source ?? '');
      if (source === undefined) continue;
      rows.push({
        name: bundle.name,
        version: bundle.version ?? null,
        spec: bundle.source,
        enabled: bundle.enabled === true,
        installed: true,
        removable: bundle.removable === true,
        title: bundle.meta?.title ?? null,
        description: bundle.description ?? null,
        git: {
          origin: source.origin,
          url: source.url,
          subdir: source.subdir ?? null,
          pinned: source.pinned ?? null,
          transport: source.transport,
        },
        installedCommit: commits.get(bundle.name) ?? null,
        error: bundle.error === undefined ? null : { code: bundle.error.code ?? 'unknown', message: bundle.error.diagnostic ?? '' },
        __source: source,
      });
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { dshVersion: runtimeVersion ?? null, profile: profileName, fetchedAt: Date.now(), rows, notes: [], self: selfName };
  }

  /** Strip the Host-only fields before anything leaves the process. */
  function publicOverview(view) {
    return {
      ...view,
      rows: view.rows.map(row => {
        const { __source, ...rest } = row;
        return rest;
      }),
    };
  }

  async function findRow(name) {
    const view = await overview();
    const row = view.rows.find(candidate => candidate.name === name);
    // Hand the switch the parsed source, not the route-shaped copy of it: pinning needs the subdir
    // as the resolver read it, where an absent directory is undefined rather than null.
    return row === undefined ? undefined : { ...row, git: row.__source };
  }

  const switcher = new SwitchExecutor({ pluginManager: undefined, versions, runtimeVersion: runtimeVersion ?? '0.0.0', logger });
  const switchBundle = switcher.switchBundle.bind(switcher);
  switcher.switchBundle = async (row, request) => {
    const pluginManager = ctx.get('pluginManager');
    if (pluginManager === undefined) {
      return {
        name: row.name, requestId: request.requestId ?? null,
        from: { version: row.version ?? null, commit: row.installedCommit ?? null },
        to: { version: request.version, commit: request.commit ?? '' },
        ok: false, application: 'failed', removed: false, installed: false, rollback: null,
        pendingBuilds: [], requiresRisk: false,
        error: { code: 'plugin-manager-missing', message: 'the plugin manager is not mounted in this profile' },
        nextStep: null,
      };
    }
    switcher.pluginManager = pluginManager;
    return switchBundle(row, request);
  };

  /**
   * Whether the settings service projects this bundle's row into an editable form. The probe
   * reads metadata only; the form values are never returned here.
   */
  function configStatus() {
    const settings = ctx.get('settings');
    if (settings === undefined) return { service: false, found: false };
    try {
      const found = settings.describe({ redactSecrets: true }).find(item => String(item.ns) === 'git-versions');
      return { service: true, found: found !== undefined, revision: found?.revision ?? null };
    } catch (error) {
      return { service: true, found: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  ctx.inject(['webServer'], scope => {
    const dispose = installWebControl(scope.webServer, {
      overview: async options => publicOverview(await overview(options)),
      configStatus,
      findRow,
      versions,
      switcher,
      cache: {
        stats: () => repository.stats(),
        clear: async () => {
          // The tag cache and the persisted lists would otherwise keep serving answers for a
          // directory that is gone.
          await versions.clear();
          await repository.clear();
          return repository.stats();
        },
        open: () => repository.openDirectory(),
      },
      bus: ctx,
      logger,
    });
    scope.effect(() => dispose, 'git-versions: routes');
  });

  // A read-only summary for agents; the write path stays behind the page's confirmation dialog.
  ctx.inject(['tools'], scope => {
    scope.effect(() => {
      try {
        return scope.tools.register({
      name: 'git_plugin_versions',
      description: 'List the DSH profile bundles installed from Git with the versions their repositories offer. Read-only: it never changes the profile.',
      parameters: {
        name: { type: 'string', description: 'Only this bundle name, as the Plugins page lists it' },
        refresh: { type: 'boolean', description: 'Ignore the short-lived remote cache and read the repository again' },
        includePrerelease: { type: 'boolean', description: 'Also list pre-release tags' },
        branch: { type: 'string', description: 'Read this branch instead of the auto-detected ones' },
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, undefined, 2) }],
      },
      async execute(args) {
        const view = await overview({ refresh: args?.refresh === true });
        const rows = args?.name === undefined ? view.rows : view.rows.filter(row => row.name === args.name);
        const described = [];
        for (const row of rows) {
          const list = await versions.list(row.__source, {
            refresh: args?.refresh === true,
            includePrerelease: args?.includePrerelease === true,
            ...typeof args?.branch === 'string' && args.branch !== '' ? { branch: args.branch } : {},
            installedVersion: row.version,
            installedCommit: row.installedCommit,
          });
          described.push({
            name: row.name, version: row.version, commit: row.installedCommit, origin: row.git.origin,
            subdir: row.git.subdir, failure: list.failure,
            versions: list.versions.map(version => ({
              version: version.version, commit: version.commit, channel: version.channel,
              branch: version.branch ?? null, ref: version.ref ?? null,
              publishedAt: version.publishedAt, compatible: version.compatibility.compatible,
              hasBuildScript: version.hasBuildScript, installed: version.installed,
            })),
          });
        }
        return { dshVersion: view.dshVersion, profile: view.profile, bundles: described };
        },
        });
      } catch (error) {
        // A tool surface that changed shape must not take the version manager down with it.
        logger?.warn?.('git-versions: tool registration failed: ' + (error instanceof Error ? error.message : String(error)));
        return () => {};
      }
    }, 'git-versions: tool');
  });
}
