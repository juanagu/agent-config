#!/usr/bin/env node
// Session-start hook: names the project's mode (AGENTS.md, Modes) when it is poc or enterprise,
// says so when a mode file holds something that is not a mode, and says when the working tree's
// file names a mode trunk's copy does not yet; for startup, the standards as written, it prints
// nothing. It reads the session's payload for its folder, the two mode files and, in a git repo,
// trunk's copy; never the network, and it always exits 0.
//
//   node mode-nudge.mjs --tool claude|cursor|copilot|antigravity
import { readFileSync } from "node:fs";

// Loaded when the hook runs rather than imported, so a missing file silences the hook instead of
// crashing a session.
const modes = await import("../mode.mjs").catch(() => null);
const shared = await import("../session-answer.mjs").catch(() => null);

const RULES = {
  poc: "follow the poc column of AGENTS.md → Modes where it relaxes a rule (commits and pushes on trunk are allowed, force-pushing or deleting trunk is not). If the project now has real users or real data, tell the user it has outgrown poc",
  enterprise: "follow the enterprise column of AGENTS.md → Modes on top of every other rule",
};

// `pending` is the mode the working tree's file names when trunk's copy says otherwise.
export function nudgeText({ mode, file, invalid }, pending = null) {
  if (invalid) return `${file} should name a mode (poc, startup or enterprise) but holds ${invalid}, so startup applies: tell the user.`;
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
  const projectDir = modes.findProjectDir(start);
  const home = modes.modeHome(env);
  if (!projectDir || !modes.isGitRepo(projectDir)) return nudgeText(modes.resolveMode({ projectDir, home }));
  const effective = modes.resolveMode({ projectDir, home, readProject: () => modes.readCommittedMode(projectDir) });
  const working = modes.readModeFile(modes.projectModeFile(projectDir))?.mode ?? null;
  return nudgeText(effective, working && working !== effective.mode ? working : null);
}

// The folder comes from the payload, then CLAUDE_PROJECT_DIR, then the process's own.
export function run(argv = process.argv.slice(2), env = process.env, cwd = process.cwd(), payload = null) {
  if (!modes || !shared) return "";
  const text = describe(payloadFolder(payload) || env.CLAUDE_PROJECT_DIR || cwd, env);
  return text ? shared.answerFor(shared.toolArg(argv), text) : "";
}

if (shared?.invokedDirectly(import.meta.url)) {
  try {
    const out = run(process.argv.slice(2), process.env, process.cwd(), readPayload());
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Never let the nudge get in a session's way.
  }
  process.exitCode = 0;
}
