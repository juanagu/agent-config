// The pure parts of bin/bootstrap.mjs, kept apart so they can be tested without git.
import { requireValue } from "./args.mjs";
import { currentBranch } from "./env.mjs";
import { readJson } from "./json.mjs";
import { expandHome } from "./paths.mjs";
import { answersFile, clearSavedPinnedRef, savedPinnedRef } from "./prompts.mjs";

// `--dir` and `--repo` are the bootstrapper's own; everything else goes to scripts/install.mjs.
export function parseBootstrapArgs(argv, env = {}) {
  const args = argv.filter((arg) => arg !== "--");
  const parsed = { dir: env.AGENT_CONFIG_DIR || null, repo: null, passthrough: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dir") parsed.dir = requireValue(args, i++);
    else if (args[i] === "--repo") parsed.repo = requireValue(args, i++);
    else parsed.passthrough.push(args[i]);
  }
  return parsed;
}

// The forms npm accepts for `repository`: `owner/name`, `github:owner/name`, either
// with `#ref`, a clone URL, `git+https://…`, and the object form. Other hosts' shorthands
// are refused rather than handed to git as a path.
export function cloneTargetFromPackage(pkg) {
  const spec = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (!spec) throw new Error("package.json has no `repository` field, so there is nothing to clone.");
  const [base, ref = null] = spec.split("#");
  const github = base.match(/^(?:github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/);
  if (github) return { url: `https://github.com/${github[1]}.git`, ref };
  if (/^[a-z]+:[^/]/i.test(base)) throw new Error(`repository "${spec}" is not supported: use github:owner/name or a clone URL.`);
  return { url: base.replace(/^git\+/, ""), ref };
}

// `user@host:path`, `ssh://user@host/path` and `https://user@host/path` all name the
// same repository as `https://host/path`, on any host.
export function sameRepo(a, b) {
  const normalise = (url) =>
    url
      .trim()
      .toLowerCase()
      .replace(/^git\+/, "")
      .replace(/^[\w.-]+@([^:/]+):/, "https://$1/")
      .replace(/^ssh:\/\/[\w.-]+@([^/]+)\//, "https://$1/")
      .replace(/^(https?:\/\/)[^@/]+@/, "$1")
      .replace(/\.git$/, "")
      .replace(/\/+$/, "");
  return normalise(a) === normalise(b);
}

// `--repo <url>#<ref>` pins like package.json's `repository` does.
export function parseRepoArg(repo) {
  const at = repo.lastIndexOf("#");
  return at < 0 ? { url: repo, ref: null } : { url: repo.slice(0, at), ref: repo.slice(at + 1) || null };
}

// The ref an installed clone's own package.json pins, or null: a clone's installer reads it
// to know which branch to expect and which tag to return to.
export function pinnedRefOf(repoDir) {
  try {
    return cloneTargetFromPackage(readJson(`${repoDir}/package.json`)).ref;
  } catch {
    return null;
  }
}

// The value of `--home <value>`, as the installer reads it: `~` expanded, the last one wins, no
// `--home=` form. Null when absent or valueless, which the installer rejects itself. The
// bootstrapper reads nothing else of the installer's flags.
export function homeFromArgs(args) {
  const rest = args.filter((arg) => arg !== "--");
  let home = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "--home") continue;
    const value = rest[i + 1];
    if (value && !value.startsWith("--")) home = expandHome(value);
    i++;
  }
  return home;
}

// The ref a clone returns to, for the bootstrapper and `install.mjs --update` alike: the one named
// this run (AGENT_CONFIG_REF, which the bootstrapper sets from --repo url#ref), then the clone's
// saved pin, then the one its package.json pins. The saved pin only returns a detached clone to
// its tag: a clone the user moved onto another branch has outgrown it, so it is dropped, once,
// and neither refuses nor warns. `ignoreSaved` is a run that named the repo without a ref.
export function resolvePinnedRef(repoDir, home, options) {
  return resolvePin(repoDir, home, options).ref;
}

// The same, with where the ref came from: "env", "saved" or "package" (ref null when none).
export function resolvePin(repoDir, home, { ignoreSaved = false } = {}) {
  if (process.env.AGENT_CONFIG_REF) return { ref: process.env.AGENT_CONFIG_REF, source: "env" };
  const saved = ignoreSaved ? null : savedPinnedRef(answersFile(home), repoDir);
  if (saved && usableSavedPin(repoDir, home, saved)) return { ref: saved, source: "saved" };
  return { ref: pinnedRefOf(repoDir), source: "package" };
}

// The package.json pin a plain run must hold the clone to: none when the saved pin was used,
// since that ref was asked for on purpose and package.json's pin may differ from it.
export function packagePinToEnforce(repoDir, source) {
  return source === "saved" ? null : pinnedRefOf(repoDir);
}

function usableSavedPin(repoDir, home, saved) {
  const branch = currentBranch(repoDir);
  if (!branch || branch === saved) return true;
  clearSavedPinnedRef(answersFile(home), repoDir);
  console.log(`${repoDir} is on branch ${branch}, so its saved pin ${saved} is dropped.`);
  return false;
}
