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
// since a pull could not be undone cleanly over it.
export function gitPull(repoDir) {
  const status = git(repoDir, ["status", "--porcelain", "--untracked-files=no"]);
  if (status.error) throw new Error(`git could not be started: ${status.error.message}`);
  if (status.status !== 0) throw new Error(`${repoDir} is not a git clone, so there is nothing to pull.`);
  if (status.stdout.trim()) throw new Error(`${repoDir} has uncommitted changes. Commit or stash them before updating.`);
  const branchWarning = offDefaultBranchWarning(repoDir);
  if (branchWarning) console.warn(branchWarning);
  if (run("git", ["-C", repoDir, "pull", "--ff-only"], gitEnv()) !== 0) throw new Error("git pull --ff-only failed.");
}

// The tools' folders link into the clone's working tree, so they serve whatever branch is checked
// out, and a pull fast-forwards that branch, not the default one. Checked before the pull, which
// fails outright on a branch without an upstream. A detached HEAD (a pinned tag) or a clone
// without origin/HEAD gets no warning.
export function offDefaultBranchWarning(repoDir) {
  const current = git(repoDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const remoteHead = git(repoDir, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  if (current.status !== 0 || remoteHead.status !== 0) return null;
  const branch = current.stdout.trim();
  const defaultBranch = remoteHead.stdout.trim().replace(/^origin\//, "");
  if (!branch || !defaultBranch || branch === defaultBranch) return null;
  return [
    `Warning: ${repoDir} is on branch ${branch}, not ${defaultBranch}; the installed links serve the checked-out branch.`,
    `Unless the clone is pinned to ${branch} on purpose, move any work on it to a worktree, run`,
    `git -C "${repoDir}" switch ${defaultBranch}, and run the installer again.`,
  ].join("\n");
}

export function gitOriginUrl(repoDir) {
  const result = git(repoDir, ["remote", "get-url", "origin"]);
  return result.status === 0 ? result.stdout.trim() : null;
}

// Variables git exports to hooks would point `-C repoDir` at the hook's repository instead.
const GIT_REPO_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"];

function gitEnv() {
  const env = { ...process.env };
  for (const name of GIT_REPO_VARS) delete env[name];
  return env;
}

function git(repoDir, args) {
  return spawnSync("git", ["-C", repoDir, ...args], { encoding: "utf8", env: gitEnv() });
}
