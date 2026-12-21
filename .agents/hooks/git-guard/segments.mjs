// Splits a command line on the shell's separators, one character at a time, knowing quotes, escapes, comments
// and heredocs. `splitSegments` is the plain split the environment and database rules read; commands.mjs reuses
// the steps for the git rules, which also need groups and redirections told apart. Nothing here knows git.
import { hereStringEnd, scanDouble, startsToken } from "./quote-scan.mjs";
import { ANSI_C } from "./shell-words.mjs";

// The one place a shell's line continuation is defined, so the git and environment rules read it alike:
// bash removes backslash-newline outright, PowerShell reads backtick-newline as a space. A PowerShell
// backslash is a path separator, never a continuation. Returns how many characters it spans, or 0.
function continuation(command, i, shell) {
  const mark = shell === "powershell" ? "`" : "\\";
  if (command[i] !== mark) return 0;
  if (command[i + 1] === "\n") return 2;
  return command[i + 1] === "\r" && command[i + 2] === "\n" ? 3 : 0;
}

// A cheap copy of the command with continuations folded, for the "does it mention git or a CLI" prefilters
// only; the rules read the segments splitSegments builds.
export function foldContinuations(command, shell = "bash") {
  return shell === "powershell" ? command.replace(/`\r?\n/g, " ") : command.replace(/\\\r?\n/g, "");
}

// A heredoc opener outside quotes (`<<EOF`, `<<-'EOF'`, `<<\EOF`), not a here-string (`<<<`).
const HEREDOC_START = /(?<!<)<<(-?)\s*['"]?\\?(\w+)['"]?/;

// Where a heredoc body ends: the line holding only its delimiter, tab-indented under `<<-`.
function heredocEnd(command, from, delimiter, indented) {
  const closing = new RegExp(`\n${indented ? "\\t*" : ""}${delimiter}\r?(?=\n|$)`, "g");
  closing.lastIndex = from;
  const found = closing.exec(command);
  return found ? found.index + found[0].length : command.length;
}

// The scanner's state. `unquoted` is the segment with every `<` inside quotes blanked, so only a heredoc
// opener the shell sees is found; `dollarAt` is where the last `$` that did not complete a `$$` pair sat, so
// `$'` opens an ANSI-C string only when its `$` is the shell's own.
export function newScan(command, shell) {
  return { command, shell, powershell: shell === "powershell", segments: [], current: "", unquoted: "", quote: null, dollarAt: -2, i: 0, ch: "" };
}

export function take(s, text, seen = text) {
  s.current += text;
  s.unquoted += seen;
  s.i += text.length;
}

function endSegment(s, next) {
  s.segments.push(s.current);
  s.current = "";
  s.unquoted = "";
  s.i = next;
}

// A continuation is joined here, where quotes and escapes are known: not inside single quotes.
export function scanContinuation(s) {
  const skipped = s.quote === "'" ? 0 : continuation(s.command, s.i, s.shell);
  if (!skipped) return false;
  if (s.powershell) s.current += " ";
  s.i += skipped;
  return true;
}

export function scanHereString(s) {
  if (!s.powershell || s.quote || s.ch !== "@" || !startsToken(s.command, s.i)) return false;
  const end = hereStringEnd(s.command, s.i);
  if (end < 0) return false;
  s.current += s.command.slice(s.i, end);
  s.unquoted += " ";
  s.i = end;
  return true;
}

// An escaped character is never a quote, a separator or a `<`: bash's backslash, PowerShell's backtick.
export function scanEscape(s) {
  const mark = s.powershell ? "`" : "\\";
  if (s.ch !== mark || s.quote === "'" || s.i + 1 >= s.command.length) return false;
  const next = s.command[s.i + 1];
  take(s, mark + next, mark + (next === "<" ? " " : next));
  return true;
}

export function scanInsideQuote(s) {
  if (!s.quote) return false;
  if (s.ch === (s.quote === ANSI_C ? "'" : s.quote)) s.quote = null;
  take(s, s.ch, s.ch === "<" ? " " : s.ch);
  return true;
}

// A comment: an unquoted `#` where a word starts runs to the line's end and is never run.
export function scanComment(s) {
  if (s.ch !== "#" || !(s.i === 0 || /[\s;&|(]/.test(s.command[s.i - 1]))) return false;
  const end = s.command.indexOf("\n", s.i);
  s.i = end < 0 ? s.command.length : end;
  return true;
}

// A double-quoted string holding a substitution is taken whole, since its inner quotes and separators are
// the substitution's own. One without a closing quote falls back to the plain quote state.
function scanNestedDouble(s) {
  const end = s.ch === '"' ? scanDouble(s.command, s.i + 1, s.powershell).end : -1;
  const span = end < 0 ? "" : s.command.slice(s.i, end + 1);
  if (!(s.powershell ? span.includes("$(") : /\$\(|`/.test(span))) return false;
  take(s, span, span.replaceAll("<", " "));
  return true;
}

export function scanQuoteOpen(s) {
  if (s.ch !== '"' && s.ch !== "'") return false;
  if (scanNestedDouble(s)) return true;
  s.quote = s.ch === "'" && !s.powershell && s.dollarAt === s.i - 1 ? ANSI_C : s.ch;
  take(s, s.ch);
  return true;
}

function scanHeredoc(s) {
  if (s.ch !== "\n" || !HEREDOC_START.test(s.unquoted)) return false;
  const [, indented, delimiter] = s.unquoted.match(HEREDOC_START);
  endSegment(s, heredocEnd(s.command, s.i, delimiter, indented === "-"));
  return true;
}

function scanSeparator(s) {
  const double = s.command.startsWith("&&", s.i) || s.command.startsWith("||", s.i);
  if (s.ch !== "\n" && s.ch !== ";" && s.ch !== "|" && !double) return false;
  endSegment(s, s.i + (double ? 2 : 1));
  return true;
}

// A `$` right after another recorded `$` completes `$$` (the PID), so neither can open `$'`.
export function scanPlain(s) {
  if (s.ch === "$") s.dollarAt = s.dollarAt === s.i - 1 ? -2 : s.i;
  take(s, s.ch);
  return true;
}

const SCAN_STEPS = [scanContinuation, scanHereString, scanEscape, scanInsideQuote, scanComment, scanQuoteOpen, scanHeredoc, scanSeparator, scanPlain];

// Splits on shell separators outside quotes, and skips heredoc bodies (a commit message is not a command).
export function splitSegments(command, shell = "bash") {
  const s = newScan(command, shell);
  while (s.i < command.length) {
    s.ch = command[s.i];
    SCAN_STEPS.find((step) => step(s));
  }
  s.segments.push(s.current);
  return s.segments.map((seg) => seg.trim()).filter(Boolean);
}
