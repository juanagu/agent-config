#!/usr/bin/env node
// Session-start hook: names the project's mode (AGENTS.md, Modes) when it is poc or enterprise, or
// what keeps it at startup, and the project's merge autonomy when it grants one; for startup as
// such, with no grant, it prints nothing. It always exits 0, and finishes
// its git calls inside the tool's hook timeout.
//
//   node mode-nudge.mjs --tool claude|cursor|copilot|antigravity
import { readFileSync } from "node:fs";

// Under the 5-second timeout the installer registers, with room for node to start.
const GIT_BUDGET_MS = 4000;

// Loaded when the hook runs, so a missing file cannot crash a session; the notice says which one.
const notices = await import("../sibling-notice.mjs").catch(() => null);
const modeFile = await notices?.loadSibling("../mode.mjs", import.meta.url);
const modes = modeFile?.module;
const brokenInstall = notices ? notices.noticeFor([modeFile]) : "";

const RULES = {
  poc: "follow the poc column of AGENTS.md → Modes where it relaxes a rule (commits and pushes on trunk are allowed, force-pushing or deleting trunk is not). If the project now has real users or real data, tell the user it has outgrown poc",
  enterprise: "follow the enterprise column of AGENTS.md → Modes on top of every other rule",
};

// Startup, or enterprise when the machine default is: a failure never relaxes a rule.
function invalidText(mode, file, invalid) {
  if (invalid === modes?.GIT_UNREADABLE) return `git could not read this project's mode from trunk (an error or a timeout), so ${mode} applies for this session.`;
  return `${file} holds ${invalid}, which is not a mode it can set (a project: poc, startup or enterprise; the machine default: startup or enterprise), so ${mode} applies: tell the user.`;
}

// `pending` is the mode the working tree's file names when trunk's copy says otherwise.
export function nudgeText({ mode, file, invalid }, pending = null) {
  if (invalid) return invalidText(mode, file, invalid);
  const waiting = pending ? `The working tree's .agents/mode.json says ${pending}, but trunk's copy does not: ${mode} applies until that change lands on trunk.` : "";
  if (!RULES[mode]) return waiting;
  return `This project runs in ${mode} mode (from ${file}): ${RULES[mode]}. Changing the mode is the user's call.${waiting ? ` ${waiting}` : ""}`;
}

const joined = (...parts) => parts.filter(Boolean).join(" ");

// What the agent may do with its own PRs. A poc lands work on trunk, so a grant there says nothing.
export function autonomyText({ autonomy, invalid }, mode, file, pending = null) {
  if (invalid) return `${file} sets autonomy to ${invalid}, which is not a level it can set (ask or merge), so merging stays the user's call: tell the user.`;
  const waiting = pending ? `The working tree's .agents/mode.json sets autonomy to ${pending}, but trunk's copy does not: it applies once that change lands on trunk.` : "";
  if (autonomy !== "merge" || mode === "poc") return waiting;
  const human = mode === "enterprise" ? " Enterprise mode still waits for a human's approval on the PR before the merge." : "";
  const grant = `This project grants the agent merge autonomy (from ${file}): push, open, review and merge its own PRs without asking, through the merge-gate skill, which then files rare-path findings left after its rounds as issues instead of stopping to ask. A merge that deploys to production still waits for the user, unless they said merges there may go live.${human} Granting or removing it is the user's call.`;
  return joined(grant, waiting);
}

// The session's folder as each tool's session-start payload names it.
export function payloadFolder(payload) {
  return payload?.cwd ?? payload?.workspace_roots?.[0] ?? payload?.workspaceRoots?.[0] ?? payload?.workspacePaths?.[0] ?? null;
}

function readPayload() {
  if (process.stdin.isTTY) return null;
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

// In a git repo the guard reads trunk's copy, so the nudge does too and reports a working-tree
// file that differs. Outside one, the file as it is.
export function describe(start, env) {
  const home = modes.modeHome(env);
  const projectDir = modes.findProjectDir(start, home);
  if (!projectDir || !modes.isGitRepo(projectDir)) {
    const file = projectDir && modes.projectModeFile(projectDir);
    const project = file ? modes.readModeFile(file) : null;
    const effective = modes.resolveMode({ projectDir, home });
    return joined(nudgeText(effective), autonomyText(modes.resolveAutonomy(project), effective.mode, file));
  }
  const committed = modes.readCommittedMode(projectDir);
  const effective = modes.resolveMode({ projectDir, home, readProject: () => committed });
  const workingFile = modes.readModeFile(modes.projectModeFile(projectDir));
  const working = workingFile?.mode ?? null;
  const unread = committed?.invalid === modes.GIT_UNREADABLE;
  const autonomy = modes.resolveAutonomy(committed);
  const workingAutonomy = modes.resolveAutonomy(workingFile).autonomy;
  const pendingAutonomy = workingFile && !workingFile.invalid && !unread && workingAutonomy !== autonomy.autonomy ? workingAutonomy : null;
  return joined(
    nudgeText(effective, working && !unread && working !== committed?.mode ? working : null),
    autonomyText(autonomy, effective.mode, committed?.source ?? effective.file, pendingAutonomy),
  );
}

// The folder comes from the payload, then CLAUDE_PROJECT_DIR, then the process's own.
export function run(argv = process.argv.slice(2), env = process.env, cwd = process.cwd(), payload = null) {
  if (brokenInstall) return notices.answerFor(notices.toolArg(argv), brokenInstall);
  const text = describe(payloadFolder(payload) || env.CLAUDE_PROJECT_DIR || cwd, env);
  return text ? notices.answerFor(notices.toolArg(argv), text) : "";
}

if (notices?.invokedDirectly(import.meta.url)) {
  try {
    modes?.setDeadline(GIT_BUDGET_MS);
    const out = run(process.argv.slice(2), process.env, process.cwd(), readPayload());
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Never let the nudge get in a session's way.
  }
  process.exitCode = 0;
}
