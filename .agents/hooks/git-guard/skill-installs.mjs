// The third-party skill rule (AGENTS.md, Workflow; ADR 0013): no command installs, updates or runs an agent skill
// from someone else's repo, through the `skills` CLI (`npx skills add`), its old name `add-skill`, or
// `gh skill install`. It reads one command's words from its program on (programs.mjs), as the git rules do.
import { programName } from "./programs.mjs";

// `use` runs a remote skill without installing it; `sync` links the ones npm dependencies carry.
const INSTALLS = new Set(["add", "a", "install", "i", "update", "upgrade", "use", "sync", "experimental_install", "experimental_sync"]);
const RUNNERS = new Set(["npx", "bunx", "pnpx"]);
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNNER_VERBS = new Set(["exec", "dlx", "x"]);

const REASON =
  "Third-party skills are not installed, updated or run (AGENTS.md, Workflow): a skill is instructions and scripts that run with your permissions. " +
  "Tell the user what it would give them. If they want it, write our own version in the agent-config repo (docs/customizing.md there).";

// The package a runner is given, by its bare name: `skills@latest`, `npm:skills`, `github:owner/skills#main`, `https://…/skills.git`.
const packageName = (word) => word.toLowerCase().replace(/#.*$/, "").replace(/(?<=.)@[^/@]*$/, "").replace(/\.git$/, "").replace(/^.*[/:]/, "");

const plainWords = (words) => words.filter((word) => !word.startsWith("-"));

function installs(name, args) {
  const [verb] = plainWords(args);
  if (name === "add-skill") return Boolean(verb);
  return name === "skills" && INSTALLS.has(verb);
}

// A runner's package can follow options with values (`-p skills skills add`) or sit in one string (`-c "skills add x"`),
// so every word is tried.
function runnerInstalls(args) {
  const words = args.flatMap((word) => word.split(/\s+/)).filter(Boolean);
  return words.some((word, i) => installs(packageName(word), words.slice(i + 1)));
}

function ghInstalls(args) {
  const [group, verb] = plainWords(args);
  return ["skill", "skills"].includes(group) && INSTALLS.has(verb);
}

// The reason to refuse one command, or null.
export function skillInstallReason([program, ...args]) {
  const name = programName(program);
  const isRunner = RUNNERS.has(name) || (MANAGERS.has(name) && args.some((arg) => RUNNER_VERBS.has(arg)));
  const refused = installs(name, args) || (name === "gh" && ghInstalls(args)) || (isRunner && runnerInstalls(args));
  return refused ? REASON : null;
}

// Whether a line that could not be read may hold such a call (fail-closed.mjs).
export const mayInstallSkill = (command) =>
  /\badd-skill\b|\bskills\s+(?:add|a|install|i|update|upgrade|use|sync)\b/i.test(command) || (/\bskills\b/i.test(command) && /\b(?:npx|bunx|pnpx|dlx|exec)\b/i.test(command));
