import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export function toPosix(path) {
  return path.split(sep).join("/");
}

// A shell expands a leading ~ before we see it; an answer typed at a prompt is not.
export function expandHome(path, home = homedir()) {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
  return path;
}

// One directory under different spellings: a trailing slash, a `\\?\` prefix, or a case
// difference on Windows. Right for paths that may be links themselves, which realpath would follow.
export function sameSpelling(a, b) {
  const [x, y] = [a, b].map(spelling);
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

const spelling = (path) => resolve(path.replace(/^\\\\\?\\/, "")).replace(/[\\/]+$/, "");

// The same directory through a symlink too. A path realpath cannot resolve (missing, or a loop)
// is compared by its spelling.
export function samePath(a, b) {
  return sameSpelling(realOrSpelling(a), realOrSpelling(b));
}

function realOrSpelling(path) {
  try {
    return realpathSync(spelling(path));
  } catch {
    return path;
  }
}

// Tools that ignore --home (npx skills, claude mcp add) may run only when it names the real home.
export function isRealHome(home) {
  return samePath(home, homedir());
}
