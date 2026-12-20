// Whether a command line could change CLOUDFLARE_ENV. Any mention counts (`export`, `unset`, `printf -v`,
// `$env:`, `Set-Item "Env:…"`, `SetEnvironmentVariable`, a quoted name), because the ways to write it are
// too many to list and a missed one reads the wrong environment. A mention is only text where it sits in a
// git or gh message argument (`-m`, `--body`…) outside a substitution, or in a heredoc fed to a command that
// is not a shell.
import { SHELL_HEREDOC } from "./call-scan.mjs";
import { foldContinuations, program, skipPrefix, splitSegments, tokens } from "./shell-parse.mjs";
import { HEREDOC, substitutionTexts } from "./substitutions.mjs";

const MENTION = /CLOUDFLARE_ENV/i;
const MESSAGE_CLUSTER = /^-[a-zA-Z]*[mFbt]$/;
const MESSAGE_LONG = /^--(?:message|file|body|body-file|title)$/;
const MESSAGE_ATTACHED = /^(?:--(?:message|file|body|body-file|title)=|-[mFbt])./s;
// A `$`-expansion that names the variable (`${CLOUDFLARE_ENV:=x}`, `$((CLOUDFLARE_ENV=1))`, `$CLOUDFLARE_ENV`),
// outside a heredoc body, which the nested read of its substitution covers.
const EXPANSION = /\$(?:\{[^}]*|\(\([^)]*|\[[^\]]*)?CLOUDFLARE_ENV/i;
const MESSAGE_PROGRAMS = new Set(["git", "gh"]);

// A git or gh call's words split into those that are not message text and the commands a message's
// substitutions run (a message's own prose is dropped).
function splitMessages(words, shell) {
  const plain = [];
  const nested = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const detached = MESSAGE_CLUSTER.test(word) || MESSAGE_LONG.test(word);
    const value = detached ? (words[++i] ?? "") : MESSAGE_ATTACHED.test(word) ? word : null;
    if (value === null) plain.push(word);
    else if (EXPANSION.test(value.replace(HEREDOC, ""))) plain.push(value);
    else nested.push(...substitutionTexts(value, shell));
  }
  return { plain, nested };
}

function mentionsInSegment(segment, shell) {
  const words = tokens(segment, shell);
  if (!MESSAGE_PROGRAMS.has(program(words[skipPrefix(words)]))) return MENTION.test(segment);
  const { plain, nested } = splitMessages(words, shell);
  return plain.some((word) => MENTION.test(word)) || nested.some((text) => changesCloudflareEnv(text, shell));
}

export function changesCloudflareEnv(command, shell = "bash") {
  if (!MENTION.test(command)) return false;
  const folded = foldContinuations(command, shell);
  const shellFed = [...folded.matchAll(SHELL_HEREDOC)].map((match) => match[3]);
  return shellFed.some((body) => MENTION.test(body)) || splitSegments(command, shell).some((segment) => mentionsInSegment(segment, shell));
}
