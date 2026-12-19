// Every npm project in a repo: the directories holding a package-lock.json, however deep, so a
// monorepo's nested packages are audited and not only a root package.json. A package.json no
// lockfile above it covers is listed too, as skipped; a workspace member shares its root's lock only
// when that lock lists it or the root's `workspaces` globs match it.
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

function workspaceGlobs(dir) {
  const { workspaces } = readJson(join(dir, "package.json"));
  return Array.isArray(workspaces) ? workspaces : (workspaces?.packages ?? []);
}

// A lockfile covers a nested package.json when it has a `packages["<relpath>"]` entry for it or
// the folder's `workspaces` globs match it; any other nested package.json has no audit of its own.
function lockCovers(lock, dir) {
  const relPath = toPosix(relative(lock.dir, dir));
  if (relPath in lock.packages) return true;
  const globs = workspaceGlobs(lock.dir);
  const excluded = globs.some((glob) => glob.startsWith("!") && globMatches(glob.slice(1), relPath));
  return !excluded && globs.some((glob) => !glob.startsWith("!") && globMatches(glob, relPath));
}

export function findNpmDirs(root) {
  const found = [];
  const visit = (dir, locks) => {
    const lockPath = join(dir, "package-lock.json");
    const locked = existsSync(lockPath);
    const covered = locks.some((lock) => lockCovers(lock, dir));
    if (locked || (!covered && existsSync(join(dir, "package.json")))) found.push(dir);
    const next = locked ? [...locks, { dir, packages: readJson(lockPath).packages ?? {} }] : locks;
    for (const entry of readEntries(dir)) {
      if (isWalkable(dir, entry)) visit(join(dir, entry.name), next);
    }
  };
  visit(root, []);
  return found;
}

export const findLockfileDirs = (root) => findNpmDirs(root).filter((dir) => existsSync(join(dir, "package-lock.json")));

// One result per npm project, keyed by its path relative to the repo ("." for the root). `[]` means
// the repo has no package.json anywhere; a project without a lockfile is reported as skipped.
export async function auditNpmProjects(root, options = {}) {
  const results = [];
  for (const dir of findNpmDirs(root)) {
    const path = relative(root, dir).replace(/\\/g, "/") || ".";
    try {
      results.push({ path, ...(await auditNpm(dir, options)) });
    } catch (error) {
      results.push({ path, error: `npm audit failed: ${error.message}` });
    }
  }
  return results;
}
