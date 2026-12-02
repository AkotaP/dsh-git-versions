/**
 * Facts read from a profile directory: the dependencies its manifest declares, the commits pnpm
 * installed for them, and the versions their installed copies carry. Reading them in one place
 * keeps the overview, the satellite plan and the switcher on the same definitions.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The dependencies the profile manifest declares right now. A bundle the manager still lists is
 * only trusted while its name is here: an uninstall whose manifest write has not landed yet would
 * otherwise leave a switchable row for a package that is gone. `undefined` means the manifest could
 * not be read, in which case the manager's own verdict is used unchanged.
 * @param {string} profileDir
 * @returns {Record<string, unknown> | undefined}
 */
export function declaredDependencies(profileDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    const dependencies = manifest?.dependencies;
    return dependencies !== null && typeof dependencies === 'object' ? dependencies : {};
  } catch { return undefined; }
}

/**
 * The exact commit pnpm installed for each dependency, read from pnpm's own module manifest.
 * The value is a best-effort fact used for display and rollback; a profile written by another
 * package manager simply has no map, and the caller then falls back to the commit its spec pins.
 * @param {string} profileDir
 * @returns {Map<string, string>}
 */
export function installedCommits(profileDir) {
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
    // The third shape is a Git spec with a subdirectory: `.../tar.gz/<sha>#path:/components/xp`
    // or `git+file:///repo#<sha>&path:sub`, where the commit is followed by more of the fragment.
    const sha = /#([0-9a-f]{40})(?:$|&)/i.exec(spec)?.[1]
      ?? /\/(?:tar\.gz|tarball)\/([0-9a-f]{40})/i.exec(spec)?.[1]
      ?? /\/([0-9a-f]{40})(?:$|[/#&])/i.exec(spec)?.[1];
    if (sha !== undefined) commits.set(dependency, sha.toLowerCase());
  }
  return commits;
}

/**
 * The version the installed copy carries, or null when the package is not installed (a satellite
 * can be declared and missing at the same time).
 * @param {string} profileDir
 * @param {string} name
 * @returns {string | null}
 */
export function installedVersion(profileDir, name) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'node_modules', ...String(name).split('/'), 'package.json'), 'utf8'));
    return typeof manifest?.version === 'string' && manifest.version !== '' ? manifest.version : null;
  } catch { return null; }
}
