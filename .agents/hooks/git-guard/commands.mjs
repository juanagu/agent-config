// Splits a command line into the commands it runs, for the git rules: past a separator, a single `&`, a
// `( … )` group, a `case` pattern and a PowerShell `{ … }` block, so a `git` call is always at the start of one
// after its keywords and wrappers (programs.mjs). A `( … )` inside a word or an argument stays in its command and
// is listed apart, and heredoc bodies are dropped, kept only for a shell that reads one as its script.
import { bodyEnd, closingBacktick, heredocAt, scanSubstitution } from "./quote-scan.mjs";
import { newScan, scanComment, scanContinuation, scanEscape, scanHereString, scanInsideQuote, scanPlain, scanQuoteOpen, take } from "./segments.mjs";

// What may stand between a separator and a `( … )` group.
const BEFORE_GROUP = /^(?:(?:if|then|elif|else|while|until|do|time|-p|!|\{|coproc)(?:\s+|$)|!)*$/;
const CASE_HEAD = /^(?:(?:if|then|elif|else|while|until|do|time|!|\{)\s+)*case\s[\s\S]*?\sin(?=\s|$)/;
const ESAC = /^esac(?!\w)/;

// Keeps `s.open`, the groups and `case`s still open, so the `)` that ends a pattern is told from a group's. A `case` is
// `pattern` from its `in` or a `;;` until that `)`. Asked where a command ends or a bracket opens.
function noteCase(s) {
  const text = s.current.trim();
  if (!s.noted && CASE_HEAD.test(text)) {
    s.open.push({ kind: "case", pattern: true });
    s.noted = true;
  } else if (!s.noted && ESAC.test(text) && s.open.at(-1)?.kind === "case") {
    s.open.pop();
    s.noted = true;
  }
}

const inPattern = (s) => Boolean(s.open.at(-1)?.pattern);

// `endedBy` is what followed the command: `(` and `)` for a group, `()` for a function's name, "pattern" for the `)` of
// a `case` pattern, `{` and `}` for a PowerShell block, `&` for a background list, `;` for any end of a list (a line
// break too), "pipe" for a pipe, and "chain" for `&&` or `||`, after which the same list goes on. `isPattern` marks the words of a
// `case` pattern, which run nothing.
function endCommand(s, next, endedBy) {
  noteCase(s);
  const isPattern = !s.noted && (endedBy === "pattern" || inPattern(s));
  s.noted = false;
  s.segments.push({ text: s.current.trim(), nested: s.nested, stdin: [...s.piped], endedBy, isPattern });
  if (endedBy !== "pipe") s.piped = [];
  s.current = "";
  s.nested = [];
  s.i = next;
  return true;
}

function scanNested(s) {
  const dollar = s.command.startsWith("$(", s.i);
  if (!dollar && (s.powershell || s.ch !== "`")) return false;
  const end = dollar ? scanSubstitution(s.command, s.i + 2, s.powershell) : closingBacktick(s.command, s.i);
  take(s, s.command.slice(s.i, end + 1));
  return true;
}

function closeParen(s) {
  const top = s.open.at(-1);
  if (top?.pattern) {
    top.pattern = false;
    return endCommand(s, s.i + 1, "pattern");
  }
  if (top?.kind !== "group") return endCommand(s, s.i + 1, "chain");
  s.open.pop();
  return endCommand(s, s.i + 1, ")");
}

const EMPTY_PARENS = /\(\s*\)/y;
// `a=()` is an empty array.
// `args=(git push)` only keeps the words.
const ARRAY = /(?:^|\s)\w+(?:\[[^\]]*\])?\+?=$/;
const FUNCTION_NAME = /(?:^|\s)[^\s=]+\s*$/;

// `f() { … }` defines a function, whose body is read as commands. `((` is arithmetic, or two groups: read apart, so
// that its `<<` opens no heredoc here.
function scanParen(s) {
  if (s.ch !== "(" && s.ch !== ")") return false;
  s.spend();
  noteCase(s);
  if (s.ch === ")") return closeParen(s);
  if (inPattern(s)) return endCommand(s, s.i + 1, "chain");
  EMPTY_PARENS.lastIndex = s.i;
  if (!s.powershell && FUNCTION_NAME.test(s.current) && EMPTY_PARENS.test(s.command)) return endCommand(s, EMPTY_PARENS.lastIndex, "()");
  if (!s.powershell && s.command[s.i + 1] !== "(" && BEFORE_GROUP.test(s.current.trim())) {
    s.open.push({ kind: "group" });
    return endCommand(s, s.i + 1, "(");
  }
  const end = scanSubstitution(s.command, s.i + 1, s.powershell);
  if (s.powershell || !ARRAY.test(s.current)) s.nested.push(s.command.slice(s.i + 1, end));
  take(s, s.command.slice(s.i, end + 1));
  return true;
}

// A PowerShell block (`if ($?) { … }`, `% { … }`). A `{` inside a word (`@{…}`, `${x}`) opens none, and has its own `}`.
function scanBlock(s) {
  if (!s.powershell || (s.ch !== "{" && s.ch !== "}")) return false;
  if (s.ch === "}") return s.braces.pop() === "block" && endCommand(s, s.i + 1, "}");
  const opens = s.i === 0 || /[\s;|&){}]/.test(s.command[s.i - 1]);
  s.braces.push(opens ? "block" : "word");
  return opens && endCommand(s, s.i + 1, "{");
}

function scanHeredocOpener(s) {
  const heredoc = s.powershell ? null : heredocAt(s.command, s.i);
  if (!heredoc) return false;
  s.heredocs.push({ ...heredoc, from: s.segments.length });
  take(s, s.command.slice(s.i, s.i + heredoc.length));
  return true;
}

// The command at `from` and the ones its output is piped through.
function pipeline(commands, from) {
  const last = commands.findIndex(({ endedBy }, i) => i >= from && endedBy !== "pipe");
  return commands.slice(from, last < 0 ? undefined : last + 1);
}

// The bodies of the heredocs a line opened start after it. Each could be read by any command of its opener's pipeline: `bash <<EOF`, `cat <<EOF | bash`. A line that ends in the pipe goes on after the bodies.
function scanHeredocBodies(s) {
  if (s.ch !== "\n" || !s.heredocs.length) return false;
  const heredocs = s.heredocs.splice(0);
  let at = s.i;
  const bodies = heredocs.map((heredoc) => {
    const start = at + 1;
    at = bodyEnd(s.command, at, heredoc, false);
    return s.command.slice(start, at);
  });
  const pipes = s.current.trim() === "" && s.segments.at(-1)?.endedBy === "pipe";
  if (!pipes) endCommand(s, at, ";");
  heredocs.forEach(({ from }, k) => pipeline(s.segments, from).forEach((command) => command.stdin.push(bodies[k])));
  if (pipes) {
    s.piped = bodies;
    s.i = at + 1;
  }
  return true;
}

const CHAINS = ["&&", "||"];

function scanEnd(s) {
  if (!s.powershell && (s.command.startsWith(";;", s.i) || s.command.startsWith(";&", s.i))) {
    endCommand(s, s.i + 2, ";");
    if (s.command[s.i] === "&") s.i++;
    if (s.open.at(-1)?.kind === "case") s.open.at(-1).pattern = true;
    return true;
  }
  if (CHAINS.some((mark) => s.command.startsWith(mark, s.i))) return endCommand(s, s.i + 2, "chain");
  if (s.command.startsWith("|&", s.i)) return endCommand(s, s.i + 2, "pipe");
  const previous = s.command[s.i - 1];
  // `>|` is a redirection, and so are `2>&1`, `<&3` and `&>`.
  if (s.ch === "|") return previous !== ">" && endCommand(s, s.i + 1, "pipe");
  if (s.ch === "&") return previous !== ">" && previous !== "<" && s.command[s.i + 1] !== ">" && endCommand(s, s.i + 1, "&");
  return (s.ch === "\n" || s.ch === ";") && endCommand(s, s.i + 1, ";");
}

function scanBlockComment(s) {
  if (!s.powershell || !s.command.startsWith("<#", s.i)) return false;
  const end = s.command.indexOf("#>", s.i + 2);
  s.i = end < 0 ? s.command.length : end + 2;
  return true;
}

const STEPS = [scanContinuation, scanHereString, scanEscape, scanInsideQuote, scanBlockComment, scanComment, scanNested, scanQuoteOpen, scanHeredocOpener, scanHeredocBodies, scanParen, scanBlock, scanEnd, scanPlain];

// The commands of a line in order: `{ text, nested, stdin, endedBy, isPattern }`, where `nested` holds what each `( … )` in an
// argument runs and `stdin` the heredoc bodies it could read. `spend` throws when the time to read the line is up.
export function splitCommands(command, shell = "bash", spend = () => {}) {
  const s = { ...newScan(command, shell), nested: [], heredocs: [], piped: [], open: [], noted: false, braces: [], spend };
  while (s.i < command.length) {
    s.ch = command[s.i];
    STEPS.find((step) => step(s));
  }
  endCommand(s, s.i, ";");
  return s.segments;
}
