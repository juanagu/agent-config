// The word-reading half of the shell parse: quotes, escapes, `$'…'` strings and PowerShell here-strings
// turned into the words the shell would pass on. Nothing here knows git.

import { closingBacktick, hereStringEnd, scanDouble, scanSubstitution, startsToken } from "./quote-scan.mjs";

export const ANSI_C = "$'";
const HERE_STRING = /^@(['"])[ \t]*\r?\n/;
// The here-string at `i` as one literal word, or null when none opens there.
function readHereString(segment, i) {
  const end = hereStringEnd(segment, i);
  if (end < 0) return null;
  const opener = segment.slice(i).match(HERE_STRING)[0];
  const close = segment.slice(0, end).endsWith(`\n${opener[1]}@`) ? end - 3 : end;
  const body = segment.slice(i + opener.length, Math.max(close, i + opener.length));
  return { text: body, next: end, quote: opener[1], body };
}

// Where a quote opened at `from` closes, skipping escaped characters (bash's backslash, PowerShell's
// backtick; a PowerShell backslash is a path separator), or -1 when it never does. A `$'…'` string
// skips escapes too, though its closing character is a single quote. In PowerShell a doubled quote
// (`''` in single quotes, `""` in double) is one literal quote, not a close.
function closingQuote(segment, from, kind, mark, powershell) {
  const nested = kind === '"' ? scanDouble(segment, from + 1, powershell).end : -1;
  if (nested >= 0) return nested;
  const quote = kind === ANSI_C ? "'" : kind;
  for (let j = from + 1; j < segment.length; j++) {
    if (segment[j] === quote && powershell && segment[j + 1] === quote) j++;
    else if (segment[j] === quote) return j;
    if (segment[j] === mark && kind !== "'") j++;
  }
  return -1;
}

const BASH_DOUBLE_ESCAPES = new Set(['"', "\\", "$", "`"]);

// NUL cannot sit in an argument, so it marks a backslash `$'…'` could not decode.
const UNDECODED = "\0";
const SIMPLE_ESCAPES = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
const NUMERIC_ESCAPES = /^(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8}))/;

// One ANSI-C escape at body[j] (the backslash): its text and length, or the marker when bash would keep
// the backslash (an unknown letter, `\x` with no digits, a trailing backslash).
function decodeAnsiEscape(body, j) {
  const next = body[j + 1];
  if (next === undefined) return { text: UNDECODED, length: 1 };
  if (next in SIMPLE_ESCAPES) return { text: SIMPLE_ESCAPES[next], length: 2 };
  if (next === "c" && body[j + 2] !== undefined) return { text: String.fromCharCode(body.charCodeAt(j + 2) & 0x1f), length: 3 };
  const found = body.slice(j + 1).match(NUMERIC_ESCAPES);
  if (!found) return { text: UNDECODED, length: 1 };
  const [digits, octal, hex, small, large] = found;
  const code = octal ? parseInt(octal, 8) & 0xff : parseInt(hex ?? small ?? large, 16);
  return { text: code <= 0x10ffff ? String.fromCodePoint(code) : UNDECODED, length: 1 + digits.length };
}

function decodeAnsiC(body) {
  let out = "";
  for (let j = 0; j < body.length; ) {
    if (body[j] !== "\\") {
      out += body[j++];
      continue;
    }
    const { text, length } = decodeAnsiEscape(body, j);
    out += text;
    j += length;
  }
  return out;
}

// What the shell makes of a quoted body: single quotes are literal, double quotes drop the escape mark
// before the characters it can escape (PowerShell: any), and `$'…'` decodes bash's ANSI-C escapes.
function unescapeBody(body, kind, powershell) {
  if (kind === ANSI_C) return decodeAnsiC(body);
  if (kind === "'") return powershell ? body.replaceAll("''", "'") : body;
  const mark = powershell ? "`" : "\\";
  let out = "";
  for (let j = 0; j < body.length; j++) {
    if (powershell && body[j] === '"' && body[j + 1] === '"') {
      out += body[j++];
      continue;
    }
    const escapes = body[j] === mark && j + 1 < body.length && (powershell || BASH_DOUBLE_ESCAPES.has(body[j + 1]));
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
  const kind = dollar && quote === "'" ? ANSI_C : quote;
  const close = closingQuote(segment, open, kind, powershell ? "`" : "\\", powershell);
  if (close < 0) return null;
  const body = segment.slice(open + 1, close);
  return { text: unescapeBody(body, kind, powershell), next: close + 1, quote: kind, body };
}

function readWordPart(segment, i, powershell) {
  if (powershell && segment[i] === "@" && startsToken(segment, i)) {
    const here = readHereString(segment, i);
    if (here) return here;
  }
  return readQuoted(segment, i, powershell);
}

// The quoted words of a segment as written, each with its quote (`"`, `'` or `$'`) and its body before any
// escape is removed, for the rules that read what a double-quoted string or here-string runs.
export function quotedParts(segment, shell = "bash") {
  const powershell = shell === "powershell";
  const mark = powershell ? "`" : "\\";
  const parts = [];
  for (let i = 0; i < segment.length; ) {
    const part = readWordPart(segment, i, powershell);
    if (part) parts.push(part);
    if (part) i = part.next;
    else i += (segment[i] === mark || (!powershell && segment.startsWith("$$", i))) && i + 1 < segment.length ? 2 : 1;
  }
  return parts;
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
    const part = readWordPart(segment, i, powershell);
    if (part) {
      word = (word ?? "") + part.text;
      i = part.next;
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

// A redirection: the file descriptor or `&` before it is the shell's too, and the next word is its file.
const REDIRECT = /(?:>>|>\||>&|<<<|<<-?|<&|<>|[<>])/y;
const FILE_DESCRIPTOR = /^(?:\d+|&|\*|\{\w+\})$/;

// Where a `$( … )`, a `( … )` or, in bash, a backtick pair opening at `i` ends, or -1.
function nestedEnd(segment, i, powershell) {
  if (segment[i] === "(") return Math.min(scanSubstitution(segment, i + 1, powershell) + 1, segment.length);
  return segment[i] === "`" && !powershell ? Math.min(closingBacktick(segment, i) + 1, segment.length) : -1;
}

// The words one command is run with, as tokens() reads them, except that a redirection and its file are left out
// (`git push origin 2>&1` has one argument), and a `( … )` or backtick pair outside quotes is one word whose content is
// left out, since whoever reads the command reads that on its own (`$(git branch --show-current)` is `$(…)`).
export function callWords(segment, shell = "bash") {
  const powershell = shell === "powershell";
  const mark = powershell ? "`" : "\\";
  const words = [];
  let word = null;
  let isFile = false;
  const add = (text, next) => ((word = (word ?? "") + text), next);
  const end = () => {
    if (word === null) return;
    if (!isFile) words.push(word);
    isFile = false;
    word = null;
  };
  for (let i = 0; i < segment.length; ) {
    const ch = segment[i];
    const part = readWordPart(segment, i, powershell);
    if (part) {
      i = add(part.text, part.next);
      continue;
    }
    const nested = nestedEnd(segment, i, powershell);
    REDIRECT.lastIndex = i;
    if (nested >= 0) i = add(ch === "(" ? "(…)" : "`…`", nested);
    else if (!powershell && segment.startsWith("$$", i)) i = add("$$", i + 2);
    else if (ch === mark && i + 1 < segment.length) i = add(segment[i + 1], i + 2);
    else if (/\s/.test(ch)) {
      end();
      i++;
    } else if (REDIRECT.test(segment) && segment[REDIRECT.lastIndex] !== "(") {
      if (word !== null && FILE_DESCRIPTOR.test(word)) word = null;
      end();
      isFile = true;
      i = REDIRECT.lastIndex;
    } else i = add(ch, i + 1);
  }
  end();
  return words;
}

// A word that still holds a quote, backslash or backtick after tokens() could be anything once the shell
// reads it (an unmatched quote, an undecodable `$'…'` escape), so a branch argument like that is read as trunk.
export const holdsEscape = (word) => /["'\\`\0]/.test(word);

// A word with a `$'…'` backslash that was not decoded: where a git rule compares it, it is unreadable.
export const holdsUndecoded = (word) => word.includes(UNDECODED);
