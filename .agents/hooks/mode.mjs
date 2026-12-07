// The project's mode (AGENTS.md, Modes): poc, startup or enterprise. A project declares it in
// .agents/mode.json, a machine in ~/.config/agent-config/mode.json; with neither, or with a value
// that is not a mode, it is startup, so a missing or broken file never relaxes a rule. In a git
// repository only the copy committed on trunk counts, so a file written in a working tree, or
// committed on a branch, relaxes nothing by accident. Like the rest of the guard, this stops
// mistakes, not an agent set on getting around it (it could move a ref, or edit the machine file).
// Shared by the git guard, the session-start mode nudge and the installer.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const MODES = ["poc", "startup", "enterprise"];
export const DEFAULT_MODE = "startup";
export const PROJECT_MODE_FILE = join(".agents", "mode.json");
const GIT_PATH = ".agents/mode.json";
const DEFAULT_TRUNKS = ["main", "master"];
const GIT_TIMEOUT_MS = 3000;

export const projectModeFile = (projectDir) => join(projectDir, PROJECT_MODE_FILE);
export const machineModeFile = (home) => join(home, ".config", "agent-config", "mode.json");

// AGENT_CONFIG_MODE_HOME, then GIT_GUARD_HOME, stand in for the home directory (tests, a sandbox),
// so the guard and the nudge always read the same machine default.
export const modeHome = (env = process.env) => env.AGENT_CONFIG_MODE_HOME || env.GIT_GUARD_HOME || homedir();

// { mode } when the text names a mode; { invalid } with what it holds otherwise.
export function parseModeText(text) {
  let value;
  try {
    value = JSON.parse(text.replace(/^﻿/, ""))?.mode;
  } catch {
    return { invalid: "not valid JSON" };
  }
  return MODES.includes(value) ? { mode: value } : { invalid: JSON.stringify(value ?? null) };
}

// null when the file is missing; otherwise what parseModeText makes of it.
export function readModeFile(file) {
  try {
    return parseModeText(readFileSync(file, "utf8"));
  } catch (error) {
    return error?.code === "ENOENT" ? null : { invalid: `unreadable (${error?.code ?? "error"})` };
  }
}

// git's exit status, or null when it timed out or could not start, with its output.
function git(dir, args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  return { status: result.error ? null : result.status, out: result.stdout ?? "" };
}

const UNREADABLE = { invalid: "unreadable (git did not answer)" };

// true or false, or null when git did not answer.
function isCommit(dir, ref) {
  const { status } = git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return status === null ? null : status === 0;
}

// The branch origin/HEAD names; else the current branch when it is main or master; else whichever
// of the two exists. The guard decides trunk the same way.
export function trunkOf(dir, branch = null) {
  const head = git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head.status === 0 && head.out.trim()) return head.out.trim().replace(/^origin\//, "");
  return DEFAULT_TRUNKS.find((trunk) => trunk === branch || isCommit(dir, trunk)) ?? DEFAULT_TRUNKS[0];
}

export function currentBranch(dir) {
  const { status, out } = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return status === 0 ? out.trim() : null;
}

// The mode file as committed on trunk: origin's copy when the repo has one, else the local
// trunk's. null when trunk has no such file, or no commit yet. A git that does not answer reads
// as an unreadable file, which means startup, never the machine's default.
export function readCommittedMode(repoDir, trunk = trunkOf(repoDir, currentBranch(repoDir))) {
  for (const ref of [`origin/${trunk}`, trunk]) {
    const exists = isCommit(repoDir, ref);
    if (exists === null) return UNREADABLE;
    if (!exists) continue;
    const listed = git(repoDir, ["ls-tree", "--name-only", ref, "--", GIT_PATH]);
    if (listed.status !== 0) return UNREADABLE;
    if (!listed.out.trim()) return null;
    const shown = git(repoDir, ["show", `${ref}:${GIT_PATH}`]);
    return shown.status === 0 ? parseModeText(shown.out) : UNREADABLE;
  }
  return null;
}

export const isGitRepo = (dir) => existsSync(join(dir, ".git"));

// { mode, file, invalid }: `file` is where the mode came from (null for the default), `invalid`
// what a file held instead of a mode. A project file, valid or not, decides for its project: a
// broken one falls back to startup, never to the machine's default. `readProject` reads the
// project's file; in a git repo, pass the committed copy.
export function resolveMode({ projectDir = null, home, readProject = readModeFile }) {
  const sources = [[projectDir && projectModeFile(projectDir), readProject], [machineModeFile(home), readModeFile]];
  for (const [file, read] of sources) {
    if (!file) continue;
    const found = read(file);
    if (!found) continue;
    if (found.mode) return { mode: found.mode, file, invalid: null };
    return { mode: DEFAULT_MODE, file, invalid: found.invalid };
  }
  return { mode: DEFAULT_MODE, file: null, invalid: null };
}

// The project a folder belongs to: the root of its git repository (where the guard reads the
// mode too); outside one, the nearest folder above holding .agents/mode.json; else null.
export function findProjectDir(start) {
  let withFile = null;
  for (let dir = start; ; dir = dirname(dir)) {
    if (isGitRepo(dir)) return dir;
    withFile ??= existsSync(projectModeFile(dir)) ? dir : null;
    if (dirname(dir) === dir) return withFile;
  }
}
