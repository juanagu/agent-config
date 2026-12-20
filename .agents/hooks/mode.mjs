// The project's mode (AGENTS.md, Modes; docs/adr/0007-modes.md), shared by the git guard, the mode
// nudge and the installer. Anything missing, broken or unreadable resolves to startup, so no
// failure ever relaxes a rule.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const MODES = ["poc", "startup", "enterprise"];
// poc is chosen per project only: as a machine default it would open trunk in every repo that
// predates modes, products included.
export const MACHINE_MODES = ["startup", "enterprise"];
export const DEFAULT_MODE = "startup";
// Merge autonomy (AGENTS.md, Modes; docs/adr/0010-merge-autonomy.md): a second key in a project's
// file, never the machine's. "merge" lets the agent push, open, review and merge its own PRs.
export const AUTONOMY_LEVELS = ["ask", "merge"];
export const DEFAULT_AUTONOMY = "ask";
export const PROJECT_MODE_FILE = join(".agents", "mode.json");
export const GIT_UNREADABLE = "unreadable (git did not answer)";
const GIT_PATH = ".agents/mode.json";
const DEFAULT_TRUNKS = ["main", "master"];
const GIT_TIMEOUT_MS = 3000;

export const projectModeFile = (projectDir) => join(projectDir, PROJECT_MODE_FILE);
export const machineModeFile = (home) => join(home, ".config", "agent-config", "mode.json");

// AGENT_CONFIG_MODE_HOME, then GIT_GUARD_HOME, stand in for the home directory (tests, a sandbox),
// so the guard, the nudge and the installer read the same machine default.
export const modeHome = (env = process.env) => env.AGENT_CONFIG_MODE_HOME || env.GIT_GUARD_HOME || homedir();

// Every git call ends by this time; a hook that the tool kills after a few seconds sets it.
let deadline = Infinity;
export function setDeadline(ms) {
  deadline = Date.now() + ms;
}

// { mode } when the text names one of `allowed`; { invalid } with what it holds otherwise. An
// `autonomy` key comes back as { autonomy } when it names a level, { autonomyInvalid } when not.
export function parseModeText(text, allowed = MODES) {
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { invalid: "not valid JSON" };
  }
  const value = parsed?.mode;
  // Only a project's file grants autonomy; the machine's is read for its mode alone.
  const autonomy = allowed === MODES ? parsed?.autonomy : undefined;
  // A project file that sets only autonomy leaves the mode to the machine's default, so granting it
  // never pins a project below an enterprise machine.
  const modeless = value === undefined && autonomy !== undefined;
  if (!modeless && !allowed.includes(value)) return { invalid: JSON.stringify(value ?? null) };
  const mode = modeless ? {} : { mode: value };
  if (autonomy === undefined) return mode;
  return AUTONOMY_LEVELS.includes(autonomy) ? { ...mode, autonomy } : { ...mode, autonomyInvalid: JSON.stringify(autonomy) };
}

// The project's merge autonomy from what its file holds (trunk's copy in a repo): a file whose mode
// is broken grants nothing, so a broken file never relaxes a rule.
export function resolveAutonomy(project) {
  if (!project || project.invalid) return { autonomy: DEFAULT_AUTONOMY, invalid: null };
  if (project.autonomyInvalid) return { autonomy: DEFAULT_AUTONOMY, invalid: project.autonomyInvalid };
  return { autonomy: project.autonomy ?? DEFAULT_AUTONOMY, invalid: null };
}

// null when the file is missing; otherwise what parseModeText makes of it.
export function readModeFile(file, allowed = MODES) {
  try {
    return parseModeText(readFileSync(file, "utf8"), allowed);
  } catch (error) {
    return error?.code === "ENOENT" ? null : { invalid: `unreadable (${error?.code ?? "error"})` };
  }
}

export const readMachineMode = (file) => readModeFile(file, MACHINE_MODES);

// git's exit status, or null when it timed out, could not start or ran out of time, with its output.
function git(dir, args) {
  const left = deadline - Date.now();
  if (left <= 0) return { status: null, out: "" };
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: Math.min(GIT_TIMEOUT_MS, left) });
  return { status: result.error ? null : result.status, out: result.stdout ?? "" };
}

const UNREADABLE = { invalid: GIT_UNREADABLE };

// true, false (rev-parse --verify --quiet exits 1 for a missing ref), or null for any other answer.
function isCommit(dir, ref) {
  const { status } = git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (status === 0) return true;
  return status === 1 ? false : null;
}

// The branch origin/HEAD names; else the current branch when it is main or master; else whichever
// of the two exists. The guard decides trunk the same way.
export function trunkOf(dir, branch = null) {
  const head = git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (head.status === 0 && head.out.trim()) return head.out.trim().replace(/^refs\/remotes\/origin\//, "");
  return DEFAULT_TRUNKS.find((trunk) => trunk === branch || isCommit(dir, `refs/heads/${trunk}`)) ?? DEFAULT_TRUNKS[0];
}

export function currentBranch(dir) {
  // The full name: with a tag called main, `rev-parse --abbrev-ref HEAD` prints heads/main.
  const { status, out } = git(dir, ["symbolic-ref", "HEAD"]);
  return status === 0 ? out.trim().replace(/^refs\/heads\//, "") : null;
}

export const hasOrigin = (dir, trunk) => isCommit(dir, `refs/remotes/origin/${trunk}`) === true;

// The mode file as committed on trunk: origin's copy when the repo has one, else the local
// trunk's. null when trunk has no such file, or no commit yet; unreadable when git fails. Full ref
// names, so a tag or branch called `origin/main` cannot stand in for origin's trunk.
export function readCommittedMode(repoDir, trunk = trunkOf(repoDir, currentBranch(repoDir))) {
  for (const ref of [`refs/remotes/origin/${trunk}`, `refs/heads/${trunk}`]) {
    const exists = isCommit(repoDir, ref);
    if (exists === null) return UNREADABLE;
    if (!exists) continue;
    const listed = git(repoDir, ["ls-tree", "--name-only", ref, "--", GIT_PATH]);
    if (listed.status !== 0) return UNREADABLE;
    if (!listed.out.trim()) return null;
    const shown = git(repoDir, ["show", `${ref}:${GIT_PATH}`]);
    return shown.status === 0 ? { ...parseModeText(shown.out), source: `${ref.replace(/^refs\/(heads|remotes)\//, "")}:${GIT_PATH}` } : UNREADABLE;
  }
  return null;
}

// Windows paths ignore case, and a payload's drive letter may not match homedir()'s.
const samePath = (a, b) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

export const isGitRepo = (dir) => existsSync(join(dir, ".git"));

// { mode, file, invalid }: `file` is where the mode came from (null for the default; trunk's
// `<ref>:<path>` for a committed copy), `invalid` what a file held instead of a mode. A project
// file, valid or not, decides for its project: a broken or unreadable one means startup, or the
// machine's enterprise when it has one, so a failure never relaxes a rule. `readProject` reads
// the project's file; in a git repo, pass the committed copy.
export function resolveMode({ projectDir = null, home, readProject = readModeFile }) {
  const machineFile = machineModeFile(home);
  const machine = readMachineMode(machineFile);
  const projectFile = projectDir && projectModeFile(projectDir);
  const project = projectFile ? readProject(projectFile) : null;
  if (project?.mode) return { mode: project.mode, file: project.source ?? projectFile, invalid: null };
  if (project?.invalid) return { mode: machine?.mode === "enterprise" ? "enterprise" : DEFAULT_MODE, file: project.source ?? projectFile, invalid: project.invalid };
  if (machine?.mode) return { mode: machine.mode, file: machineFile, invalid: null };
  if (machine) return { mode: DEFAULT_MODE, file: machineFile, invalid: machine.invalid };
  return { mode: DEFAULT_MODE, file: null, invalid: null };
}

// The project a folder belongs to: the root of its git repository (where the guard reads the
// mode too); outside one, the nearest folder above holding .agents/mode.json; else null. The walk
// stops below the home directory, which some keep in git for their dotfiles and is no project.
export function findProjectDir(start, home = homedir()) {
  let withFile = null;
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (samePath(dir, home)) return withFile;
    if (isGitRepo(dir)) return dir;
    withFile ??= existsSync(projectModeFile(dir)) ? dir : null;
    if (dirname(dir) === dir) return withFile;
  }
}
