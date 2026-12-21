// What the git rules need of a shell besides its words: native paths, the folder a command line is in as it
// moves, and reading flags. Nothing here knows git.
import { homedir } from "node:os";
import path from "node:path";

export { holdsEscape, holdsUndecoded } from "./shell-words.mjs";

const CD_COMMANDS = new Set(["cd", "pushd", "Push-Location", "Set-Location", "sl", "chdir"]);
const PUSH_COMMANDS = new Set(["pushd", "Push-Location"]);
const POP_COMMANDS = new Set(["popd", "Pop-Location"]);

// Git Bash and WSL write C:\x as /c/x or /mnt/c/x; path.resolve would turn those into C:\c\x.
export function toNativePath(p) {
  const expanded = p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()).replace(/^(?:\$PWD|\$\{PWD\})(?=\/|$)/, ".");
  if (process.platform !== "win32") return expanded;
  const posixDrive = expanded.match(/^\/(?:mnt\/)?([A-Za-z])(\/.*)?$/);
  return posixDrive ? `${posixDrive[1].toUpperCase()}:${posixDrive[2] ?? "/"}` : expanded;
}

export function positionals(rest) {
  return rest.filter((a) => !a.startsWith("-") || a === "-");
}

// A short flag may sit in a cluster (-am, -uf); one that takes a value may also end the cluster with it attached (-mwip).
export function hasShortFlag(rest, letter, takesValue = false) {
  const pattern = new RegExp(`^-[a-zA-Z]*${letter}${takesValue ? "" : "[a-zA-Z]*$"}`);
  return rest.some((a) => pattern.test(a));
}

export function newDirectoryState(cwd) {
  return { current: toNativePath(cwd), previous: null, stack: [] };
}

// Follows cd, pushd/popd and their PowerShell forms (`Set-Location -Path x`, `Push-Location -LiteralPath x`,
// `Pop-Location`), `cd -` and a bare `cd`, so a later git in the same command is checked where it runs.
// Returns true when the segment was a directory change.
export function moveDirectory(dirs, toks) {
  const [cmd, ...args] = toks;
  const enter = (target) => {
    dirs.previous = dirs.current;
    dirs.current = target;
    return true;
  };
  if (POP_COMMANDS.has(cmd)) return enter(dirs.stack.pop() ?? dirs.current);
  if (!CD_COMMANDS.has(cmd)) return false;
  const arg = args.find((t) => !t.startsWith("-") || t === "-");
  if (PUSH_COMMANDS.has(cmd) && arg === undefined) {
    // Bash's pushd swaps the top two; PowerShell's Push-Location pushes the current location and stays.
    if (cmd === "Push-Location") {
      dirs.stack.push(dirs.current);
      return true;
    }
    const top = dirs.stack.pop() ?? dirs.current;
    dirs.stack.push(dirs.current);
    return enter(top);
  }
  if (PUSH_COMMANDS.has(cmd)) dirs.stack.push(dirs.current);
  if (arg === "-") return enter(dirs.previous ?? dirs.current);
  return enter(arg === undefined ? homedir() : path.resolve(dirs.current, toNativePath(arg)));
}

const copyOf = ({ current, previous, stack }) => ({ current, previous, stack: [...stack] });

// Undoes the directory changes that end with a subshell: a bash `( … )`, and the list a single `&` sends to the
// background (`cd app && npm run dev & git push`). Returns the function to call with what ended each command
// (commands.mjs). A PowerShell group or job changes nothing here: its `( … )` runs in the same session.
export function followScopes(dirs, shell) {
  if (shell === "powershell") return () => {};
  const open = [];
  let listStart = copyOf(dirs);
  return (endedBy) => {
    if (endedBy === "(") {
      open.push({ dirs: copyOf(dirs), listStart });
      listStart = copyOf(dirs);
    } else if (endedBy === ")" && open.length) {
      const outer = open.pop();
      Object.assign(dirs, outer.dirs);
      listStart = outer.listStart;
    } else if (endedBy === "&") Object.assign(dirs, copyOf(listStart));
    else if (endedBy === ";") listStart = copyOf(dirs);
  };
}
