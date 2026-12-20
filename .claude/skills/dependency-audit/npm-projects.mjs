// Every npm project in a repo: the directories holding a package-lock.json, however deep, so a
// monorepo's nested packages are audited and not only a root package.json. A package.json that
// declares dependencies and that nothing above it covers is listed too, as skipped. A workspace
// member belongs to its root (a locked root's lock lists it; an unlocked root's `workspaces` globs match
// it), so a yarn, pnpm or bun monorepo, or an npm one with no lock, is one skipped entry, not one per package.
// A member the lock doesn't list is its own skipped entry.
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { auditNpm } from "./npm-audit.mjs";
import { isWalkable, readEntries } from "./skip-dirs.mjs";

const toPosix = (path) => path.replace(/\\/g, "/");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

// A workspaces glob as a regex over the posix path from the locked folder: `*` is one segment,
// `**` any depth.
function globMatches(glob, relPath) {
  const pattern = glob.replace(/^\.\//, "").replace(/\/$/, "").split("/").map((part) => (part === "**" ? ".*" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"))).join("/");
  return new RegExp(`^${pattern}$`).test(relPath);
}

// yarn, pnpm and bun keep their own lock and workspace files: such a root is one entry for its whole tree,
// which npm audit can't check and reports as skipped. So is a workspace root with no lock at all.
const OTHER_MANAGERS = ["pnpm-workspace.yaml", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const otherManager = (dir) => OTHER_MANAGERS.some((name) => existsSync(join(dir, name)));

// A package.json with nothing to install (an ESM `{"type":"module"}` marker, a fixture) has nothing to
// audit. One that doesn't parse is listed, so it shows up as unchecked rather than vanishing.
const DEPENDENCY_KEYS = ["dependencies", "devDependencies", "optionalDependencies"];
function declaresDependencies(dir) {
  const path = join(dir, "package.json");
  if (!existsSync(path)) return false;
  try {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    return DEPENDENCY_KEYS.some((key) => Object.keys(manifest?.[key] ?? {}).length > 0);
  } catch {
    return true;
  }
}

function workspaceGlobs(dir) {
  const { workspaces } = readJson(join(dir, "package.json"));
  return Array.isArray(workspaces) ? workspaces : (workspaces?.packages ?? []);
}

function matchesGlobs(ancestor, relPath) {
  const globs = workspaceGlobs(ancestor.dir);
  const excluded = globs.some((glob) => glob.startsWith("!") && globMatches(glob.slice(1), relPath));
  return !excluded && globs.some((glob) => !glob.startsWith("!") && globMatches(glob, relPath));
}

// A locked ancestor covers a nested package.json only when its lock lists it (`packages["<relpath>"]`),
// because npm audit reads the lock and nothing else. An unlocked workspace root covers what its globs match.
function covers(ancestor, dir) {
  if (ancestor.wholeTree) return true;
  const relPath = toPosix(relative(ancestor.dir, dir));
  return ancestor.packages ? relPath in ancestor.packages : matchesGlobs(ancestor, relPath);
}

const NOT_IN_LOCK = "not in the root's package-lock.json; run npm install";

// Each npm project as `{ dir, skipped? }`; `skipped` is set when the folder is known to be unaudited.
export function findNpmProjects(root) {
  const found = [];
  const visit = (dir, ancestors) => {
    const lockPath = join(dir, "package-lock.json");
    const locked = existsSync(lockPath);
    const covered = ancestors.some((ancestor) => covers(ancestor, dir));
    const hasManifest = existsSync(join(dir, "package.json"));
    const managed = !locked && !covered && hasManifest && otherManager(dir);
    const unlockedWorkspace = !locked && !covered && hasManifest && workspaceGlobs(dir).length > 0;
    if (locked || managed || unlockedWorkspace || (!covered && declaresDependencies(dir))) {
      const unlisted = !locked && !managed && ancestors.some((ancestor) => ancestor.packages && matchesGlobs(ancestor, toPosix(relative(ancestor.dir, dir))));
      found.push(unlisted ? { dir, skipped: NOT_IN_LOCK } : { dir });
    }
    // npm ignores `workspaces` in a folder a root already covers, so only a real root's globs cover descendants.
    // Only another manager's root claims its whole tree; an npm root covers what its lock or globs name.
    const root = locked || managed || unlockedWorkspace;
    const next = root ? [...ancestors, { dir, wholeTree: managed, packages: locked ? (readJson(lockPath).packages ?? {}) : null }] : ancestors;
    for (const entry of readEntries(dir)) {
      if (isWalkable(dir, entry)) visit(join(dir, entry.name), next);
    }
  };
  visit(root, []);
  return found;
}

export const findNpmDirs = (root) => findNpmProjects(root).map((project) => project.dir);

export const findLockfileDirs = (root) => findNpmDirs(root).filter((dir) => existsSync(join(dir, "package-lock.json")));

// One result per npm project, keyed by its path relative to the repo ("." for the root). `[]` means
// the repo has no package.json anywhere; a project without a lockfile is reported as skipped.
// While the endpoint is down, each project tries once instead of repeating the retries; the next success
// gives the rest their retries back.
export async function auditNpmProjects(root, options = {}) {
  const results = [];
  let current = options;
  for (const { dir, skipped } of findNpmProjects(root)) {
    const path = relative(root, dir).replace(/\\/g, "/") || ".";
    if (skipped) {
      results.push({ path, skipped });
      continue;
    }
    try {
      const result = await auditNpm(dir, current);
      if (result.endpointDown) current = { ...options, attempts: 1 };
      else if (result.source === "npm audit") current = options;
      results.push({ path, ...result });
    } catch (error) {
      results.push({ path, error: `npm audit failed: ${error.message}` });
    }
  }
  return results;
}
