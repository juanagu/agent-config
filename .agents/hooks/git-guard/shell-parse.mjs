// What the git rules need of a shell besides its words: native paths, the folder a command line is in as it
// moves, and reading flags. Nothing here knows git.
import { existsSync } from "node:fs";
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

// A folder only the shell can resolve (`$REPO`, `$(dirname "$0")/..`). Every relative step from it stays unknown.
const UNKNOWN_FOLDER = path.resolve("/", "$unknown");
export const isUnknownFolder = (dir) => dir === UNKNOWN_FOLDER;

export function stepInto(dir, target) {
  const native = toNativePath(target);
  if (isUnknownFolder(dir) && !path.isAbsolute(native)) return dir;
  // A route folder may really be called `$id`. Asked of the path as written, since resolving it drops `$REPO/..`.
  const written = path.isAbsolute(native) ? native : `${dir}/${native}`;
  return /[$`]/.test(native) && !existsSync(written) ? UNKNOWN_FOLDER : path.resolve(dir, native);
}

// Follows cd, pushd/popd and their PowerShell forms (`Set-Location -Path x`, `Push-Location -LiteralPath x`,
// `Pop-Location`), `cd -` and a bare `cd`, so a later git in the same command is checked where it runs.
// Returns the new state, or null when the command is no directory change.
export function moveDirectory(from, toks) {
  const dirs = { ...from, stack: [...from.stack] };
  const [cmd, ...args] = toks;
  const enter = (target) => {
    dirs.previous = dirs.current;
    dirs.current = target;
    return dirs;
  };
  if (POP_COMMANDS.has(cmd)) return enter(dirs.stack.pop() ?? dirs.current);
  if (!CD_COMMANDS.has(cmd)) return null;
  const arg = args.find((t) => !t.startsWith("-") || t === "-");
  if (PUSH_COMMANDS.has(cmd) && arg === undefined) {
    // Bash's pushd swaps the top two; PowerShell's Push-Location pushes the current location and stays.
    if (cmd === "Push-Location") {
      dirs.stack.push(dirs.current);
      return dirs;
    }
    const top = dirs.stack.pop() ?? dirs.current;
    dirs.stack.push(dirs.current);
    return enter(top);
  }
  if (PUSH_COMMANDS.has(cmd)) dirs.stack.push(dirs.current);
  if (arg === "-") return enter(dirs.previous ?? dirs.current);
  return enter(arg === undefined ? homedir() : stepInto(dirs.current, arg));
}
