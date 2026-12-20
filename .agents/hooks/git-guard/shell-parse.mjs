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

// Splits on shell separators outside quotes, and skips heredoc bodies (a commit message is not a command).
// A continuation is joined here, where quotes, escapes and heredoc bodies are known: not inside single
// quotes or a heredoc body, and not after an escaped backslash.
export function splitSegments(command, shell = "bash") {
  const segments = [];
  let current = "";
  // The segment with every `<` inside quotes blanked, so only a heredoc opener the shell sees is found.
  let unquoted = "";
  let quote = null;
  // Where the last unescaped `$` sat, so `$'` opens an ANSI-C string only when its `$` is the shell's.
  let dollarAt = -2;
  let i = 0;
  const powershell = shell === "powershell";
  while (i < command.length) {
    const ch = command[i];
    const literal = quote === "'" || (quote === ANSI_C && powershell);
    const skipped = literal ? 0 : continuation(command, i, shell);
    const hereEnd = powershell && !quote && ch === "@" ? hereStringEnd(command, i) : -1;
    if (skipped) {
      if (powershell) current += " ";
      i += skipped;
    } else if (hereEnd >= 0) {
      current += command.slice(i, hereEnd);
      unquoted += " ";
      i = hereEnd;
    } else if (ch === "`" && powershell && quote !== "'" && i + 1 < command.length) {
      current += ch + command[i + 1];
      unquoted += ch + (command[i + 1] === "<" ? " " : command[i + 1]);
      i += 2;
    } else if (ch === "\\" && !powershell && quote !== "'" && i + 1 < command.length) {
      current += ch + command[i + 1];
      unquoted += ch + (command[i + 1] === "<" ? " " : command[i + 1]);
      i += 2;
    } else if (quote) {
      if (ch === (quote === ANSI_C ? "'" : quote)) quote = null;
      current += ch;
      unquoted += ch === "<" ? " " : ch;
      i++;
    } else if (ch === '"' || ch === "'") {
      quote = ch === "'" && !powershell && dollarAt === i - 1 ? ANSI_C : ch;
      current += ch;
      unquoted += ch;
      i++;
    } else if (ch === "\n" && HEREDOC_START.test(unquoted)) {
      const [, indented, delimiter] = unquoted.match(HEREDOC_START);
      segments.push(current);
      current = "";
      unquoted = "";
      i = heredocEnd(command, i, delimiter, indented === "-");
    } else if (ch === "\n" || ch === ";" || ch === "|" || command.startsWith("&&", i)) {
      segments.push(current);
      current = "";
      unquoted = "";
      i += command.startsWith("&&", i) || command.startsWith("||", i) ? 2 : 1;
    } else {
      if (ch === "$") dollarAt = i;
      current += ch;
      unquoted += ch;
      i++;
    }
  }
  segments.push(current);
  return segments.map((s) => s.trim()).filter(Boolean);
}

// Splits a segment into words as the shell would: whitespace separates outside quotes, and a quote pair
// anywhere in a word is removed (`m''ain` is `main`). A quote with no partner stays, so the word still
// holds it; backslashes and backticks stay too, since a Windows path needs them (see holdsEscape).
export function tokens(segment) {
  const words = [];
  let word = null;
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    const close = ch === '"' || ch === "'" ? segment.indexOf(ch, i + 1) : -1;
    if (close >= 0) {
      word = (word ?? "") + segment.slice(i + 1, close);
      i = close + 1;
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
