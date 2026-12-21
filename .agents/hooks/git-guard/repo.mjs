// What the git rules ask of a repository: its trunk, the branch HEAD is on, what a branch tracks, whether a
// name is a commit, and whether the repo is a poc. Every read runs git, so ask only when the answer matters.
import { execFileSync } from "node:child_process";

export const DEFAULT_TRUNKS = ["main", "master"];
// Loaded rather than imported: without the file (an older project install) every repo is startup,
// so a missing mode never relaxes a rule.
const modes = await import("../mode.mjs").catch(() => null);
// The mode's git reads end well inside the shortest hook timeout registered (15 s); past it the
// mode is unreadable, which keeps trunk guarded.
const MODE_BUDGET_MS = 8000;

// A repo does not change while one command line is read, and one line may ask the same thing many times.
const answers = new Map();
export const forgetAnswers = () => answers.clear();

function ask(dir, args) {
  try {
    return { text: execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() };
  } catch (error) {
    return { error };
  }
}

export function git(dir, args) {
  const question = JSON.stringify([dir, args]);
  if (!answers.has(question)) answers.set(question, ask(dir, args));
  const { text, error } = answers.get(question);
  if (error) throw error;
  return text;
}

export function isRef(dir, name) {
  try {
    git(dir, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export function trunkOf(dir, branch) {
  try {
    // The full name: with a branch or tag called origin/main, `--short` prints remotes/origin/main.
    return git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD"]).replace(/^refs\/remotes\/origin\//, "");
  } catch {
    return DEFAULT_TRUNKS.find((t) => t === branch || isRef(dir, `refs/heads/${t}`)) ?? DEFAULT_TRUNKS[0];
  }
}

// The branch `branch` tracks, without its remote (`origin/main` → `main`), or null.
export function upstreamOf(dir, branch) {
  try {
    // The full name: with a ref called origin/main, `--abbrev-ref` prints remotes/origin/main.
    return git(dir, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`]).replace(/^refs\/(heads|remotes\/[^/]+)\//, "");
  } catch {
    return null;
  }
}

// The branch HEAD is on, or HEAD when detached. The full name: with a tag called main,
// `rev-parse --abbrev-ref HEAD` prints heads/main.
export function headBranch(dir) {
  try {
    return git(dir, ["symbolic-ref", "HEAD"]).replace(/^refs\/heads\//, "");
  } catch {
    return "HEAD";
  }
}

// True when the repo at `toplevel` runs in poc mode, the one mode with no PR gate. Only the mode
// file committed on trunk counts, so writing one in the working tree relaxes nothing.
export function isPoc(toplevel, trunk) {
  if (!modes) return false;
  const readProject = () => modes.readCommittedMode(toplevel, trunk);
  return modes.resolveMode({ projectDir: toplevel, home: modes.modeHome(), readProject }).mode === "poc";
}

export const startModeBudget = () => modes?.setDeadline(MODE_BUDGET_MS);
