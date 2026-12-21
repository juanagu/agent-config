// How a command line is read for the calls a rule declares: runners and wrappers, substitutions, shell
// strings, heredocs and line continuations, shared by the protected-environment and protected-database
// rules. A rule supplies `find(word)` (the match a word makes, or null) and `reason(raws, index, match)`;
// this file knows no CLI. Fail closed: a declared word is a call wherever it sits.
import path from "node:path";
import { splitCommands } from "./commands.mjs";
import { foldContinuations, splitSegments } from "./segments.mjs";
import { rawWords } from "./quote-scan.mjs";
import { HEREDOC, substitutionTexts } from "./substitutions.mjs";

const SHELLS = "bash|sh|zsh|dash|ksh|fish|pwsh|powershell";
const isShellStringFlag = (t) => /^-[a-zA-Z]*c$/.test(t) || ["-command", "/c"].includes(t.toLowerCase());
// Shell punctuation glued to a word: `(cli`, `$(cli`, `<(cli`, `` `cli ``, `{cli`, `x="$(cli`, `cli)`.
const LEADING = /^.*(\$\(|`|[<>]\()|^[({&]+/;
const TRAILING = /[)`};"']+$/;
// `source` and `.` run the heredoc in the current shell, so they count as one.
const SHELL_WORDS = `\\b(?:${SHELLS}|source)\\b|(?<=^|[\\s;&|(])\\.(?=\\s)`;
const SHELL_WORD = new RegExp(SHELL_WORDS);
const HEREDOC_OPENERS = /<<-?[ \t]*(['"]?)(\w+)\1/g;

// The bodies of the heredocs fed to a shell: opened after a shell's name on the same line, the last opener whose
// closing line exists. Read a line at a time, because one pattern over the whole text takes minutes on a long one.
function shellHeredocs(text) {
  const bodies = [];
  const unclosed = new Set();
  const closing = (delimiter, from) => {
    if (unclosed.has(delimiter)) return null;
    const pattern = new RegExp(`\\n[^\\S\\n]*${delimiter}(?=\\s|$)`, "g");
    pattern.lastIndex = from;
    const found = pattern.exec(text);
    if (!found) unclosed.add(delimiter);
    return found;
  };
  for (let start = 0; start < text.length; ) {
    const stop = text.indexOf("\n", start);
    if (stop < 0) break;
    const line = text.slice(start, stop);
    const shell = line.includes("<<") ? line.search(SHELL_WORD) : -1;
    const openers = shell < 0 ? [] : [...line.slice(shell).matchAll(HEREDOC_OPENERS)].map((m) => m[2]).reverse();
    const end = openers.reduce((found, delimiter) => found ?? closing(delimiter, stop), null);
    if (end) bodies.push(text.slice(stop + 1, end.index));
    start = end ? end.index + end[0].length : stop + 1;
  }
  return bodies;
}

// A value the shell works out at run time (`$E`, `$(cat env)`, a glob, `produc"tion"`) could be any
// environment, so it is read as a protected one.
export const EXPANDED = /[$`*?[\]{}"'\\]/;
export const UNKNOWN = "an environment the shell expands at run time";
// A redirection (`>`, `2>>`, `<`, `&>`), which takes the next word as its file unless one is attached.
const REDIRECT = /^(\d*|&)(>>?|<)(&\d*)?$/;
const ATTACHED_REDIRECT = /^(\d*|&)(>>?|<)\S+$/;

export const lower = (value) => String(value).toLowerCase();
export const toList = (value) => (Array.isArray(value) ? value : [value]);
export const isQuoted = (raw) => /^["']/.test(raw);
export const unquote = (raw) => raw.replace(/^["']|["']$/g, "");

// The command's own name, without a directory or a Windows launcher suffix.
export const commandName = (word) => lower(path.basename(word.replace(/\\/g, "/"))).replace(/\.(exe|cmd|ps1)$/, "");

// The forms a word can be declared as: as written (`@scope/cli`), its basename (`/usr/bin/cli`, `cli.exe`), or
// either without a package version (`@scope/cli@latest`, `cli@3`), after shell punctuation is stripped.
export function wordCandidates(raw) {
  const word = raw.replace(LEADING, "").replace(TRAILING, "");
  const unversioned = word.replace(/(?<=.)@[^/@]*$/, "");
  return [word, unversioned].flatMap((w) => [lower(w), commandName(w)]);
}

// The value a token gives one of the flags: `--env x`, `--env=x`, a short flag's attached `-ex`, or the next
// word after a cluster ending in it (`-de x`). A next token that is itself an option is no value.
export function flagValue(args, i, flag) {
  const arg = args[i];
  const short = /^-[^-]$/.test(flag);
  const endsCluster = short && /^-[a-zA-Z]{2,}$/.test(arg) && arg.endsWith(flag[1]) && !arg.startsWith(flag);
  if (arg === flag || endsCluster) return args[i + 1] && !args[i + 1].startsWith("-") ? { value: args[i + 1], width: 2 } : { value: "", width: 1 };
  if (arg.startsWith(`${flag}=`)) return { value: arg.slice(flag.length + 1), width: 1 };
  return short && arg.startsWith(flag) ? { value: arg.slice(flag.length), width: 1 } : null;
}

// Every environment the arguments name, and the arguments left once those are removed. A flag left without
// a value names nothing, so the CLI would fall back to the linked environment; one after `--` belongs to the
// program the CLI runs. A `--` right after the CLI's word is the runner's (`npm exec cli -- up`) when the CLI
// was reached through one (`runner`, see viaRunner); on a direct call it stays in `rest`, left unread.
export function readArgs(args, flags, runner = false) {
  const environments = [];
  const rest = [];
  for (let i = runner && args[0] === "--" ? 1 : 0; i < args.length; ) {
    if (args[i] === "--") {
      rest.push(...args.slice(i));
      break;
    }
    const found = flags.map((f) => flagValue(args, i, f)).find(Boolean);
    if (!found) rest.push(args[i++]);
    else {
      const value = lower(unquote(found.value));
      if (value) environments.push(EXPANDED.test(value) ? UNKNOWN : value);
      i += found.width;
    }
  }
  return { environments, rest };
}

const RUNNER_WORDS = new Set(["npx", "bunx", "pnpx"]);
const MANAGER_NAMES = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNNER_VERBS = new Set(["exec", "dlx", "x", "run", "run-script"]);

// Whether the CLI word at `start` was handed to it by a package runner (`npx`, `npm exec`, `pnpm dlx`, `yarn dlx`,
// `bunx`), whose own `--` may follow the word.
export function viaRunner(raws, start) {
  const names = raws.slice(0, start).map((w) => commandName(unquote(w)));
  return names.some((n, i) => RUNNER_WORDS.has(n) || (RUNNER_VERBS.has(n) && MANAGER_NAMES.has(names[i - 1] ?? "")));
}

// The arguments of the call at `start`: up to a background `&`, or through a word that closes a substitution.
// Redirections and their files are the shell's, not the CLI's.
export function argsFrom(raws, start) {
  const args = [];
  let skipNext = false;
  for (const raw of raws.slice(start + 1)) {
    if (raw === "&") break;
    if (skipNext || REDIRECT.test(raw) || ATTACHED_REDIRECT.test(raw)) {
      skipNext = !skipNext && REDIRECT.test(raw) && !/&\d*$/.test(raw);
      continue;
    }
    args.push(isQuoted(raw) ? unquote(raw) : raw.replace(TRAILING, ""));
    if (!isQuoted(raw) && /[)`]["']*$/.test(raw)) break;
  }
  return args;
}

// Text the shell runs from inside a quoted word: a shell's -c string whole, and the `$( … )` and backticks of
// a double-quoted one with its heredoc bodies taken out (a commit message is not a command).
function executedText(raws, j, shell) {
  const raw = raws[j];
  if (j > 0 && isShellStringFlag(raws[j - 1])) return [{ text: unquote(raw), shell: shellBefore(raws, j - 1) ?? shell }];
  if (!raw.startsWith('"')) return [];
  return substitutionTexts(unquote(raw), shell).map((text) => ({ text, shell }));
}

// The shell a `-c` or `-Command` string is read by: the nearest shell word before its flag.
function shellBefore(raws, flagIndex) {
  const word = raws.slice(0, flagIndex).reverse().map((w) => commandName(unquote(w))).find((n) => new RegExp(`^(${SHELLS})$`).test(n));
  if (!word) return null;
  return /^(pwsh|powershell)$/.test(word) ? "powershell" : "bash";
}

// A single `&` runs what is before it in the background: `a&b` is two calls, while `&&`, `2>&1` and `&>` are not.
const splitBackground = (raws) => raws.flatMap((t) => (isQuoted(t) ? [t] : t.split(/(?<![&>])(&)(?![&>])/).filter(Boolean)));

function segmentReason(segment, calls, shell) {
  const text = segment.replace(HEREDOC, " ");
  const raws = splitBackground(rawWords(text, shell === "powershell"));
  for (let j = 0; j < raws.length; j++) {
    const inner = isQuoted(raws[j]) ? executedText(raws, j, shell) : [];
    for (const nested of inner) {
      const reason = scanCommandLine(nested.text, calls, nested.shell);
      if (reason) return reason;
    }
    // A quoted word may still be the command (`"/opt/my tools/cli"`, `& 'C:\\Program Files\\cli.exe'`).
    const match = calls.find(isQuoted(raws[j]) ? unquote(raws[j]) : raws[j]);
    const reason = match && calls.reason(raws, j, match);
    if (reason) return reason;
  }
  return null;
}

// Some patterns here and in env-mentions.mjs take time that grows with the square of the line, and a hook that outlasts
// its timeout lets the command run. A line whose commands are longer than this, heredoc bodies aside (a long file
// written with `cat <<EOF`), is refused by the error when it names a guarded CLI (fail-closed.mjs).
const LONGEST_LINE = 50_000;
const MEASURE_MS = 3000;
export function assertReadable(commandLine, shell) {
  if (commandLine.length <= LONGEST_LINE) return;
  const deadline = Date.now() + MEASURE_MS;
  const tooLong = () => {
    throw new Error("the line is too long to read");
  };
  const commands = splitCommands(commandLine, shell, () => Date.now() > deadline && tooLong());
  if (commands.reduce((total, { text }) => total + text.length, 0) > LONGEST_LINE) tooLong();
}

// The first reason `calls` gives for a call anywhere in the line, or null.
export function scanCommandLine(commandLine, calls, shell = "bash") {
  // Folded first, so `bash \` + newline + `<<EOF` is still a shell receiving a heredoc.
  for (const body of shellHeredocs(foldContinuations(commandLine, shell))) {
    const reason = scanCommandLine(body, calls, shell);
    if (reason) return reason;
  }
  for (const segment of splitSegments(commandLine, shell)) {
    const reason = segmentReason(segment, calls, shell);
    if (reason) return reason;
  }
  return null;
}
