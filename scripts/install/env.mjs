import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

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

// Runs a command sharing the terminal; the exit code comes back, 1 with a message when
// the command could not be started at all.
export function run(command, args, env = process.env) {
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
  const steps = [["fetch", "--tags", "--force", "origin"], ["checkout", "-q", pinnedRef]];
  for (const step of steps) {
    if (run("git", ["-C", repoDir, ...step]) !== 0) throw new Error(`git ${step[0]} for the pinned ref ${pinnedRef} failed.`);
  }
}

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
    `git -C "${repoDir}" switch ${defaultBranch}, and run the installer again.`,
  ].join("\n");
}

function localDefaultBranch(repoDir) {
  const head = git(repoDir, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  return head.status === 0 ? head.stdout.trim().replace(/^origin\//, "") : null;
}

const LS_REMOTE_TIMEOUT_MS = 10_000;

// null when the remote cannot be reached: the local answer then stands.
function remoteDefaultBranch(repoDir) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const result = spawnSync("git", ["-C", repoDir, "ls-remote", "--symref", "origin", "HEAD"], { encoding: "utf8", env, timeout: LS_REMOTE_TIMEOUT_MS });
  return result.status === 0 ? (result.stdout.match(/^ref: refs\/heads\/(\S+)\tHEAD/m)?.[1] ?? null) : null;
}

export function gitOriginUrl(repoDir) {
  const result = git(repoDir, ["remote", "get-url", "origin"]);
  return result.status === 0 ? result.stdout.trim() : null;
}

function git(repoDir, args) {
  return spawnSync("git", ["-C", repoDir, ...args], { encoding: "utf8" });
}
