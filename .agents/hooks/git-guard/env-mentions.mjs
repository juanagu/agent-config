// Whether a command line could change CLOUDFLARE_ENV. Any mention counts (`export`, `unset`, `printf -v`,
// `$env:`, `Set-Item "Env:…"`, `SetEnvironmentVariable`, a quoted name), because the ways to write it are
// too many to list and a missed one reads the wrong environment. A mention is only text where it sits in a
// git or gh message argument (`-m`, `--body`…) outside a substitution, or in a heredoc that is one (fed to
// git or gh, or to the `cat` of a message's `$( … )`). Any other heredoc counts: a loop or builtin in the
// current shell can read it (`while read l; do export "$l"; done <<EOF`).
import { programName, readRun } from "./programs.mjs";
import { foldContinuations, splitSegments } from "./segments.mjs";
import { tokens } from "./shell-words.mjs";
import { HEREDOC, substitutionTexts } from "./substitutions.mjs";

const MENTION = /CLOUDFLARE_ENV/i;
const MESSAGE_CLUSTER = /^-[a-zA-Z]*[mFbt]$/;
const MESSAGE_LONG = /^--(?:message|file|body|body-file|title)$/;
const MESSAGE_ATTACHED = /^(?:--(?:message|file|body|body-file|title)=|-[mFbt])./s;
// A `$`-expansion that names the variable (`${CLOUDFLARE_ENV:=x}`, `$((CLOUDFLARE_ENV=1))`, `$CLOUDFLARE_ENV`),
// outside a heredoc body, which the nested read of its substitution covers.
const EXPANSION = /\$(?:\{[^}]*|\(\([^)]*|\[[^\]]*)?CLOUDFLARE_ENV/i;
const MESSAGE_PROGRAMS = new Set(["git", "gh"]);
const HEREDOC_FED = /(?<before>[^\n]*?)(?<!<)<<-?[ \t]*(['"]?)\\?(\w+)\2[^\n]*\n(?<body>[\s\S]*?)\n[ \t]*\3(?=\s|\)|"|$)/g;

// The program a heredoc is fed to: the command last on the text before its `<<`.
function feedingProgram(before, shell) {
  const words = tokens(splitSegments(before, shell).at(-1) ?? "", shell);
  return programName(readRun(words, shell).words[0]);
}

// Whether a heredoc body names the variable, unless the heredoc is a message: fed to git or gh, or, inside
// a message's `$( … )`, to `cat`.
function heredocMentions(command, shell, inMessage) {
  return [...command.matchAll(HEREDOC_FED)].some(({ groups }) => {
    const fed = feedingProgram(groups.before, shell);
    const message = MESSAGE_PROGRAMS.has(fed) || (inMessage && fed === "cat");
    return !message && MENTION.test(groups.body);
  });
}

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
  if (!MESSAGE_PROGRAMS.has(programName(readRun(words, shell).words[0]))) return MENTION.test(segment);
  const { plain, nested } = splitMessages(words, shell);
  return plain.some((word) => MENTION.test(word)) || nested.some((text) => changesCloudflareEnv(text, shell, true));
}

export function changesCloudflareEnv(command, shell = "bash", inMessage = false) {
  if (!MENTION.test(command)) return false;
  const folded = foldContinuations(command, shell);
  return heredocMentions(folded, shell, inMessage) || splitSegments(command, shell).some((segment) => mentionsInSegment(segment, shell));
}
