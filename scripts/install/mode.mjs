// The mode question (AGENTS.md, Modes; docs/adr/0007-modes.md): the machine default on a global
// run, the project's own mode on a project run, asked while its file is missing or names no mode.
// Without an answer nothing is written, which leaves startup in force.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_MODE,
  MACHINE_MODES,
  MODES,
  findProjectDir,
  hasOrigin,
  isGitRepo,
  machineModeFile,
  projectModeFile,
  readCommittedMode,
  readMachineMode,
  readModeFile,
  trunkOf,
} from "../../.agents/hooks/mode.mjs";
import { readJson, writeJson } from "./json.mjs";
import { askChoice, canPrompt } from "./prompts.mjs";

const PROJECT_SUMMARY = "poc: a throwaway with no real users or data, commits on trunk allowed; startup: real users, the standards as written; enterprise: regulated or multi-team, stricter";
const MACHINE_SUMMARY = "startup: the standards as written; enterprise: stricter. poc is only ever set per project";

export function setMachineMode(home, flags) {
  return setMode(machineModeFile(home), flags, {
    question: `Default mode for projects that set none (${MACHINE_SUMMARY})?`,
    choices: MACHINE_MODES,
    read: readMachineMode,
    fallback: DEFAULT_MODE,
    applies: DEFAULT_MODE,
    label: "this machine's default mode",
  });
}

// The question's default is the machine's, so a team that installs into many projects answers
// with Enter. The guard reads the file at the repository's root as committed on trunk, so a
// target inside a repository gets the file at its root.
export async function setProjectMode(projectDir, home, flags) {
  const root = findProjectDir(projectDir, home);
  const inRepo = Boolean(root && isGitRepo(root));
  if (inRepo && resolve(root) !== resolve(projectDir)) console.log(`${projectDir} is inside the repository at ${root}: its mode lives at the root.`);
  const file = projectModeFile(inRepo ? root : projectDir);
  // What the resolver applies without a valid project file: the machine's default, else startup.
  const machine = readMachineMode(machineModeFile(home))?.mode ?? DEFAULT_MODE;
  const mode = await setMode(file, flags, {
    question: `Mode for this project (${PROJECT_SUMMARY})?`,
    choices: MODES,
    read: readModeFile,
    fallback: machine,
    applies: machine,
    label: "the project's mode",
  });
  if (inRepo) remindToLand(root, file);
  return mode;
}

// The guard and the nudge read trunk's copy, so a working-tree file that differs from it does
// nothing yet: said on every run until it lands, not only the run that wrote it.
function remindToLand(root, file) {
  const working = readModeFile(file)?.mode;
  if (!working || readCommittedMode(root)?.mode === working) return;
  const trunk = trunkOf(root);
  const how = hasOrigin(root, trunk)
    ? `merge it into origin's ${trunk} through a PR, or commit and push it there yourself, then fetch`
    : `commit it on ${trunk}`;
  console.log(`${file} says ${working}, but ${trunk}'s copy does not: ${how}. Until then, the mode on ${trunk} applies.`);
}

// Returns the mode written, or null when the file was left as it was.
async function setMode(file, flags, { question, choices, read, fallback, applies, label }) {
  const current = read(file);
  if (current?.invalid) console.log(`${file} holds ${current.invalid}, not a mode it can set, so ${applies} applies until it is fixed.`);
  const mode = flags.mode ?? (await ask(current, flags, question, choices, fallback));
  // Enter on a file that sets only autonomy keeps the mode with the machine rather than pinning it.
  if (!flags.mode && current && !current.invalid && current.mode === undefined && mode === fallback) return null;
  if (!mode) {
    if (!current) console.log(`No file sets ${label}, so ${applies} applies; --mode <${choices.join("|")}> sets it.`);
    return null;
  }
  if (current?.mode === mode) return null;
  mkdirSync(dirname(file), { recursive: true });
  const kept = otherKeys(file);
  writeJson(file, { ...kept, mode });
  if (current?.invalid && kept.autonomy !== undefined) console.log(`${file} kept autonomy ${JSON.stringify(kept.autonomy)}, which the broken mode had switched off: it applies once the file lands on trunk.`);
  console.log(`Set ${label} to ${mode} in ${file}.`);
  return mode;
}

// The file's other keys (merge autonomy), kept when the mode changes; none when it doesn't parse.
function otherKeys(file) {
  try {
    const value = readJson(file);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

// A file that names a mode, or sets only autonomy (which leaves the mode to the machine), is kept
// unless --ask, whose Enter keeps it too; a missing or broken one is asked about.
function ask(current, flags, question, choices, fallback) {
  if (flags.yes || flags.noOptional || !canPrompt()) return null;
  if (current && !current.invalid && !flags.ask) return null;
  return askChoice(question, choices, current?.mode ?? fallback);
}
