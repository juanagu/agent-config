// Which program a command runs once the shell's keywords and the wrappers in front of it are skipped
// (`then sudo -u me git push`), and the command lines it runs in turn (`bash -c "…"`, `eval …`). Nothing here knows git.

const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "coproc", "return", "rtk"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const POWERSHELL_VARIABLE = /^(?:\[[^\]]+\])?\$[\w:{}.]+$/;
const POWERSHELL_ASSIGNMENT = /^(?:\[[^\]]+\])?\$[\w:{}.]+\+?=/;

// Programs that run the command in their arguments: the options that take the next word, and how many words of
// their own come before the command.
const wrapper = (values = "", own = 0) => ({ values: new Set(values.split(" ").filter(Boolean)), own });
const WRAPPERS = new Map([
  ["sudo", wrapper("-u -g -h -p -C -T -r -t -D -R -U --user --group --host --prompt --chdir --chroot")],
  ["doas", wrapper("-u -C")],
  ["env", wrapper("-u -C -P --unset --chdir")],
  ["time", wrapper("-f -o --format --output")],
  ["timeout", wrapper("-k -s --kill-after --signal", 1)],
  ["gtimeout", wrapper("-k -s --kill-after --signal", 1)],
  ["flock", wrapper("-w -E --timeout --conflict-exit-code", 1)],
  ["nice", wrapper("-n --adjustment")],
  ["ionice", wrapper("-c -n -p --class --classdata")],
  ["stdbuf", wrapper("-i -o -e --input --output --error")],
  ["xargs", wrapper("-I -J -n -P -L -d -a -s -E -R -S --max-args --max-procs --max-lines --delimiter --arg-file --replace")],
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

function afterWrapper(words, start, { values, own }) {
  let i = start + 1;
  let left = own;
  for (; i < words.length; i++) {
    if (values.has(words[i])) i++;
    else if (words[i].startsWith("-") || ASSIGNMENT.test(words[i])) continue;
    else if (left-- <= 0) break;
  }
  return i;
}

// What xargs adds from its input stands as one argument nobody can read from the line.
const FROM_INPUT = "{}";
const placesInput = (words) => words.some((word) => /^(?:-I|-J|--replace)/.test(word));

// `$out = git push` and `$out=git push`: PowerShell runs what is right of the `=`.
function skipPowershellAssignment(words) {
  if (POWERSHELL_VARIABLE.test(words[0] ?? "") && /^\+?=$/.test(words[1] ?? "")) return words.slice(2);
  const rest = (words[0] ?? "").replace(POWERSHELL_ASSIGNMENT, "");
  return rest === words[0] ? words : [rest, ...words.slice(1)].filter(Boolean);
}

// The words of a command from the program it really runs on.
export function runWords(allWords, shell = "bash") {
  const words = shell === "powershell" ? skipPowershellAssignment(allWords) : allWords;
  let i = 0;
  let fromInput = false;
  while (i < words.length) {
    const wrapping = WRAPPERS.get(programName(words[i]));
    if (KEYWORDS.has(words[i]) || ASSIGNMENT.test(words[i])) i++;
    else if (words[i] === "function") i += 2;
    else if (wrapping) {
      const next = afterWrapper(words, i, wrapping);
      if (programName(words[i]) === "xargs") fromInput = !placesInput(words.slice(i, next));
      i = next;
    } else break;
  }
  const run = words.slice(i);
  return fromInput && run.length ? [...run, FROM_INPUT] : run;
}

const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const EVALS = new Set(["eval", "iex", "invoke-expression"]);
const SHELL_VALUE_FLAGS = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);

// `bash -lc "…"`; without a command or a script file, a shell runs its input.
function posixScripts(args, stdin) {
  let hasCommand = false;
  let readsInput = false;
  for (let i = 0; i < args.length; i++) {
    if (SHELL_VALUE_FLAGS.has(args[i])) i++;
    else if (/^[-+]/.test(args[i])) {
      hasCommand ||= /^-[a-zA-Z]*c/.test(args[i]);
      readsInput ||= /^-[a-zA-Z]*s/.test(args[i]);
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

// The command lines a command runs through a shell or `eval`, each with the shell that reads it.
export function shellScripts(words, stdin, shell) {
  const name = programName(words[0]);
  const args = words.slice(1);
  if (EVALS.has(name)) return [{ text: args.join(" "), shell }];
  if (POSIX_SHELLS.has(name)) return posixScripts(args, stdin).map((text) => ({ text, shell: "bash" }));
  if (POWERSHELLS.has(name)) return powershellScripts(name, args).map((text) => ({ text, shell: "powershell" }));
  const run = name === "cmd" ? args.findIndex((arg) => /^\/[ck]$/i.test(arg)) : -1;
  return run < 0 ? [] : [{ text: args.slice(run + 1).join(" "), shell: "bash" }];
}
