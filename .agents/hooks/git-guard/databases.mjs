// The protected-database rule: a Cloudflare D1 database the config marks as a production one may not be
// reached on its remote from the shell. Two calls are read, both fail closed like the environment rule
// (call-scan.mjs): `wrangler d1 …` naming a protected database, by name or id, or by its binding under a
// protected `--env`, or by a value the shell expands at run time; and `npm|pnpm|yarn|bun run <script>`
// for a script the entry lists as production-only. `--local`, `--preview`, other databases and commands
// that name no database stay allowed. Cloudflare MCP tools are read by database-mcp.mjs.
import { CONFIG_HINT } from "./config.mjs";
import { EXPANDED, UNKNOWN, argsFrom, assertReadable, lower, readArgs, scanCommandLine, unquote, viaRunner, wordCandidates } from "./call-scan.mjs";
import { foldContinuations } from "./segments.mjs";
import { changesCloudflareEnv } from "./env-mentions.mjs";

const PROVIDER = "cloudflare-d1";
const WRANGLER = "wrangler";
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
// `run` verbs take the script as the next word; the lifecycle words are the script itself (`npm start` calls
// the `start` script, and `npm test db:prod` runs `test` with an argument).
const RUN_VERBS = new Set(["run", "run-script", "rum", "urn"]);
const LIFECYCLE_SCRIPTS = new Set(["test", "t", "tst", "start", "stop", "restart"]);
// Flags whose next word is a value (a package filter, a directory), never the script, per manager: pnpm's
// `-w` is a boolean while npm's takes a workspace.
const MANAGER_VALUE_FLAGS = {
  npm: new Set(["--prefix", "-w", "--workspace", "-C", "--cwd", "--dir"]),
  pnpm: new Set(["--filter", "-F", "--dir", "-C", "--prefix", "--workspace-dir", "--cwd"]),
  yarn: new Set(["--cwd", "--filter", "-F", "--dir", "-C", "--prefix"]),
  bun: new Set(["--cwd", "--filter", "-F", "--dir", "-C", "--prefix"]),
};
const ENV_ASSIGNMENT = /^CLOUDFLARE_ENV=(.*)$/s;
const ENV_FLAG = "--env";
const ENV_FLAGS = [ENV_FLAG, "-e"];
// Wrangler 4.x: these act on the local database unless `--remote` is given; every other subcommand that
// takes a database (info, delete, time-travel, insights, a future one) acts on the remote.
const LOCAL_BY_DEFAULT = new Set(["execute", "export", "migrations"]);
// Subcommands that take --preview; delete, info, time-travel and the rest have no preview database.
const PREVIEW_COMMANDS = new Set(["execute", "migrations"]);
const BOOLEAN_FLAGS = new Set(["--remote", "--preview"]);
const TWO_WORD_COMMANDS = new Set(["migrations", "time-travel"]);
// Flags whose next word is a value, never the database.
const VALUE_FLAGS = new Set(["--command", "--file", "-f", "--persist-to", "--output", "--config", "-c", "--cwd", "--env-file", "--timestamp", "--bookmark", "--time-period", "--limit", "--sort-by", "--sort-type", "--sort-direction", "--table"]);
const NO_DEFAULT_ENV = "default";
const HAND_OFF = "If it is meant, ask the user to run it themselves.";

const isExpansion = (w) => /^[$`]/.test(w);
const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";
const strings = (list) => (Array.isArray(list) ? list.filter(isNonEmptyString) : []);

// `-e` and `--env` (spaced, `=` or attached: `-eproduction`) name the same flag, so a script entry written
// with one matches a call written with the other. Any other alias (`-p` for `--prod`) has to be listed.
function normalizeFlags(words) {
  return words.flatMap((w) => (w === "-e" ? [ENV_FLAG] : /^-e[^-=]/.test(w) ? [ENV_FLAG, w.slice(2)] : [w]));
}

// A script is a name, or { name, args } to refuse it only when called with those arguments.
function toScript(item) {
  if (isNonEmptyString(item)) return { name: lower(item).trim(), args: [] };
  if (!isNonEmptyString(item?.name)) return null;
  return { name: lower(item.name).trim(), args: normalizeFlags(strings(item.args).flatMap((a) => lower(a).split(/[\s=]+/).filter(Boolean))) };
}

// Keeps only well-formed entries, lowercased once, so a typo in the config guards nothing rather than throwing.
export function loadDatabaseRules(config) {
  const entries = Array.isArray(config.protectedDatabases) ? config.protectedDatabases : [];
  return entries
    .filter((e) => e?.provider === PROVIDER && strings(e.names).length > 0)
    .map((e) => ({
      names: new Set(strings(e.names).map((n) => lower(n).trim())),
      binding: isNonEmptyString(e.binding) ? lower(e.binding).trim() : null,
      environments: new Set(strings(e.environments).map((n) => lower(n).trim())),
      scripts: (Array.isArray(e.scripts) ? e.scripts : []).map(toScript).filter(Boolean),
    }));
}

// The environments a binding is protected under: `--env` values listed, or `default` for no `--env`.
function bindingProtected(rule, environments) {
  if (environments.length === 0) return rule.environments.has(NO_DEFAULT_ENV);
  return environments.some((e) => e === UNKNOWN || rule.environments.has(e));
}

// The words of a wrangler call and its flags, each flag with the value it was given (`--remote=false`,
// `--remote false`, or null). A flag's value is not a word.
function splitArgs(args) {
  const words = [];
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("-")) {
      words.push(arg);
      continue;
    }
    const [name, ...inline] = lower(arg).split("=");
    let value = inline.length ? inline.join("=") : null;
    if (value === null && BOOLEAN_FLAGS.has(name) && /^(true|false)$/i.test(args[i + 1] ?? "")) value = lower(args[++i]);
    flags.push({ name, value });
    if (value === null && VALUE_FLAGS.has(name)) i++;
  }
  return { words, flags };
}

function matchedDatabase(rules, words, environments) {
  for (const word of words.map(lower)) {
    const rule = rules.find((r) => r.names.has(word) || (r.binding === word && bindingProtected(r, environments)));
    if (rule) return word;
  }
  return null;
}

const isRemote = (f) => f.name === "--remote" && f.value !== "false" && f.value !== "0";
// Only a plain `--preview` (or `=true`) selects the preview database; the last one given wins.
const isPreview = (flags) => {
  const given = flags.filter((f) => f.name === "--preview").at(-1);
  return given !== undefined && (given.value === null || given.value === "true");
};

function reachesRemote(sub, flags, wild) {
  if (PREVIEW_COMMANDS.has(sub) && isPreview(flags)) return false;
  if (!LOCAL_BY_DEFAULT.has(sub)) return true;
  return wild || flags.some(isRemote);
}

// `CLOUDFLARE_ENV=x wrangler …` (also behind `env`, `npx`) selects the environment when no --env is given.
// Anything else on the line that names the variable (`unset`, `export`, `$env:`, `env -u`) makes the value
// unknown. With no mention at all, wrangler reads the hook's own environment (`args.env ?? CLOUDFLARE_ENV`),
// which `env -i` may have cleared, so the inherited value and `default` are both counted.
const MENTIONS_ENV = /CLOUDFLARE_ENV/i;

function assignedEnvironments(raws, start, processEnv, lineMentionsEnv) {
  const prefix = raws.slice(0, start);
  const given = prefix.map((raw) => raw.match(ENV_ASSIGNMENT)?.[1]).filter((v) => v !== undefined);
  const touchedHere = prefix.some((raw) => MENTIONS_ENV.test(raw) && !ENV_ASSIGNMENT.test(raw));
  if (touchedHere || (!given.length && lineMentionsEnv)) return [UNKNOWN];
  if (!given.length) {
    const inherited = lower(unquote(processEnv.CLOUDFLARE_ENV ?? "")).trim();
    return inherited ? [inherited, NO_DEFAULT_ENV] : [];
  }
  const value = lower(unquote(given.at(-1))).trim();
  if (!value) return [];
  return [EXPANDED.test(value) ? UNKNOWN : value];
}

function wranglerReason(raws, start, rules, processEnv, lineMentionsEnv) {
  const runner = viaRunner(raws, start);
  const read = readArgs(argsFrom(raws, start), ENV_FLAGS, runner);
  const environments = read.environments.length ? read.environments : assignedEnvironments(raws, start, processEnv, lineMentionsEnv);
  // On a direct call a leading `--` is not a runner's: the flags after it are unread, so the environment
  // falls back to the default, but the words are still the call's.
  const { words, flags } = splitArgs(!runner && read.rest[0] === "--" ? read.rest.slice(1) : read.rest);
  const at = words.findIndex((w) => lower(w) === "d1");
  if (at < 0) return null;
  const d1 = words.slice(at + 1);
  const sub = lower(d1[0] ?? "");
  const head = TWO_WORD_COMMANDS.has(sub) ? 2 : 1;
  const [database, ...after] = d1.slice(head);
  const named = matchedDatabase(rules, d1.slice(1), environments);
  // A word that is only an expansion (`$FLAGS`) could be `--remote`: before d1, after the database, or in the
  // database slot itself when another word names the protected database (`execute $F acme-prod`).
  const expanded = database !== undefined && EXPANDED.test(database);
  const slot = named ? d1.slice(1, head + 1) : expanded ? d1.slice(1, head) : [];
  const wild = [...words.slice(0, at), ...after, ...slot].some(isExpansion);
  if (!named && !expanded) return null;
  if (!reachesRemote(sub, flags, wild)) return null;
  const target = named ? `${named}, a protected database (listed in ${CONFIG_HINT}),` : "a database the shell expands at run time, which may be protected,";
  return `wrangler d1 ${sub} targets ${target} on its remote. Add --local, or name a non-protected database. ${HAND_OFF}`;
}

// The arguments as separate words, `--env=production` read as `--env production`.
const argWords = (args) => normalizeFlags(args.flatMap((a) => lower(a).split(/=(.*)/s).filter(Boolean)));

// Whether the call carries the entry's arguments in a row; a word the shell expands could be any value.
function carriesArgs(callWords, required) {
  if (required.length === 0) return true;
  return callWords.some((_, i) => required.every((word, k) => callWords[i + k] === word || (!word.startsWith("-") && EXPANDED.test(callWords[i + k] ?? ""))));
}

// The words that could be the script being run. `run` verbs name it next. With none, npm calls only a
// lifecycle word that comes first a script (`npm test db:prod` runs `test`); yarn, pnpm and bun take a bare
// script name too and may put a subcommand or a package before it (`yarn workspace app db:prod`), so every
// positional word stays a candidate. `bun test` is bun's own test runner.
function scriptCandidates(manager, own) {
  const verb = own.findIndex((a) => RUN_VERBS.has(a));
  if (verb >= 0) return own.slice(verb + 1);
  if (manager === "npm") return LIFECYCLE_SCRIPTS.has(own[0]) ? [own[0]] : [];
  return manager === "bun" && own[0] === "test" ? [] : own;
}

// The words before `--` that are not flags, with the value of a value-taking flag dropped so a package
// named `test` after `--filter` is not read as the lifecycle script.
function positionalWords(manager, args) {
  const end = args.includes("--") ? args.indexOf("--") : args.length;
  const valueFlags = MANAGER_VALUE_FLAGS[manager];
  const words = [];
  for (let i = 0; i < end; i++) {
    if (!args[i].startsWith("-")) words.push(lower(args[i]));
    else if (valueFlags.has(lower(args[i]))) i++;
  }
  return words;
}

function scriptReason(raws, start, rules, manager) {
  const args = argsFrom(raws, start);
  const own = positionalWords(manager, args);
  const callWords = argWords(args);
  const candidates = scriptCandidates(manager, own);
  const script = rules.flatMap((r) => r.scripts).find((s) => candidates.includes(s.name) && carriesArgs(callWords, s.args));
  if (!script) return null;
  return `${manager} run ${script.name} is a production-only script (listed in ${CONFIG_HINT}). ${HAND_OFF}`;
}

function callFor(rules, word) {
  const candidates = wordCandidates(word);
  if (candidates.includes(WRANGLER)) return { kind: WRANGLER };
  const manager = candidates.find((c) => MANAGERS.has(c));
  return manager && rules.some((r) => r.scripts.length) ? { kind: "script", manager } : null;
}

// Whether a command line could hold either call at all: a cheap test before any parsing.
function mentionsCall(command, rules) {
  const text = lower(command);
  return text.includes(WRANGLER) || rules.some((r) => r.scripts.some((s) => text.includes(s.name)));
}

// The reason to refuse a whole command line, or null.
export function databaseReason(command, rules, shell = "bash", processEnv = process.env) {
  if (!rules.length || !mentionsCall(foldContinuations(command, shell), rules)) return null;
  assertReadable(command, shell);
  const lineMentionsEnv = changesCloudflareEnv(foldContinuations(command, shell), shell);
  const calls = {
    find: (word) => callFor(rules, word),
    reason: (raws, j, call) => (call.kind === WRANGLER ? wranglerReason(raws, j, rules, processEnv, lineMentionsEnv) : scriptReason(raws, j, rules, call.manager)),
  };
  return scanCommandLine(command, calls, shell);
}
