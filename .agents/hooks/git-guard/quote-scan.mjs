// How far a double-quoted string reaches. In bash and PowerShell `$( … )` opens a new quoting context: inside
// it quotes, heredocs, comments and `case` patterns nest on their own, so the string cannot end at the next
// `"` or its substitution at the next `)`. One recursive scanner reads both, and every rule that needs the
// end of a string or the text of a substitution asks it. Nothing here knows git.

const HERE_STRING = /^@(['"])[ \t]*\r?\n/;
const HEREDOC_OPEN = /^<<(-?)[ \t]*(['"]?)\\?([\w.-]+)\2/;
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

function closingBacktick(text, open) {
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
// delimiter glued to the `)` that closes the substitution counts), or the text's end.
function bodyEnd(text, newline, { delimiter, indented }) {
  for (let start = newline + 1; start <= text.length; ) {
    const stop = text.indexOf("\n", start);
    const line = text.slice(start, stop < 0 ? text.length : stop).replace(/\r$/, "");
    const content = indented ? line.replace(/^\t+/, "") : line;
    const rest = content.slice(delimiter.length);
    if (content.startsWith(delimiter) && (rest === "" || rest.startsWith(")"))) return start + line.length - rest.length;
    if (stop < 0) break;
    start = stop + 1;
  }
  return text.length;
}

// The scanner's state while reading shell text up to the `)` that closes a substitution.
const newState = (text, from, powershell, found) => ({ text, j: from, powershell, found, mark: powershell ? "`" : "\\", heredocs: [], cases: [], depth: 1, closedAt: -1 });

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
  const end = scanSubstitution(s.text, s.j + 2, s.powershell, s.found);
  s.found.push([s.j + 2, end]);
  s.j = end + 1;
  return true;
}

function skipBacktick(s) {
  if (s.powershell || s.text[s.j] !== "`") return false;
  const end = closingBacktick(s.text, s.j);
  s.found.push([s.j + 1, end]);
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

function openHeredoc(s) {
  if (s.powershell || s.text[s.j] !== "<" || s.text[s.j - 1] === "<") return false;
  const found = s.text.slice(s.j).match(HEREDOC_OPEN);
  if (!found) return false;
  s.heredocs.push({ delimiter: found[3], indented: found[1] === "-" });
  s.j += found[0].length;
  return true;
}

function skipHeredocBodies(s) {
  if (s.text[s.j] !== "\n" || !s.heredocs.length) return false;
  let at = s.j;
  for (const heredoc of s.heredocs.splice(0)) at = bodyEnd(s.text, at, heredoc);
  s.j = at;
  return true;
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
// substitutions nested directly in it, outside any quote, are added to `found`.
function scanSubstitution(text, from, powershell, found = []) {
  const s = newState(text, from, powershell, found);
  while (s.j < text.length && s.closedAt < 0) {
    if (!STEPS.some((step) => step(s))) s.j++;
  }
  return s.closedAt < 0 ? text.length : s.closedAt;
}

// Reads double-quoted text from `from`: where the closing quote is (-1 when there is none, or with
// `terminated` false the text's end) and the body range `[start, end)` of each `$( … )` and, in bash,
// backtick pair, including those nested bare inside another (the ones in a nested quote are found when that
// body is read again). An escape mark (bash's backslash, PowerShell's backtick) takes the next character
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
      const nested = [];
      const end = scanSubstitution(text, j + 2, powershell, nested);
      subs.push([j + 2, end], ...nested);
      j = end;
    } else if (text[j] === "`" && !powershell) {
      const end = closingBacktick(text, j);
      subs.push([j + 1, end]);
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
