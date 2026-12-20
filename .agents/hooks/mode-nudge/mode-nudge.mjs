#!/usr/bin/env node
// Session-start hook: names the project's mode (AGENTS.md, Modes) when it is poc or enterprise, or
// what keeps it at startup; for startup as such it prints nothing. It always exits 0, and finishes
// its git calls inside the tool's hook timeout.
//
//   node mode-nudge.mjs --tool claude|cursor|copilot|antigravity
import { readFileSync } from "node:fs";

// Under the 5-second timeout the installer registers, with room for node to start.
const GIT_BUDGET_MS = 4000;

// Loaded when the hook runs, so a missing file cannot crash a session; the notice says which one.
const notices = await import("../sibling-notice.mjs").catch(() => null);
const modeFile = await notices?.loadSibling("../mode.mjs", import.meta.url);
const answers = await notices?.loadSibling("../session-answer.mjs", import.meta.url);
const modes = modeFile?.module;
const shared = answers?.module;
const brokenInstall = notices ? notices.noticeFor([modeFile, answers]) : "";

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
  if (!projectDir || !modes.isGitRepo(projectDir)) return nudgeText(modes.resolveMode({ projectDir, home }));
  const committed = modes.readCommittedMode(projectDir);
  const effective = modes.resolveMode({ projectDir, home, readProject: () => committed });
  const working = modes.readModeFile(modes.projectModeFile(projectDir))?.mode ?? null;
  const unread = committed?.invalid === modes.GIT_UNREADABLE;
  return nudgeText(effective, working && !unread && working !== committed?.mode ? working : null);
}

// The folder comes from the payload, then CLAUDE_PROJECT_DIR, then the process's own.
export function run(argv = process.argv.slice(2), env = process.env, cwd = process.cwd(), payload = null) {
  if (brokenInstall) return brokenInstall;
  const text = describe(payloadFolder(payload) || env.CLAUDE_PROJECT_DIR || cwd, env);
  return text ? shared.answerFor(shared.toolArg(argv), text) : "";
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
