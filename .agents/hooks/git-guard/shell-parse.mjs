// The shell-reading half of git-guard: splitting a Bash or PowerShell command into segments and tokens,
// following directory changes, and reading flags. Nothing here knows git.
import { homedir } from "node:os";
import path from "node:path";

const CD_COMMANDS = new Set(["cd", "pushd", "Push-Location", "Set-Location", "sl", "chdir"]);
const PUSH_COMMANDS = new Set(["pushd", "Push-Location"]);
const POP_COMMANDS = new Set(["popd", "Pop-Location"]);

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

// Git Bash and WSL write C:\x as /c/x or /mnt/c/x; path.resolve would turn those into C:\c\x.
export function toNativePath(p) {
  const expanded = p.replace(/^~(?=\/|$)/, homedir());
  if (process.platform !== "win32") return expanded;
  const posixDrive = expanded.match(/^\/(?:mnt\/)?([A-Za-z])(\/.*)?$/);
  return posixDrive ? `${posixDrive[1].toUpperCase()}:${posixDrive[2] ?? "/"}` : expanded;
}

// A heredoc opener outside quotes (`<<EOF`, `<<-'EOF'`), not a here-string (`<<<`).
const HEREDOC_START = /(?<!<)<<(-?)\s*['"]?(\w+)['"]?/;

// Where a heredoc body ends: the line holding only its delimiter, tab-indented under `<<-`.
function heredocEnd(command, from, delimiter, indented) {
  const closing = new RegExp(`\n${indented ? "\\t*" : ""}${delimiter}\r?(?=\n|$)`, "g");
  closing.lastIndex = from;
  const found = closing.exec(command);
  return found ? found.index + found[0].length : command.length;
}

const ANSI_C = "$'";
const HERE_STRING = /^@(['"])[ \t]*\r?\n/;

// Where a PowerShell here-string opening at `from` (`@'`, `@"` and a line break) ends: after the closing
// `'@` or `"@` that starts a line, or the command's end when it never closes. Returns -1 when none opens.
function hereStringEnd(command, from) {
  const opener = command.slice(from).match(HERE_STRING);
  if (!opener) return -1;
  const closing = new RegExp(`\\n${opener[1]}@`, "g");
  closing.lastIndex = from + opener[0].length - 1;
  const found = closing.exec(command);
  return found ? found.index + found[0].length : command.length;
}

// A here-string opens only where a PowerShell token starts; `x@'` is a word that ends in `@'`.
const HERE_STRING_PREDECESSOR = /[\s=(,;|]/;
const startsToken = (command, i) => i === 0 || HERE_STRING_PREDECESSOR.test(command[i - 1]);

// The scanner's state. `unquoted` is the segment with every `<` inside quotes blanked, so only a heredoc
// opener the shell sees is found; `dollarAt` is where the last `$` that did not complete a `$$` pair sat, so
// `$'` opens an ANSI-C string only when its `$` is the shell's own.
function newScan(command, shell) {
  return { command, shell, powershell: shell === "powershell", segments: [], current: "", unquoted: "", quote: null, dollarAt: -2, i: 0, ch: "" };
}

function take(s, text, seen = text) {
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
function scanContinuation(s) {
  const skipped = s.quote === "'" ? 0 : continuation(s.command, s.i, s.shell);
  if (!skipped) return false;
  if (s.powershell) s.current += " ";
  s.i += skipped;
  return true;
}

function scanHereString(s) {
  if (!s.powershell || s.quote || s.ch !== "@" || !startsToken(s.command, s.i)) return false;
  const end = hereStringEnd(s.command, s.i);
  if (end < 0) return false;
  s.current += s.command.slice(s.i, end);
  s.unquoted += " ";
  s.i = end;
  return true;
}

// An escaped character is never a quote, a separator or a `<`: bash's backslash, PowerShell's backtick.
function scanEscape(s) {
  const mark = s.powershell ? "`" : "\\";
  if (s.ch !== mark || s.quote === "'" || s.i + 1 >= s.command.length) return false;
  const next = s.command[s.i + 1];
  take(s, mark + next, mark + (next === "<" ? " " : next));
  return true;
}

function scanInsideQuote(s) {
  if (!s.quote) return false;
  if (s.ch === (s.quote === ANSI_C ? "'" : s.quote)) s.quote = null;
  take(s, s.ch, s.ch === "<" ? " " : s.ch);
  return true;
}

function scanQuoteOpen(s) {
  if (s.ch !== '"' && s.ch !== "'") return false;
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
function scanPlain(s) {
  if (s.ch === "$") s.dollarAt = s.dollarAt === s.i - 1 ? -2 : s.i;
  take(s, s.ch);
  return true;
}

const SCAN_STEPS = [scanContinuation, scanHereString, scanEscape, scanInsideQuote, scanQuoteOpen, scanHeredoc, scanSeparator, scanPlain];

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

// Where a quote opened at `from` closes, skipping escaped characters (bash's backslash, PowerShell's
// backtick; a PowerShell backslash is a path separator), or -1 when it never does.
function closingQuote(segment, from, quote, mark) {
  for (let j = from + 1; j < segment.length; j++) {
    if (segment[j] === quote) return j;
    if (segment[j] === mark && quote !== "'") j++;
  }
  return -1;
}

const BASH_DOUBLE_ESCAPES = new Set(['"', "\\", "$", "`"]);

// What the shell makes of a quoted body: single quotes are literal, double quotes drop the escape mark
// before the characters it can escape (PowerShell: any), and `$'…'` decodes `\'` and `\\`.
function unescapeBody(body, kind, powershell) {
  if (kind === "'") return body;
  const mark = powershell ? "`" : "\\";
  const allowed = kind === ANSI_C ? new Set(["'", "\\"]) : BASH_DOUBLE_ESCAPES;
  let out = "";
  for (let j = 0; j < body.length; j++) {
    const escapes = body[j] === mark && j + 1 < body.length && (powershell || allowed.has(body[j + 1]));
    out += escapes ? body[++j] : body[j];
  }
  return out;
}

// The quoted word opening at `i` (a `$` before the quote is dropped in bash), or null when the quote has no
// partner and stays in the word.
function readQuoted(segment, i, powershell) {
  const dollar = !powershell && segment[i] === "$" && /['"]/.test(segment[i + 1] ?? "");
  const open = dollar ? i + 1 : i;
  const quote = segment[open];
  if (quote !== '"' && quote !== "'") return null;
  const close = closingQuote(segment, open, quote, powershell ? "`" : "\\");
  if (close < 0) return null;
  const kind = dollar && quote === "'" ? ANSI_C : quote;
  return { text: unescapeBody(segment.slice(open + 1, close), kind, powershell), next: close + 1 };
}

// Splits a segment into words as the shell would: whitespace separates outside quotes; a quote pair anywhere
// in a word is removed (`m''ain` is `main`); outside single quotes a bash backslash or PowerShell backtick
// is an escape and goes, keeping the next character literal (`pu\sh` is `push`). A quote with no partner
// stays in the word, and a PowerShell backslash stays, since a Windows path needs it (see holdsEscape).
export function tokens(segment, shell = "bash") {
  const powershell = shell === "powershell";
  const mark = powershell ? "`" : "\\";
  const words = [];
  let word = null;
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    const quoted = readQuoted(segment, i, powershell);
    if (quoted) {
      word = (word ?? "") + quoted.text;
      i = quoted.next;
    } else if (!powershell && ch === "$" && segment[i + 1] === "$") {
      word = (word ?? "") + "$$";
      i += 2;
    } else if (ch === mark && i + 1 < segment.length) {
      word = (word ?? "") + segment[i + 1];
      i += 2;
    } else if (/\s/.test(ch)) {
      if (word !== null) words.push(word);
      word = null;
      i++;
    } else {
      word = (word ?? "") + ch;
      i++;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

// A word that still holds a quote, backslash or backtick after tokens() could be anything once the shell
// reads it (`ma\in`), so a branch argument like that is read as trunk.
export const holdsEscape = (word) => /["'\\`]/.test(word);

// Index of the program after an `rtk` prefix and VAR=value assignments.
export function skipPrefix(toks) {
  let i = 0;
  while (i < toks.length && (toks[i] === "rtk" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) i++;
  return i;
}

// PowerShell may spell the tools git.exe and gh.exe.
export const program = (tok) => (tok ?? "").replace(/\.exe$/i, "");

export function positionals(rest) {
  return rest.filter((a) => !a.startsWith("-") || a === "-");
}

// A short flag may sit in a cluster (-am, -uf); one that takes a value may also end the cluster with it attached (-mwip).
export function hasShortFlag(rest, letter, takesValue = false) {
  const pattern = new RegExp(`^-[a-zA-Z]*${letter}${takesValue ? "" : "[a-zA-Z]*$"}`);
  return rest.some((a) => pattern.test(a));
}

export function newDirectoryState(cwd) {
  return { current: toNativePath(cwd), previous: null, stack: [] };
}

// Follows cd, pushd/popd and their PowerShell forms (`Set-Location -Path x`, `Push-Location -LiteralPath x`,
// `Pop-Location`), `cd -` and a bare `cd`, so a later git in the same command is checked where it runs.
// Returns true when the segment was a directory change.
export function moveDirectory(dirs, toks) {
  const [cmd, ...args] = toks;
  const enter = (target) => {
    dirs.previous = dirs.current;
    dirs.current = target;
    return true;
  };
  if (POP_COMMANDS.has(cmd)) return enter(dirs.stack.pop() ?? dirs.current);
  if (!CD_COMMANDS.has(cmd)) return false;
  const arg = args.find((t) => !t.startsWith("-") || t === "-");
  if (PUSH_COMMANDS.has(cmd) && arg === undefined) {
    // Bash's pushd swaps the top two; PowerShell's Push-Location pushes the current location and stays.
    if (cmd === "Push-Location") {
      dirs.stack.push(dirs.current);
      return true;
    }
    const top = dirs.stack.pop() ?? dirs.current;
    dirs.stack.push(dirs.current);
    return enter(top);
  }
  if (PUSH_COMMANDS.has(cmd)) dirs.stack.push(dirs.current);
  if (arg === "-") return enter(dirs.previous ?? dirs.current);
  return enter(arg === undefined ? homedir() : path.resolve(dirs.current, toNativePath(arg)));
}
