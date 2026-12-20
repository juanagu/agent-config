// What a double-quoted string or PowerShell `@"…"@` here-string runs: the text inside its `$( … )` and
// backticks. Shared by the git rules (git-guard.mjs) and the call scan of the environment and database
// rules (call-scan.mjs), so both read the same commands. Single-quoted text is never run.
import { quotedParts } from "./shell-words.mjs";

// A heredoc inside a body (`"$(cat <<'EOF' … EOF)"`): its text is a message, not a command.
export const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|\)|"|$)/g;

const isEscaped = (text, at, mark) => text[at - 1] === mark;

// Where the `$(` whose body starts at `from` closes, counting nested parentheses, or the text's end.
function parenEnd(text, from) {
  let depth = 1;
  for (let j = from; j < text.length; j++) {
    if (text[j] === "(") depth++;
    if (text[j] === ")" && --depth === 0) return j;
  }
  return text.length;
}

// The commands a double-quoted body runs: each `$( … )` (nesting kept whole, since it is read again), and in
// bash each backtick pair. A PowerShell backtick is an escape, so only `$(` runs there, and `` `$( `` does not.
export function substitutionTexts(body, shell = "bash") {
  const powershell = shell === "powershell";
  const mark = powershell ? "`" : "\\";
  const text = body.replace(HEREDOC, "");
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (isEscaped(text, i, mark)) continue;
    if (text.startsWith("$(", i)) {
      const end = parenEnd(text, i + 2);
      found.push(text.slice(i + 2, end));
      i += 1;
    } else if (text[i] === "`" && !powershell) {
      const end = text.indexOf("`", i + 1);
      found.push(text.slice(i + 1, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end;
    }
  }
  return found;
}

// The commands run from inside the double-quoted strings and `@"…"@` here-strings of one segment.
export function quotedSubstitutions(segment, shell = "bash") {
  return quotedParts(segment, shell)
    .filter((part) => part.quote === '"')
    .flatMap((part) => substitutionTexts(part.body, shell));
}
