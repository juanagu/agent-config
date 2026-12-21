// Splits a command line into the commands it runs, for the git rules: past a separator, a single `&`, a
// `( … )` group, a `case` pattern and a PowerShell `{ … }` block, so a `git` call is always at the start of one
// after its keywords and wrappers (programs.mjs). A `( … )` inside a word or an argument stays in its command and
// is listed apart, and heredoc bodies are dropped, kept only for a shell that reads one as its script.
import { bodyEnd, closingBacktick, heredocAt, scanSubstitution } from "./quote-scan.mjs";
import { newScan, scanComment, scanContinuation, scanEscape, scanHereString, scanInsideQuote, scanPlain, scanQuoteOpen, take } from "./segments.mjs";

// What may stand between a separator and a `( … )` group.
const BEFORE_GROUP = /^(?:(?:if|then|elif|else|while|until|do|time|-p|!|\{|coproc)(?:\s+|$)|!)*$/;
const CASE_HEAD = /^(?:(?:then|else|do|!|\{)\s+)*case\s/;

function opensGroup(before) {
  const text = before.trim();
  return BEFORE_GROUP.test(text) || (/\sin$/.test(text) && CASE_HEAD.test(text));
}

// `endedBy` is what followed the command: `(` and `)` for a group, `&` for a background list, `;` for any end of a
// list (a line break too), and "chain" for `&&`, `||`, a pipe or a block, after which the same list goes on.
function endCommand(s, next, endedBy) {
  s.segments.push({ text: s.current.trim(), nested: s.nested, stdin: [], endedBy });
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

const EMPTY_PARENS = /\(\s*\)/y;

// `f() { … }` defines a function, whose body is read as commands. `((` is arithmetic, or two groups: read apart, so
// that its `<<` opens no heredoc here.
function scanParen(s) {
  if (s.ch === ")") return endCommand(s, s.i + 1, ")");
  if (s.ch !== "(") return false;
  s.spend();
  EMPTY_PARENS.lastIndex = s.i;
  if (!s.powershell && EMPTY_PARENS.test(s.command)) return endCommand(s, EMPTY_PARENS.lastIndex, "chain");
  if (!s.powershell && s.command[s.i + 1] !== "(" && opensGroup(s.current)) return endCommand(s, s.i + 1, "(");
  const end = scanSubstitution(s.command, s.i + 1, s.powershell);
  s.nested.push(s.command.slice(s.i + 1, end));
  take(s, s.command.slice(s.i, end + 1));
  return true;
}

// A PowerShell block (`if ($?) { … }`, `% { … }`). A `{` inside a word (`@{…}`, `${x}`) opens none.
function scanBlock(s) {
  if (!s.powershell) return false;
  if (s.ch === "{" && (s.i === 0 || /[\s;|&)}]/.test(s.command[s.i - 1]))) s.blocks++;
  else if (s.ch === "}" && s.blocks > 0) s.blocks--;
  else return false;
  return endCommand(s, s.i + 1, "chain");
}

function scanHeredocOpener(s) {
  const heredoc = s.powershell ? null : heredocAt(s.command, s.i);
  if (!heredoc) return false;
  s.heredocs.push({ ...heredoc, from: s.segments.length });
  take(s, s.command.slice(s.i, s.i + heredoc.length));
  return true;
}

// The bodies of the heredocs a line opened start after it. Each is the input of a command from its opener to the
// line's end: `bash <<EOF`, `cat <<EOF | bash`.
function scanHeredocBodies(s) {
  if (s.ch !== "\n" || !s.heredocs.length) return false;
  const heredocs = s.heredocs.splice(0);
  let at = s.i;
  const bodies = heredocs.map((heredoc) => {
    const start = at + 1;
    at = bodyEnd(s.command, at, heredoc);
    return s.command.slice(start, at);
  });
  endCommand(s, at, ";");
  heredocs.forEach(({ from }, k) => s.segments.slice(from).forEach((command) => command.stdin.push(bodies[k])));
  return true;
}

const CHAINS = ["&&", "||", "|&"];

function scanEnd(s) {
  if (CHAINS.some((mark) => s.command.startsWith(mark, s.i))) return endCommand(s, s.i + 2, "chain");
  const previous = s.command[s.i - 1];
  // `>|` is a redirection, and so are `2>&1`, `<&3` and `&>`.
  if (s.ch === "|") return previous !== ">" && endCommand(s, s.i + 1, "chain");
  if (s.ch === "&") return previous !== ">" && previous !== "<" && s.command[s.i + 1] !== ">" && endCommand(s, s.i + 1, "&");
  return (s.ch === "\n" || s.ch === ";") && endCommand(s, s.i + 1, ";");
}

const STEPS = [scanContinuation, scanHereString, scanEscape, scanInsideQuote, scanComment, scanNested, scanQuoteOpen, scanHeredocOpener, scanHeredocBodies, scanParen, scanBlock, scanEnd, scanPlain];

// The commands of a line in order: `{ text, nested, stdin, endedBy }`, where `nested` holds what each `( … )` in an
// argument runs and `stdin` the heredoc bodies it could read. `spend` throws when the time to read the line is up.
export function splitCommands(command, shell = "bash", spend = () => {}) {
  const s = { ...newScan(command, shell), nested: [], heredocs: [], blocks: 0, spend };
  while (s.i < command.length) {
    s.ch = command[s.i];
    STEPS.find((step) => step(s));
  }
  endCommand(s, s.i, ";");
  return s.segments;
}
