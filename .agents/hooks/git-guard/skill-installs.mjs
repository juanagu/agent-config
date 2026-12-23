// The third-party skill rule (AGENTS.md, Workflow; ADR 0013): no command installs or updates an agent skill
// from someone else's repo, through the `skills` CLI (`npx skills add`), its old name `add-skill`, or
// `gh skill install`. `skills` is also an ordinary folder name, so unlike a declared CLI it counts as a call only
// as the command itself or behind a package runner.
import { argsFrom, assertReadable, commandName, scanCommandLine, unquote, viaRunner, wordCandidates } from "./call-scan.mjs";
import { foldContinuations } from "./segments.mjs";

const INSTALLS = new Set(["add", "a", "install", "i", "update", "upgrade", "experimental_install", "experimental_sync"]);
const GH_INSTALLS = new Set(["install", "add", "update"]);
const GH_SKILL = new Set(["skill", "skills"]);
const MENTIONS = /skill/i;

const REASON =
  "Third-party skills are not installed or updated (AGENTS.md, Workflow): a skill is instructions and scripts that run with your permissions. " +
  "Tell the user what it would give them. If they want it, write our own version in the agent-config repo (docs/customizing.md there).";

function find(raw) {
  const names = wordCandidates(raw);
  return ["add-skill", "skills", "skill"].find((name) => names.includes(name)) ?? null;
}

const firstWord = (args) => args.find((arg) => arg !== "--" && !arg.startsWith("-"));

function reason(raws, start, name) {
  const args = argsFrom(raws, start);
  const verb = firstWord(args);
  if (GH_SKILL.has(name) && commandName(unquote(raws[start - 1] ?? "")) === "gh") return GH_INSTALLS.has(verb) ? REASON : null;
  if (name === "skill" || !(start === 0 || viaRunner(raws, start))) return null;
  if (name === "add-skill") return verb ? REASON : null;
  return INSTALLS.has(verb) ? REASON : null;
}

// The reason to refuse a whole command line, or null.
export function skillInstallReason(command, shell = "bash") {
  if (!MENTIONS.test(foldContinuations(command, shell))) return null;
  assertReadable(command, shell);
  return scanCommandLine(command, { find, reason }, shell);
}
