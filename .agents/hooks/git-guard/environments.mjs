// The protected-environment rule: a deploy or infrastructure CLI declared in the config may not act on an
// environment marked protected. It knows no provider; every CLI, flag and environment name comes from the
// config's `protectedEnvironments` entries. Deny by default: only the entry's `readOnly` subcommands and a
// plain help or version request run against a protected environment, or against an unnamed one (the CLI
// would use whichever the folder is linked to). Fail closed: any word naming a declared CLI is read as a
// call to it, wherever it sits, because the ways a shell can run a word (runners, wrappers, substitutions)
// have no end; a word that only mentions the CLI (`grep cli notes`) is the rare false refusal.
import { CONFIG_HINT } from "./config.mjs";
import { UNKNOWN, argsFrom, assertReadable, commandName, lower, readArgs, scanCommandLine, toList, viaRunner, wordCandidates } from "./call-scan.mjs";
import { foldContinuations } from "./segments.mjs";

const HELP_FLAGS = new Set(["--help", "-h", "--version"]);

// `command` is a name or a list of them (the binary and the npm package `npx` runs, say).
function isWellFormed(e) {
  const names = toList(e?.command);
  const hasNames = names.length > 0 && names.every((n) => typeof n === "string" && n.trim());
  return hasNames && Array.isArray(e.environmentFlags) && e.environmentFlags.length > 0 && Array.isArray(e.protected);
}

const readOnlyEntries = (list) =>
  (Array.isArray(list) ? list : []).map((r) => lower(r).trim().split(/\s+/).filter(Boolean)).filter((words) => words.length);

// Keeps only well-formed entries, lowercased once, so a typo in the config guards nothing rather than throwing.
export function loadEnvironmentRules(config) {
  const entries = Array.isArray(config.protectedEnvironments) ? config.protectedEnvironments : [];
  return entries.filter(isWellFormed).map((e) => ({
    names: new Set(toList(e.command).map((n) => lower(n).trim())),
    command: lower(toList(e.command)[0]).trim(),
    flags: e.environmentFlags.map(String),
    protected: new Set(e.protected.map(lower)),
    readOnly: readOnlyEntries(e.readOnly),
  }));
}

// A declared name matches the word as written, by basename, or without a package version.
const ruleFor = (rules, raw) => {
  const candidates = wordCandidates(raw);
  return rules.find((r) => candidates.some((c) => r.names.has(c)));
};

// Whether a command line could hold a declared CLI at all: a cheap test before any parsing.
const mentionsDeclared = (command, rules) => rules.some((r) => [...r.names].some((n) => lower(command).includes(commandName(n))));

// Help is a request only in its plain forms (`cli --help`, `cli up --help`, `cli help up`): many CLIs pass
// the arguments after a subcommand to the program it runs, where `-h` may be a host (`run psql -h db`).
function isHelp(rest) {
  if (lower(rest[0] ?? "") === "help") return rest.length <= 2;
  const words = rest.filter((a) => !a.startsWith("-"));
  return HELP_FLAGS.has(rest.at(-1)) && words.length <= 1 && rest.length <= 2;
}

// A read-only entry (`variables list`) must be the command's first words, before any option: an option's
// value is not a subcommand.
function isReadOnly(rest, readOnly) {
  if (isHelp(rest)) return true;
  return readOnly.some((entry) => entry.every((word, i) => lower(rest[i] ?? "") === word));
}

const isProtected = (rule, environment) => environment === UNKNOWN || rule.protected.has(environment);

function refusal(rule, rest, environments) {
  const what = `${rule.command} ${rest.filter((a) => !a.startsWith("-")).slice(0, 2).join(" ")}`.trim();
  const named = environments.find((e) => isProtected(rule, e));
  if (named === UNKNOWN) return `${what} targets ${UNKNOWN}, which may be protected. Name the environment literally. If it is meant, ask the user to run it themselves.`;
  const allowed = rule.readOnly.length ? ` Only ${rule.readOnly.map((w) => w.join(" ")).join(", ")} run there.` : "";
  const handOff = "If it is meant, ask the user to run it themselves.";
  if (named) return `${what} targets ${named}, a protected environment (listed in ${CONFIG_HINT}).${allowed} ${handOff}`;
  return (
    `${what} names no environment, so it would act on whichever one this folder is linked to, which may be protected. ` +
    `Name a non-protected one with ${rule.flags[0]} <environment>.${allowed} ${handOff}`
  );
}

function callReason(raws, start, rule) {
  const { environments, rest } = readArgs(argsFrom(raws, start), rule.flags, viaRunner(raws, start));
  const touchesProtected = environments.length === 0 || environments.some((e) => isProtected(rule, e));
  return touchesProtected && !isReadOnly(rest, rule.readOnly) ? refusal(rule, rest, environments) : null;
}

// The reason to refuse a whole command line, or null.
export function environmentReason(command, rules, shell = "bash") {
  if (!rules.length || !mentionsDeclared(foldContinuations(command, shell), rules)) return null;
  assertReadable(command, shell);
  return scanCommandLine(command, { find: (word) => ruleFor(rules, word), reason: callReason }, shell);
}
