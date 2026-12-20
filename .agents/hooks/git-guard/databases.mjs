// The protected-database rule: a Cloudflare D1 database the config marks as a production one may not be
// reached on its remote from the shell. Two calls are read, both fail closed like the environment rule
// (call-scan.mjs): `wrangler d1 …` naming a protected database, by name or id, or by its binding under a
// protected `--env`, or by a value the shell expands at run time; and `npm|pnpm|yarn|bun run <script>`
// for a script the entry lists as production-only. `--local`, `--preview`, other databases and commands
// that name no database stay allowed. Cloudflare MCP tools are read by database-mcp.mjs.
import { CONFIG_HINT } from "./config.mjs";
import { EXPANDED, UNKNOWN, argsFrom, lower, readArgs, scanCommandLine, wordCandidates } from "./call-scan.mjs";
import { foldContinuations } from "./shell-parse.mjs";

const PROVIDER = "cloudflare-d1";
const WRANGLER = "wrangler";
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NPM_RUN_WORDS = new Set(["run", "run-script", "rum", "urn", "test", "start", "stop", "restart"]);
const ENV_FLAGS = ["--env", "-e"];
// Wrangler 4.x: these act on the local database unless `--remote` is given; every other subcommand that
// takes a database (info, delete, time-travel, insights, a future one) acts on the remote.
const LOCAL_BY_DEFAULT = new Set(["execute", "export", "migrations"]);
const TWO_WORD_COMMANDS = new Set(["migrations", "time-travel"]);
// Flags whose next word is a value, never the database.
const VALUE_FLAGS = new Set(["--command", "--file", "-f", "--persist-to", "--output", "--config", "-c", "--cwd", "--env-file", "--timestamp", "--bookmark", "--time-period", "--limit", "--sort-by", "--sort-type", "--sort-direction", "--table"]);
const NO_DEFAULT_ENV = "default";
const HAND_OFF = "If it is meant, ask the user to run it themselves.";

const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";
const strings = (list) => (Array.isArray(list) ? list.filter(isNonEmptyString) : []);

// A script is a name, or { name, args } to refuse it only when called with those arguments.
function toScript(item) {
  if (isNonEmptyString(item)) return { name: lower(item).trim(), args: [] };
  if (!isNonEmptyString(item?.name)) return null;
  return { name: lower(item.name).trim(), args: strings(item.args).flatMap((a) => lower(a).split(/[\s=]+/).filter(Boolean)) };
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

// The words of a `d1` call and its flags. A flag's value is not a word.
function splitD1(args) {
  const words = [];
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("-")) {
      words.push(arg);
      continue;
    }
    flags.push(lower(arg));
    if (VALUE_FLAGS.has(lower(arg))) i++;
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

const isRemoteFlag = (f) => f === "--remote" || (f.startsWith("--remote=") && !/=(false|0)$/.test(f));

function reachesRemote(sub, flags, wild) {
  if (flags.includes("--preview")) return false;
  if (!LOCAL_BY_DEFAULT.has(sub)) return true;
  return wild || flags.some(isRemoteFlag);
}

function wranglerReason(raws, start, rules) {
  const { environments, rest } = readArgs(argsFrom(raws, start), ENV_FLAGS);
  const at = rest.findIndex((a) => lower(a) === "d1");
  if (at < 0) return null;
  const { words, flags } = splitD1(rest.slice(at + 1));
  const sub = lower(words[0] ?? "");
  const [database, ...after] = words.slice(TWO_WORD_COMMANDS.has(sub) ? 2 : 1);
  // A word after the database that is only an expansion (`$FLAGS`) could be `--remote`.
  const wild = after.some((w) => /^[$`]/.test(w));
  const named = matchedDatabase(rules, words.slice(1), environments);
  const expanded = database !== undefined && EXPANDED.test(database);
  if (!named && !expanded) return null;
  if (!reachesRemote(sub, flags, wild)) return null;
  const target = named ? `${named}, a protected database (listed in ${CONFIG_HINT}),` : "a database the shell expands at run time, which may be protected,";
  return `wrangler d1 ${sub} targets ${target} on its remote. Add --local, or name a non-protected database. ${HAND_OFF}`;
}

// The arguments as separate words, `--env=production` read as `--env production`.
const argWords = (args) => args.flatMap((a) => lower(a).split(/=(.*)/s).filter(Boolean));

// Whether the call carries the entry's arguments in a row; a word the shell expands could be any value.
function carriesArgs(callWords, required) {
  if (required.length === 0) return true;
  return callWords.some((_, i) => required.every((word, k) => callWords[i + k] === word || (!word.startsWith("-") && EXPANDED.test(callWords[i + k] ?? ""))));
}

function scriptReason(raws, start, rules, manager) {
  const args = argsFrom(raws, start);
  const own = args.slice(0, args.includes("--") ? args.indexOf("--") : args.length).filter((a) => !a.startsWith("-")).map(lower);
  const runAt = manager === "npm" ? own.findIndex((a) => NPM_RUN_WORDS.has(a)) : -1;
  if (manager === "npm" && runAt < 0) return null;
  const callWords = argWords(args);
  const candidates = own.slice(runAt + 1);
  const script = rules.flatMap((r) => r.scripts).find((s) => candidates.includes(s.name) && carriesArgs(callWords, s.args));
  if (!script) return null;
  return `${manager} run ${script.name} is a production-only script (listed in ${CONFIG_HINT}). ${HAND_OFF}`;
}

function callFor(rules, word) {
  const candidates = wordCandidates(word);
  if (candidates.includes(WRANGLER)) return { kind: WRANGLER };
  const manager = candidates.map((c) => c.replace(/\.cmd$/, "")).find((c) => MANAGERS.has(c));
  return manager && rules.some((r) => r.scripts.length) ? { kind: "script", manager } : null;
}

// Whether a command line could hold either call at all: a cheap test before any parsing.
function mentionsCall(command, rules) {
  const text = lower(command);
  return text.includes(WRANGLER) || rules.some((r) => r.scripts.some((s) => text.includes(s.name)));
}

// The reason to refuse a whole command line, or null.
export function databaseReason(command, rules, shell = "bash") {
  if (!rules.length || !mentionsCall(foldContinuations(command, shell), rules)) return null;
  const calls = {
    find: (word) => callFor(rules, word),
    reason: (raws, j, call) => (call.kind === WRANGLER ? wranglerReason(raws, j, rules) : scriptReason(raws, j, rules, call.manager)),
  };
  return scanCommandLine(command, calls, shell);
}
