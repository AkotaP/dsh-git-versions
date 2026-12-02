/**
 * Same-repository packages (satellites): dependencies of the same Git repository that hold a
 * different package directory, such as `dsh-chime-xp` living in `components/xp` of the
 * `dsh-chime` repository. The bundle list cannot carry them (a package without `dsh.bundle` is
 * not a bundle), so they are found in the profile manifest and switched together with their
 * main package.
 */
import { parseGitSource, sameRepository } from './spec.js';
import { declaredDependencies, installedCommits, installedVersion } from './profile.js';

/**
 * Plan the satellites of one row.
 *
 * Only a dependency that names a `path:` can be a satellite: the main package's own directory
 * (no `path:`) is the same package, and a registry dependency has no Git origin at all. The
 * plan is recomputed on every read; the profile holds 15-40 top-level dependencies, so parsing
 * them costs microseconds and the page never shows a stale plan.
 * @param {string} profileDir
 * @param {string} name the main package name
 * @param {any} rowSource the parsed Git source of the main package
 * @param {Map<string, string>} [knownCommits] commits already read for the profile, to avoid re-reading the module manifest
 * @returns {{ satellites: Array<{ name: string, spec: string, subdir: string, installedCommit: string | null, version: string | null }>, warning: string | null }}
 */
export function planSatellites(profileDir, name, rowSource, knownCommits) {
  if (rowSource === undefined || rowSource === null) return { satellites: [], warning: null };
  const declared = declaredDependencies(profileDir);
  if (declared === undefined) {
    return {
      satellites: [],
      warning: 'the profile manifest could not be read, so same-repository packages were not planned',
    };
  }
  const commits = knownCommits ?? installedCommits(profileDir);
  const satellites = [];
  for (const [dependency, spec] of Object.entries(declared)) {
    // `path:` is the only marker pnpm understands for "the package sits in this subdirectory";
    // everything else is either a registry dependency or the main package itself.
    if (dependency === name || typeof spec !== 'string' || !spec.includes('path:')) continue;
    const source = parseGitSource(spec);
    if (source === undefined || source.subdir === undefined) continue;
    if (!sameRepository(source, rowSource)) continue;
    if (source.subdir === (rowSource.subdir ?? '')) continue;
    satellites.push({
      name: dependency,
      spec,
      subdir: source.subdir,
      installedCommit: commits.get(dependency) ?? source.pinned ?? null,
      version: installedVersion(profileDir, dependency),
      __source: source,
    });
  }
  satellites.sort((left, right) => left.name.localeCompare(right.name));
  return { satellites, warning: null };
}

/**
 * The same plan without the parsed source, for anything that leaves the process.
 * @param {ReturnType<typeof planSatellites>['satellites']} satellites
 */
export function publicSatellites(satellites) {
  return satellites.map(({ __source, ...rest }) => rest);
}
