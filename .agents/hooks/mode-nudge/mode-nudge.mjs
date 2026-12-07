#!/usr/bin/env node
// Session-start hook: names the project's mode (AGENTS.md, Modes) when it is poc or enterprise,
// and says so when a mode file holds something that is not a mode; for startup, the standards as
// written, it prints nothing. It reads at most two small local files, never stdin or the network,
// and always exits 0.
//
//   node mode-nudge.mjs --tool claude|cursor|copilot|antigravity
import { homedir } from "node:os";

// Loaded when the hook runs rather than imported, so a missing file silences the hook instead of
// crashing a session.
const modes = await import("../mode.mjs").catch(() => null);
const shared = await import("../session-answer.mjs").catch(() => null);

const RULES = {
  poc: "follow the poc column of AGENTS.md → Modes where it relaxes a rule (commits and pushes on trunk are allowed, force-pushing or deleting trunk is not). If the project now has real users or real data, tell the user it has outgrown poc",
  enterprise: "follow the enterprise column of AGENTS.md → Modes on top of every other rule",
};

export function nudgeText({ mode, file, invalid }) {
  if (invalid) return `${file} should name a mode (poc, startup or enterprise) but holds ${invalid}, so startup applies: tell the user.`;
  if (!RULES[mode]) return "";
  return `This project runs in ${mode} mode (from ${file}): ${RULES[mode]}. Changing the mode is the user's call.`;
}

// The project is found from the session's directory (Claude Code also names it in
// CLAUDE_PROJECT_DIR). AGENT_CONFIG_MODE_HOME stands in for the home directory, for tests.
export function run(argv = process.argv.slice(2), env = process.env, cwd = process.cwd()) {
  if (!modes || !shared) return "";
  const home = env.AGENT_CONFIG_MODE_HOME || homedir();
  const start = env.CLAUDE_PROJECT_DIR || cwd;
  const text = nudgeText(modes.resolveMode({ projectDir: modes.findProjectDir(start), home }));
  return text ? shared.answerFor(shared.toolArg(argv), text) : "";
}

if (shared?.invokedDirectly(import.meta.url)) {
  try {
    const out = run();
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Never let the nudge get in a session's way.
  }
  process.exitCode = 0;
}
