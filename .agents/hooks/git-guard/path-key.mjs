// The key two spellings of one checkout share. The real path comes from the filesystem, which on macOS
// (case-insensitive APFS) returns the on-disk spelling for a path written in the wrong case, so only
// Windows, where realpath leaves the case as written, needs lowercasing. Elsewhere `App` and `app` are
// two directories and keep two keys.
import { realpathSync } from "node:fs";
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

// Real path, so a checkout listed through a symlink (macOS's /var is /private/var) matches git's toplevel.
// `platform` is a seam for the tests.
export function pathKey(p, platform = process.platform) {
  const key = realOrResolved(path.resolve(toNativePath(p))).replace(/\\/g, "/").replace(/\/$/, "");
  return platform === "win32" ? key.toLowerCase() : key;
}
