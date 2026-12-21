// How far a double-quoted string reaches. In bash and PowerShell `$( … )` opens a new quoting context: inside
// it quotes, heredocs, comments and `case` patterns nest on their own, so the string cannot end at the next
// `"` or its substitution at the next `)`. One recursive scanner reads both, and every rule that needs the
// end of a string or the text of a substitution asks it. Nothing here knows git.

const HERE_STRING = /^@(['"])[ \t]*\r?\n/;
const HEREDOC_OPEN = /^<<(-?)[ \t]*(?:(['"])([^\n]+?)\2|(\\?)([\w.-]+))/;
const SEPARATOR_BEFORE = /[;&|\n(){]$/;
const KEYWORD_BEFORE = /(?:^|[\s;&|(){])(?:then|do|else|elif|if|while|until|time|!)$/;
// Nesting deeper than this is not read: a fixed cap keeps hostile input from overflowing the stack.
export const MAX_DEPTH = 64;
export class NestingTooDeep extends Error {}
let nesting = 0;
const KEYWORD_REACH = 8;
const KEYWORD = /(case|in|esac)(?![\w.-])/y;
const WORD_START = /[\s;&|({]/;
const COMMENT_START = /[\s;&|(]/;

// Where a PowerShell here-string opening at `from` (`@'`, `@"` and a line break) ends: after the closing
// `'@` or `"@` that starts a line, or the command's end when it never closes. Returns -1 when none opens.
export function hereStringEnd(command, from) {
  const opener = command.slice(from).match(HERE_STRING);
  if (!opener) return -1;
  const closing = new RegExp(`\\n${opener[1]}@`, "g");
  closing.lastIndex = from + opener[0].length - 1;
  const found = closing.exec(command);
  return found ? found.index + found[0].length : command.length;
}

// A here-string opens only where a PowerShell token starts; `x@'` is a word that ends in `@'`.
const HERE_STRING_PREDECESSOR = /[\s=(,;|]/;
export const startsToken = (command, i) => i === 0 || HERE_STRING_PREDECESSOR.test(command[i - 1]);

export function closingBacktick(text, open) {
  for (let k = open + 1; k < text.length; k++) {
    if (text[k] === "\\") k++;
    else if (text[k] === "`") return k;
  }
  return text.length;
}

function closingSingle(text, open, escapes, powershell) {
  for (let k = open + 1; k < text.length; k++) {
    if (escapes && text[k] === "\\") k++;
    else if (text[k] === "'" && powershell && text[k + 1] === "'") k++;
    else if (text[k] === "'") return k;
  }
  return text.length;
}

// Where a heredoc body that starts after the newline at `newline` ends: just after its delimiter line (a
// delimiter glued to the `)` that closes the substitution counts, unless `glued` is false), or the text's end.
export function bodyEnd(text, newline, { delimiter, indented }, glued = true) {
  for (let start = newline + 1; start <= text.length; ) {
    const stop = text.indexOf("\n", start);
    const line = text.slice(start, stop < 0 ? text.length : stop).replace(/\r$/, "");
    const content = indented ? line.replace(/^\t+/, "") : line;
    const rest = content.slice(delimiter.length);
    if (content.startsWith(delimiter) && (rest === "" || (glued && rest.startsWith(")")))) return start + line.length - rest.length;
    if (stop < 0) break;
    start = stop + 1;
  }
  return text.length;
}

// A third element marks a range that is a backtick body: bash unescapes it before running it.
const BACKTICK = "`";

// The scanner's state while reading shell text up to the `)` that closes a substitution.
const newState = (text, from, powershell, found, heredocOnly) => ({ text, start: from, j: from, powershell, found, heredocOnly, mark: powershell ? "`" : "\\", heredocs: [], cases: [], depth: 1, closedAt: -1 });

const skipEscape = (s) => s.text[s.j] === s.mark && ((s.j += 2), true);

function skipSingle(s) {
  const ansi = !s.powershell && s.text.startsWith("$'", s.j);
  if (s.text[s.j] !== "'" && !ansi) return false;
  s.j = closingSingle(s.text, ansi ? s.j + 1 : s.j, ansi, s.powershell) + 1;
  return true;
}

function skipDouble(s) {
  if (s.text[s.j] !== '"') return false;
  const { end } = scanDouble(s.text, s.j + 1, s.powershell);
  s.j = end < 0 ? s.text.length : end + 1;
  return true;
}

function skipNested(s) {
  if (!s.text.startsWith("$(", s.j)) return false;
  const end = scanSubstitution(s.text, s.j + 2, s.powershell);
  if (!s.heredocOnly) s.found.push([s.j + 2, end]);
  s.j = end + 1;
  return true;
}

function skipBacktick(s) {
  if (s.powershell || s.text[s.j] !== "`") return false;
  const end = closingBacktick(s.text, s.j);
  if (!s.heredocOnly) s.found.push([s.j + 1, end, BACKTICK]);
  s.j = end + 1;
  return true;
}

function skipComment(s) {
  if (s.text[s.j] !== "#" || !(s.j === 0 || COMMENT_START.test(s.text[s.j - 1]))) return false;
  const stop = s.text.indexOf("\n", s.j);
  s.j = stop < 0 ? s.text.length : stop;
  return true;
}

function skipHereString(s) {
  if (!s.powershell || s.text[s.j] !== "@" || !startsToken(s.text, s.j)) return false;
  const end = hereStringEnd(s.text, s.j);
  if (end < 0) return false;
  s.j = end;
  return true;
}

// The heredoc opening at `at` (`<<EOF`, `<<-'EOF'`, `<<\EOF`), or null; `<<<` is a here-string.
export function heredocAt(text, at) {
  if (text[at] !== "<" || text[at - 1] === "<") return null;
  const found = text.slice(at).match(HEREDOC_OPEN);
  return found && { delimiter: found[3] ?? found[5], indented: found[1] === "-", literal: Boolean(found[2] || found[4]), length: found[0].length };
}

function openHeredoc(s) {
  const heredoc = s.powershell ? null : heredocAt(s.text, s.j);
  if (!heredoc) return false;
  s.heredocs.push(heredoc);
  s.j += heredoc.length;
  return true;
}

// An unquoted delimiter's body is expanded like a double-quoted string, so the `$( … )` and backticks in
// it run; a quoted delimiter's is literal text.
function collectExpansions(s, from, to) {
  s.found.push(...scanDouble(s.text.slice(0, to), from, false, false).subs);
}

function skipHeredocBodies(s) {
  if (s.text[s.j] !== "\n" || !s.heredocs.length) return false;
  let at = s.j;
  for (const heredoc of s.heredocs.splice(0)) {
    const end = bodyEnd(s.text, at, heredoc);
    if (!heredoc.literal) collectExpansions(s, at, end);
    at = end;
  }
  s.j = at;
  return true;
}

// Whether a word starting at `s.j` begins a command: first in the substitution, after a separator or `)`
// that ends a pattern, or after a keyword such as `then`. `echo case` does not.
function inCommandPosition(s) {
  let end = s.j;
  while (end > s.start && (s.text[end - 1] === " " || s.text[end - 1] === "\t")) end--;
  // Enough for the longest keyword and the character before it: the whole prefix would be read at every word.
  const before = s.text.slice(Math.max(s.start, end - KEYWORD_REACH), end);
  return before === "" || SEPARATOR_BEFORE.test(before) || before.endsWith(")") || KEYWORD_BEFORE.test(before);
}

// `case x in pat) body ;; esac`: the `)` that ends a pattern closes nothing.
function trackCase(s) {
  const top = s.cases.at(-1);
  if (s.text.startsWith(";;", s.j) || s.text.startsWith(";&", s.j)) {
    if (top?.state !== "body") return false;
    top.state = "pattern";
    s.j += 2;
    return true;
  }
  if (s.powershell || !(s.j === 0 || WORD_START.test(s.text[s.j - 1]))) return false;
  KEYWORD.lastIndex = s.j;
  const word = KEYWORD.exec(s.text)?.[1];
  if (!word || (word !== "in" && !inCommandPosition(s))) return false;
  if (word === "case") s.cases.push({ state: "head" });
  else if (word === "in" && top?.state === "head") top.state = "pattern";
  else if (word === "esac" && top && top.state !== "head") s.cases.pop();
  else return false;
  s.j += word.length;
  return true;
}

function trackParens(s) {
  const ch = s.text[s.j];
  const top = s.cases.at(-1);
  if (ch !== "(" && ch !== ")") return false;
  if (top?.state === "pattern") top.state = ch === ")" ? "body" : "pattern";
  else if (ch === "(") s.depth++;
  else if (--s.depth === 0) {
    s.closedAt = s.j;
    return true;
  }
  s.j++;
  return true;
}

const STEPS = [skipEscape, skipSingle, skipDouble, skipNested, skipBacktick, skipComment, skipHereString, openHeredoc, skipHeredocBodies, trackCase, trackParens];

// The index of the `)` that closes a substitution whose body starts at `from`, or the text's end when it
// never closes (the caller then reads the rest of the text as the command: fail closed). The ranges of the
// substitutions in the heredoc bodies it holds are added to `found`; the ones nested in it are not, since
// reading its text again finds them. With `heredocOnly`, only those heredoc bodies are.
export function scanSubstitution(text, from, powershell, found = [], heredocOnly = false) {
  if (nesting >= MAX_DEPTH) throw new NestingTooDeep();
  nesting++;
  try {
    const s = newState(text, from, powershell, found, heredocOnly);
    while (s.j < text.length && s.closedAt < 0) {
      if (!STEPS.some((step) => step(s))) s.j++;
    }
    return s.closedAt < 0 ? text.length : s.closedAt;
  } finally {
    nesting--;
  }
}

// The body range `[start, end)` of each `$( … )` and backtick pair in a segment outside any quote, those
// in a double-quoted string excluded (scanDouble reads them): what a bare `echo $(git push)` runs. With `heredocOnly`, only the
// ones in heredoc bodies the text holds outside any substitution (their segments never hold the body).
export function scanBare(text, powershell, heredocOnly = false) {
  const found = [];
  for (let from = 0; from < text.length; ) from = scanSubstitution(text, from, powershell, found, heredocOnly) + 1;
  return found;
}

// Reads double-quoted text from `from`: where the closing quote is (-1 when there is none, or with
// `terminated` false the text's end) and the body range `[start, end)` of each `$( … )` and, in bash,
// backtick pair directly in it; those nested inside another are found when its body is read again. An escape mark (bash's backslash, PowerShell's backtick) takes the next character
// whole, so an even run of them leaves a following `$(` live. A PowerShell `""` is one literal quote.
export function scanDouble(text, from, powershell, terminated = true) {
  const mark = powershell ? "`" : "\\";
  const subs = [];
  for (let j = from; j < text.length; j++) {
    if (text[j] === mark) j++;
    else if (text[j] === '"' && terminated) {
      if (!powershell || text[j + 1] !== '"') return { end: j, subs };
      j++;
    } else if (text.startsWith("$(", j)) {
      const end = scanSubstitution(text, j + 2, powershell);
      subs.push([j + 2, end]);
      j = end;
    } else if (text[j] === "`" && !powershell) {
      const end = closingBacktick(text, j);
      subs.push([j + 1, end, BACKTICK]);
      j = end;
    }
  }
  return { end: terminated ? -1 : text.length, subs };
}

// The words of a segment as written, quotes kept: a double-quoted word reaches its real closing quote.
export function rawWords(text, powershell) {
  const words = [];
  const plain = /'[^']*'|"[^"]*"|\S+/y;
  for (let i = 0; i < text.length; ) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const end = text[i] === '"' ? scanDouble(text, i + 1, powershell).end : -1;
    plain.lastIndex = i;
    const word = end >= 0 ? text.slice(i, end + 1) : plain.exec(text)[0];
    words.push(word);
    i += word.length;
  }
  return words;
}
