// The key two spellings of one checkout share. The real path comes from the filesystem, which on macOS
// (case-insensitive APFS) returns the on-disk spelling for a path written in the wrong case, but not on a
// case-insensitive mount under Linux (WSL's /mnt/c, an ext4 casefold folder), nor on Windows. So Windows
// always lowercases and elsewhere the filesystem holding the path is probed; on a case-sensitive one `App`
// and `app` are two directories and keep two keys.
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { toNativePath } from "./shell-parse.mjs";

// Never throws: a path realpath can't resolve (missing, or a drive it refuses) keeps its resolved spelling,
// because a throw here would fail the whole hook open.
function realOrResolved(resolved) {
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

const probed = new Map();

function sameFile(a, b) {
  try {
    const [x, y] = [statSync(a), statSync(b)];
    return x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

function existingAncestor(p) {
  let dir = p;
  while (!statSafe(dir)) {
    const parent = path.dirname(dir);
    if (parent === dir) return dir;
    dir = parent;
  }
  return dir;
}

function statSafe(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

const flipCase = (text) => text.replace(/[a-zA-Z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));

// Whether the filesystem holding `p` ignores case: the deepest existing ancestor with a letter in its name
// (an entry of that filesystem, not a mount point) answers to that name in flipped case as the same file. Cached per directory for the process.
export function isCaseInsensitive(p) {
  let dir = existingAncestor(p);
  while (!/[a-zA-Z]/.test(path.basename(dir)) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const name = path.basename(dir);
  if (!/[a-zA-Z]/.test(name)) return false;
  if (!probed.has(dir)) probed.set(dir, sameFile(dir, path.join(path.dirname(dir), flipCase(name))));
  return probed.get(dir);
}

// Real path, so a checkout listed through a symlink (macOS's /var is /private/var) matches git's toplevel.
// `platform` and `caseInsensitive` are seams for the tests.
export function pathKey(p, platform = process.platform, caseInsensitive = isCaseInsensitive) {
  const key = realOrResolved(path.resolve(toNativePath(p))).replace(/\\/g, "/").replace(/\/$/, "");
  return platform === "win32" || caseInsensitive(key) ? key.toLowerCase() : key;
}
