import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { withoutGitLocalEnv } from "./git-env.mjs";

// Scans PATH in process: no child process and no shell, and, unlike where.exe, never the current
// directory, so a file named like the command in the folder the installer runs from does not count.
export function hasCommand(name) {
  const dirs = (process.env.PATH ?? "").split(delimiter).map(unquote).filter((dir) => isAbsolute(dir));
  return dirs.some((dir) => commandNames(name).some((file) => isRunnable(join(dir, file))));
}

// where.exe accepts a PATH entry wrapped in double quotes ("C:\Program Files\nodejs").
const unquote = (dir) => dir.replace(/^"(.*)"$/, "$1");

function commandNames(name) {
  if (process.platform !== "win32") return [name];
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const hasExtension = extensions.some((extension) => name.toLowerCase().endsWith(extension.toLowerCase()));
  return hasExtension ? [name] : extensions.map((extension) => name + extension);
}

function isRunnable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The hook-exported git variables are dropped from a fresh copy of the current environment on
// every call, so a caller that skipped scrubGitLocalEnv (a test in a hook's process) still acts
// on the clone it names, and a variable set later (AGENT_CONFIG_REF, for an older installer) still reaches the child.
const cleanEnv = () => withoutGitLocalEnv();

// Runs a command sharing the terminal; the exit code comes back, 1 with a message when
// the command could not be started at all.
export function run(command, args, env = cleanEnv()) {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) {
    console.error(`${command} could not be started: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

export function runNode(script, args) {
  return run(process.execPath, [script, ...args]);
}

// Fast-forwards the clone. Untracked files are fine; a modified tracked file is not,
// since a pull could not be undone cleanly over it. A detached HEAD (a clone pinned to a tag)
// has nothing to fast-forward, so the pinned ref is fetched and checked out again.
export function gitPull(repoDir, pinnedRef = null) {
  const status = git(repoDir, ["status", "--porcelain", "--untracked-files=no"]);
  if (status.error) throw new Error(`git could not be started: ${status.error.message}`);
  if (status.status !== 0) throw new Error(`${repoDir} is not a git clone, so there is nothing to pull.`);
  if (status.stdout.trim()) throw new Error(`${repoDir} has uncommitted changes. Commit or stash them before updating.`);
  if (git(repoDir, ["symbolic-ref", "-q", "HEAD"]).status !== 0) return checkoutPinned(repoDir, pinnedRef);
  // Printed only when the pull fails: a pull that works is followed by the installer's own warning.
  const branchWarning = offDefaultBranchWarning(repoDir, pinnedRef);
  if (run("git", ["-C", repoDir, "pull", "--ff-only"]) === 0) return;
  if (branchWarning) console.warn(branchWarning);
  throw new Error("git pull --ff-only failed.");
}

function checkoutPinned(repoDir, pinnedRef) {
  if (!pinnedRef) throw new Error(`${repoDir} is on a detached HEAD and package.json pins no ref to return to. Switch it to a branch (git -C "${repoDir}" switch <branch>) and update again.`);
  refuseWhileInProgress(repoDir);
  if (run("git", ["-C", repoDir, "fetch", "--tags", "--force", "origin"]) !== 0) throw new Error(`git fetch for the pinned ref ${pinnedRef} failed.`);
  refuseToOrphan(repoDir, pinnedRef);
  if (run("git", ["-C", repoDir, "checkout", pinnedRef]) !== 0) throw new Error(`git checkout for the pinned ref ${pinnedRef} failed.`);
  // Checking out a branch lands on the local tip, which the fetch did not move.
  if (git(repoDir, ["show-ref", "--verify", "--quiet", `refs/heads/${pinnedRef}`]).status !== 0) return;
  if (run("git", ["-C", repoDir, "pull", "--ff-only"]) !== 0) throw new Error(`${pinnedRef} could not be fast-forwarded to origin. Resolve it in ${repoDir} and update again.`);
}

const IN_PROGRESS = [["BISECT_LOG", "a bisect"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["MERGE_HEAD", "a merge"]];

function refuseWhileInProgress(repoDir) {
  const dir = git(repoDir, ["rev-parse", "--git-dir"]);
  if (dir.status !== 0) return;
  const gitDir = resolve(repoDir, dir.stdout.trim());
  const found = IN_PROGRESS.find(([name]) => existsSync(join(gitDir, name)));
  if (found) throw new Error(`${repoDir} is in the middle of ${found[1]}. Finish or abort it, then update again.`);
}

// Checking the pinned ref out of a detached HEAD leaves its commits reachable only by hash.
function refuseToOrphan(repoDir, pinnedRef) {
  const target = [`refs/tags/${pinnedRef}`, `refs/remotes/origin/${pinnedRef}`, pinnedRef].find((ref) => git(repoDir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]).status === 0);
  if (!target) return;
  const holders = git(repoDir, ["for-each-ref", "--contains", "HEAD", "--count=1", "refs/heads", "refs/tags", "refs/remotes"]);
  if (holders.status !== 0 || holders.stdout.trim()) return;
  const head = git(repoDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
  throw new Error(`${repoDir} is on a detached HEAD at ${head}, which no branch or tag holds: updating to ${pinnedRef} would leave its commits behind. Keep them (git -C "${repoDir}" branch <name> HEAD) or switch away, then update again.`);
}

// A clone on another branch than the one a ref names is the user's to move: it may hold work.
export function refuseOtherBranch(repoDir, ref, source = "--repo names") {
  const current = git(repoDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!ref || current.status !== 0) return;
  const branch = current.stdout.trim();
  fetchIfUnknown(repoDir, ref);
  const isBranch = isBranchRef(repoDir, ref);
  if (isBranch ? branch === ref : !isTagRef(repoDir, ref)) return;
  throw new Error(`${repoDir} is on branch ${branch}, but ${source} ${ref}. It may hold your work, so it is not switched for you: run ${switchCommand(repoDir, ref)} and update again.`);
}

// A tag or branch published since the last fetch matches nothing yet; fetching first keeps it from
// being read as "no such ref" and the update from silently pulling the current branch.
function fetchIfUnknown(repoDir, ref) {
  if (isBranchRef(repoDir, ref) || isTagRef(repoDir, ref)) return;
  git(repoDir, ["fetch", "--tags", "--force", "origin"]);
  if (isBranchRef(repoDir, ref) || isTagRef(repoDir, ref)) return;
  throw new Error(`${repoDir} has no branch or tag named ${ref}, here or on origin. Check the ref in --repo and try again.`);
}

const refExists = (repoDir, ref) => git(repoDir, ["show-ref", "--verify", "--quiet", ref]).status === 0;
const isBranchRef = (repoDir, ref) => ["refs/heads/", "refs/remotes/origin/"].some((prefix) => refExists(repoDir, prefix + ref));
const isTagRef = (repoDir, ref) => refExists(repoDir, `refs/tags/${ref}`);

// git refuses `switch <tag>`: a tag is checked out detached.
const switchCommand = (repoDir, ref) => `git -C "${repoDir}" switch ${!isBranchRef(repoDir, ref) && isTagRef(repoDir, ref) ? "--detach " : ""}${ref}`;

// The tools' folders link into the clone's working tree, so they serve whatever branch is checked
// out, and a pull fast-forwards that branch, not the default one. The expected branch is the ref
// package.json pins, else origin's default; a local origin/HEAD may be stale, so it is confirmed
// with the remote only when a warning is about to print. A detached HEAD (a pinned tag) or a
// clone without origin/HEAD gets no warning.
export function offDefaultBranchWarning(repoDir, pinnedRef = null) {
  const current = git(repoDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (current.status !== 0) return null;
  const branch = current.stdout.trim();
  const expected = pinnedRef ?? localDefaultBranch(repoDir);
  if (!branch || !expected || branch === expected) return null;
  const defaultBranch = pinnedRef ? expected : (remoteDefaultBranch(repoDir) ?? expected);
  if (branch === defaultBranch) return null;
  return [
    `Warning: ${repoDir} is on branch ${branch}, not ${defaultBranch}; the installed links serve the checked-out branch.`,
    `Unless the clone is pinned to ${branch} on purpose, move any work on it to a worktree, run`,
    `${switchCommand(repoDir, defaultBranch)}, and run the installer again.`,
  ].join("\n");
}

function localDefaultBranch(repoDir) {
  const head = git(repoDir, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  return head.status === 0 ? head.stdout.trim().replace(/^origin\//, "") : null;
}

const LS_REMOTE_TIMEOUT_MS = 10_000;

// null when the remote cannot be reached: the local answer then stands.
function remoteDefaultBranch(repoDir) {
  const env = { ...cleanEnv(), GIT_TERMINAL_PROMPT: "0" };
  const result = spawnSync("git", ["-C", repoDir, "ls-remote", "--symref", "origin", "HEAD"], { encoding: "utf8", env, timeout: LS_REMOTE_TIMEOUT_MS });
  return result.status === 0 ? (result.stdout.match(/^ref: refs\/heads\/(\S+)\tHEAD/m)?.[1] ?? null) : null;
}

// The branch HEAD is on, or null when it is detached (a clone pinned to a tag).
export function currentBranch(repoDir) {
  const result = git(repoDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return result.status === 0 ? result.stdout.trim() || null : null;
}

export function gitOriginUrl(repoDir) {
  const result = git(repoDir, ["remote", "get-url", "origin"]);
  return result.status === 0 ? result.stdout.trim() : null;
}

function git(repoDir, args) {
  return spawnSync("git", ["-C", repoDir, ...args], { encoding: "utf8", env: cleanEnv() });
}
