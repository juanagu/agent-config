// What a double-quoted string or PowerShell `@"…"@` here-string runs: the text inside its `$( … )` and
// backticks. Shared by the git rules (git-guard.mjs) and the call scan of the environment and database
// rules (call-scan.mjs), so both read the same commands. Single-quoted text is never run. The reading of
// nested quotes, heredocs, comments and `case` patterns is quote-scan.mjs's.
import { scanBare, scanDouble } from "./quote-scan.mjs";
import { quotedParts } from "./shell-words.mjs";

// What bash runs for a backtick body: `\`` is a backtick, `\\` a backslash and `\$` a dollar sign in it, which is
// how a backtick nests in another. A `$( … )` body runs as written.
const unescapeBacktick = (body) => body.replace(/\\([`\\$])/g, "$1");
const rangeText = (text, [start, end, backtick]) => (backtick ? unescapeBacktick(text.slice(start, end)) : text.slice(start, end));

// A heredoc and its body, for a rule that reads a segment's text as written.
export const HEREDOC = /<<-?\s*(['"]?)\\?(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|\)|"|$)/g;

// The commands a double-quoted body runs: each `$( … )` and, in bash, each backtick pair directly in it (one
// nested in another is in its text, read again by whoever reads that). A substitution that never closes runs to the body's end.
export function substitutionTexts(body, shell = "bash") {
  const { subs } = scanDouble(body, 0, shell === "powershell", false);
  return subs.map((range) => rangeText(body, range));
}

// The commands run from inside the double-quoted strings and `@"…"@` here-strings of one segment.
export function quotedSubstitutions(segment, shell = "bash") {
  return quotedParts(segment, shell)
    .filter((part) => part.quote === '"')
    .flatMap((part) => substitutionTexts(part.body, shell));
}

// Everything a segment runs from inside itself: the quoted substitutions and the bare `$( … )` and
// backticks outside any quote (`echo $(git push)`, `x=$(…)`). A bare body is blanked before the quoted pass:
// its strings are found when it is read as a command, and finding them here too would double the work at every
// level of nesting, past the hook's timeout, which lets the command run.
export function segmentSubstitutions(segment, shell = "bash") {
  const ranges = scanBare(segment, shell === "powershell");
  return [...quotedSubstitutions(blank(segment, ranges), shell), ...ranges.map((range) => rangeText(segment, range))];
}

const blank = (text, ranges) => ranges.reduce((out, [start, end]) => out.slice(0, start) + " ".repeat(end - start) + out.slice(end), text);

// What the heredoc bodies of a whole command line run: splitSegments drops those bodies, so no segment
// holds them. Only an unquoted delimiter's body is expanded; PowerShell has no heredoc.
export function heredocSubstitutions(command, shell = "bash") {
  if (shell === "powershell") return [];
  return scanBare(command, false, true).map((range) => rangeText(command, range));
}
