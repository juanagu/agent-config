// Which program a command runs once the shell's keywords and the wrappers in front of it are skipped
// (`then sudo -u me git push`), and the command lines it runs in turn (`bash -c "…"`, `eval …`). Nothing here knows git.

const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "coproc", "return", "rtk"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
// What may stand left of a PowerShell `=`: `$x`, `$r[0]`, `$a, $b`, `[string] $x`.
const POWERSHELL_TARGET = /^(?:\[[^\]]*\]|(?:\[[^\]]*\])*\$[^\s=]+|,)$/;
const POWERSHELL_TYPE = /^\[[^\]]*\]$/;
const POWERSHELL_ASSIGNMENT = /^(?:\[[^\]]*\])*\$[^\s=]+?=/;

// Programs that run the command in their arguments: the options that take the next word, how many words of their own
// come before the command, and which options name the folder it runs in or hold it as one string.
const wrapper = (values = "", { own = 0, folder = [], script = [] } = {}) => ({ values: new Set([...values.split(" ").filter(Boolean), ...folder, ...script]), own, folder, script });
const WRAPPERS = new Map([
  ["sudo", wrapper("-u -g -h -p -C -T -r -t -R -U --user --group --host --prompt --chroot", { folder: ["-D", "--chdir"] })],
  ["doas", wrapper("-u -C")],
  ["env", wrapper("-u -P --unset", { folder: ["-C", "--chdir"], script: ["-S", "--split-string"] })],
  ["time", wrapper("-f -o --format --output")],
  ["timeout", wrapper("-k -s --kill-after --signal", { own: 1 })],
  ["gtimeout", wrapper("-k -s --kill-after --signal", { own: 1 })],
  ["flock", wrapper("-w -E --timeout --conflict-exit-code", { own: 1, script: ["-c", "--command"] })],
  ["nice", wrapper("-n --adjustment")],
  ["ionice", wrapper("-c -n -p --class --classdata")],
  ["stdbuf", wrapper("-i -o -e --input --output --error")],
  ["xargs", wrapper("-I -J -n -P -L -d -a -s -E -R -S --max-args --max-procs --delimiter --arg-file")],
  ["caffeinate", wrapper("-t -w")],
  ["watch", wrapper("-n --interval")],
  ["exec", wrapper("-a")],
  ["command", wrapper()],
  ["builtin", wrapper()],
  ["nohup", wrapper()],
  ["setsid", wrapper()],
  ["chronic", wrapper()],
]);

// The program's own name: no folder, no Windows suffix, and in lower case, since macOS and Windows run `GIT` too.
export const programName = (word) => (word ?? "").replace(/^.*[\\/]/s, "").replace(/\.(?:exe|cmd)$/i, "").toLowerCase();

// The option of a word that takes a value, and the value when it is attached (`--chdir=x`, `-Cx`): in a short cluster
// the first letter that takes one has the rest of the word, or the next word when it is last (`-iu me`).
function valueOption(word, values) {
  if (word.startsWith("--")) {
    const [flag, ...inline] = word.split("=");
    if (!inline.length && !values.has(flag)) return { flag, attached: "" };
    return { flag, attached: inline.length ? inline.join("=") : null };
  }
  const at = [...word.slice(1)].findIndex((letter) => values.has(`-${letter}`));
  return at < 0 ? null : { flag: `-${word[at + 1]}`, attached: word.slice(at + 2) || null };
}

// What xargs adds from its input stands as one argument nobody can read from the line.
export const FROM_INPUT = "{}";

// The options of the wrapper at `start`, by flag, and the index of the command after them.
function readWrapper(words, start, { values, own }) {
  const options = [];
  let left = own;
  let i = start + 1;
  for (; i < words.length; i++) {
    const word = words[i];
    const option = word.startsWith("-") ? valueOption(word, values) : null;
    if (option) options.push({ flag: option.flag, value: option.attached ?? words[++i] ?? "" });
    else if (!word.startsWith("-") && !ASSIGNMENT.test(word) && left-- <= 0) break;
  }
  return { options, next: i };
}

// xargs puts its input where its placeholder is (`-I %`), or at the end.
function placeInput(words, options) {
  const placing = options.find(({ flag }) => ["-I", "-J", "--replace"].includes(flag));
  if (placing) return words.map((word) => (word === (placing.value || FROM_INPUT) ? FROM_INPUT : word));
  return words.length ? [...words, FROM_INPUT] : words;
}

// `$out = git push` and `$out=git push`: PowerShell runs what is right of the `=`.
function skipPowershellAssignment(words) {
  const equals = words.findIndex((word) => /^[-+*/]?=$/.test(word));
  if (equals > 0 && words.slice(0, equals).every((word) => POWERSHELL_TARGET.test(word))) return words.slice(equals + 1);
  const [first, ...more] = POWERSHELL_TYPE.test(words[0] ?? "") ? words.slice(1) : words;
  const rest = (first ?? "").replace(POWERSHELL_ASSIGNMENT, "");
  return rest === (first ?? "") ? words : [rest, ...more].filter(Boolean);
}

// These run the command in the shell itself, so a `cd` behind one lasts; behind any other wrapper it does not.
const IN_SHELL = new Set(["command", "builtin", "time"]);

// A command from the program it really runs on: its `words`, whether another process runs it (`apart`), the `folders` its wrappers move to first (`env -C x`), and the
// `script` one of them holds as a string (`flock f -c "…"`).
export function readRun(allWords, shell = "bash") {
  let words = shell === "powershell" ? skipPowershellAssignment(allWords) : allWords;
  const folders = [];
  let apart = false;
  while (words.length) {
    const name = programName(words[0]);
    const wrapping = WRAPPERS.get(name);
    apart ||= name === "coproc" || Boolean(wrapping && !IN_SHELL.has(name));
    if (KEYWORDS.has(words[0]) || ASSIGNMENT.test(words[0])) words = words.slice(1);
    else if (words[0] === "function") words = words.slice(2);
    else if (wrapping) {
      const { options, next } = readWrapper(words, 0, wrapping);
      const rest = words.slice(next);
      folders.push(...options.filter(({ flag }) => wrapping.folder.includes(flag)).map(({ value }) => value));
      const script = options.find(({ flag }) => wrapping.script.includes(flag));
      if (script) return { words: [], folders, apart, script: [script.value, ...rest].join(" ") };
      words = name === "xargs" ? placeInput(rest, options) : rest;
    } else break;
  }
  return { words, folders, apart, script: null };
}

const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const EVALS = new Set(["eval", "iex", "invoke-expression"]);
// `-o pipefail`, also at the end of a cluster (`-euo pipefail`).
const SHELL_VALUE_FLAG = /^(?:[-+][a-zA-Z]*[oO][a-zA-Z]*|--rcfile|--init-file)$/;

// `bash -lc "…"`; without a command or a script file, a shell runs its input.
function posixScripts(args, stdin) {
  let hasCommand = false;
  let readsInput = false;
  for (let i = 0; i < args.length; i++) {
    if (/^[-+]/.test(args[i])) {
      hasCommand ||= /^-[a-zA-Z]*c/.test(args[i]);
      readsInput ||= /^-[a-zA-Z]*s/.test(args[i]);
      if (SHELL_VALUE_FLAG.test(args[i])) i++;
    } else return hasCommand ? [args[i]] : readsInput ? stdin : [];
  }
  return hasCommand ? [] : stdin;
}

const POWERSHELL_COMMAND = /^[-/]c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i;

// `-Command` takes the rest of the line; Windows PowerShell takes a bare command the same way.
function powershellScripts(name, args) {
  const flag = args.findIndex((arg) => POWERSHELL_COMMAND.test(arg));
  if (flag >= 0) return [args.slice(flag + 1).join(" ")];
  return name === "powershell" && args[0] && !args[0].startsWith("-") ? [args.join(" ")] : [];
}

// The command lines a command runs through a shell or `eval`, each with the shell that reads it. `eval` runs its own in
// this shell (`stays`), so a `cd` in it lasts.
export function shellScripts({ words, script }, stdin, shell) {
  if (script !== null) return [{ text: script, shell: "bash" }];
  const name = programName(words[0]);
  const args = words.slice(1);
  if (EVALS.has(name)) return [{ text: args.join(" "), shell, stays: true }];
  if (POSIX_SHELLS.has(name)) return posixScripts(args, stdin).map((text) => ({ text, shell: "bash" }));
  if (POWERSHELLS.has(name)) return powershellScripts(name, args).map((text) => ({ text, shell: "powershell" }));
  const run = name === "cmd" ? args.findIndex((arg) => /^\/{1,2}[ck]$/i.test(arg)) : -1;
  return run < 0 ? [] : [{ text: args.slice(run + 1).join(" "), shell: "bash" }];
}
