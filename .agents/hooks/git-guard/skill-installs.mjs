// The third-party skill rule (AGENTS.md, Workflow; ADR 0013): no command installs, updates or runs an agent skill
// from someone else's repo, through the `skills` CLI (`npx skills add`), its old name `add-skill`, or
// `gh skill install`. It reads one command's words from its program on (programs.mjs), as the git rules do.
import { programName } from "./programs.mjs";

// `use` runs a remote skill without installing it; `sync` links the ones npm dependencies carry.
const INSTALLS = new Set(["add", "a", "install", "i", "update", "upgrade", "use", "sync", "experimental_install", "experimental_sync"]);
const RUNNERS = new Set(["npx", "bunx", "pnpx"]);
// The words after which a package manager runs a package. All but npm also run an installed one by its bare name.
const MANAGERS = new Map([
  ["npm", new Set(["exec", "x"])],
  ["pnpm", new Set(["exec", "dlx", "run"])],
  ["yarn", new Set(["exec", "dlx", "run"])],
  ["bun", new Set(["x", "run"])],
  ["deno", new Set(["run", "x"])],
]);
const SCRIPT_OPTIONS = new Set(["-c", "--call"]);
const VALUE_OPTIONS = new Set(["-p", "--package", "-w", "--workspace", "-C", "--dir", "--cwd", "--prefix", "--filter", "-F", "--registry", "--cache", "--userconfig"]);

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

// The command in a runner's or manager's arguments, past its own options: a `-c` string's words, or the package and
// what follows it.
function commandIn(args) {
  for (let i = 0; i < args.length; i++) {
    const [flag, ...inline] = args[i].split("=");
    if (SCRIPT_OPTIONS.has(flag)) return (inline.length ? inline.join("=") : (args[i + 1] ?? "")).trim().split(/\s+/);
    if (!flag.startsWith("-")) return args.slice(i);
    if (VALUE_OPTIONS.has(flag) && !inline.length) i++;
  }
  return [];
}

// The package a command line runs through a package runner, with its arguments, or null.
function runPackage(name, args) {
  if (name === "corepack") return runPackage(programName(args[0]), args.slice(1));
  if (RUNNERS.has(name)) return commandIn(args);
  if (!MANAGERS.has(name)) return null;
  const command = commandIn(args);
  if (MANAGERS.get(name).has(command[0])) return commandIn(command.slice(1));
  return name === "npm" ? null : command;
}

function ghInstalls(args) {
  const [group, verb] = plainWords(args);
  return ["skill", "skills"].includes(group) && INSTALLS.has(verb);
}

// The reason to refuse one command, or null.
export function skillInstallReason([program, ...args]) {
  const name = programName(program);
  const [run = "", ...runArgs] = runPackage(name, args) ?? [];
  const refused = installs(name, args) || (name === "gh" && ghInstalls(args)) || installs(packageName(run), runArgs);
  return refused ? REASON : null;
}

// Whether a line that could not be read may hold such a call (fail-closed.mjs).
export const mayInstallSkill = (command) =>
  /\badd-skill\b|\bskills\s+(?:add|a|install|i|update|upgrade|use|sync)\b/i.test(command) || (/\bskills\b/i.test(command) && /\b(?:npx|bunx|pnpx|npm|pnpm|yarn|bun|deno|corepack)\b/i.test(command));
