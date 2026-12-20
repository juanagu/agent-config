// What a double-quoted string or PowerShell `@"…"@` here-string runs: the text inside its `$( … )` and
// backticks. Shared by the git rules (git-guard.mjs) and the call scan of the environment and database
// rules (call-scan.mjs), so both read the same commands. Single-quoted text is never run. The reading of
// nested quotes, heredocs, comments and `case` patterns is quote-scan.mjs's.
import { scanBare, scanDouble } from "./quote-scan.mjs";
import { quotedParts } from "./shell-words.mjs";

// A heredoc and its body, for a rule that reads a segment's text as written.
export const HEREDOC = /<<-?\s*(['"]?)\\?(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|\)|"|$)/g;

// The commands a double-quoted body runs: each `$( … )` (one nested in another is listed too, and
// the outer kept whole, since it is read again) and, in bash, each backtick pair. A substitution that never closes runs to the body's end.
export function substitutionTexts(body, shell = "bash") {
  const { subs } = scanDouble(body, 0, shell === "powershell", false);
  return subs.map(([start, end]) => body.slice(start, end));
}

// The commands run from inside the double-quoted strings and `@"…"@` here-strings of one segment.
export function quotedSubstitutions(segment, shell = "bash") {
  return quotedParts(segment, shell)
    .filter((part) => part.quote === '"')
    .flatMap((part) => substitutionTexts(part.body, shell));
}

// Everything a segment runs from inside itself: the quoted substitutions and the bare `$( … )` and
// backticks outside any quote (`echo $(git push)`, `x=$(…)`).
export function segmentSubstitutions(segment, shell = "bash") {
  const bare = scanBare(segment, shell === "powershell").map(([start, end]) => segment.slice(start, end));
  return [...quotedSubstitutions(segment, shell), ...bare];
}
