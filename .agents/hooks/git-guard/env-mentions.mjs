// Whether a command line changes CLOUDFLARE_ENV in shell syntax: `unset`, `export`, `env -u`, `$env:`,
// an assignment word. A name inside quotes (a commit message) or a heredoc body is text, except where the
// quoted string is itself run: a shell's `-c` string, `eval`, `Invoke-Expression`, or a `$( … )` in double quotes.
import { splitSegments } from "./shell-parse.mjs";

const NAME = "CLOUDFLARE_ENV";
const VERBS = "unset|export|declare|typeset|readonly|local|read|set|setenv|setx|env|Set-Item|Remove-Item|Clear-Item|Set-Variable|New-Item|New-Variable";
const CHANGES_ENV = new RegExp(
  `(?:^|[\\s;&|("'\`])(?:${VERBS})\\b[^\\n;&|]*${NAME}|\\benv:${NAME}|${NAME}\\+?=|\\$\\{${NAME}[^}]*[:=]`,
  "i",
);
const RUNS_ITS_STRING = /(?:^|\s)(?:-[a-zA-Z]*c|-command|\/c|eval|iex|invoke-expression)\s*$/i;
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;

// A quoted span keeps its text when the word before it runs it, or when it is double-quoted and holds a substitution.
function keepsText(before, span) {
  return RUNS_ITS_STRING.test(before) || (span.startsWith('"') && /\$\(|`/.test(span));
}

function unquotedText(segment) {
  return segment.replace(QUOTED, (span, at) => (keepsText(segment.slice(0, at), span) ? span : " "));
}

export function changesCloudflareEnv(command, shell = "bash") {
  if (!new RegExp(NAME, "i").test(command)) return false;
  return splitSegments(command, shell).some((segment) => CHANGES_ENV.test(unquotedText(segment)));
}
