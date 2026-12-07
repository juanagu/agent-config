// The project's mode (AGENTS.md, Modes): poc, startup or enterprise. A project declares it in a
// committed .agents/mode.json, a machine in ~/.config/agent-config/mode.json; with neither, or with
// a value that is not a mode, it is startup, so a missing or broken file never relaxes a rule.
// Shared by the git guard, the session-start mode nudge and the installer.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MODES = ["poc", "startup", "enterprise"];
export const DEFAULT_MODE = "startup";
export const PROJECT_MODE_FILE = join(".agents", "mode.json");

export const projectModeFile = (projectDir) => join(projectDir, PROJECT_MODE_FILE);
export const machineModeFile = (home) => join(home, ".config", "agent-config", "mode.json");

// null when the file is missing; { mode } when it names a mode; { invalid } with what it holds
// otherwise (a file that does not parse included), so the caller can say so.
export function readModeFile(file) {
  let text;
  try {
    text = readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (error) {
    return error?.code === "ENOENT" ? null : { invalid: `unreadable (${error?.code ?? "error"})` };
  }
  let value;
  try {
    value = JSON.parse(text)?.mode;
  } catch {
    return { invalid: "not valid JSON" };
  }
  return MODES.includes(value) ? { mode: value } : { invalid: JSON.stringify(value ?? null) };
}

// { mode, file, invalid }: `file` is where the mode came from (null for the default), `invalid`
// what a file held instead of a mode. A project file, valid or not, decides for its project: a
// broken one falls back to startup, never to the machine's default.
export function resolveMode({ projectDir = null, home }) {
  for (const file of [projectDir && projectModeFile(projectDir), machineModeFile(home)]) {
    if (!file) continue;
    const found = readModeFile(file);
    if (!found) continue;
    if (found.mode) return { mode: found.mode, file, invalid: null };
    return { mode: DEFAULT_MODE, file, invalid: found.invalid };
  }
  return { mode: DEFAULT_MODE, file: null, invalid: null };
}

// The nearest directory at or above `start` that holds .agents/mode.json, stopping at the
// repository's root (a .git file or folder) so a parent project's mode never leaks in.
export function findProjectDir(start) {
  let dir = start;
  for (;;) {
    if (existsSync(projectModeFile(dir))) return dir;
    if (existsSync(join(dir, ".git"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
