// The mode question (AGENTS.md, Modes). A global run sets the machine's default, a project run the
// project's own mode; each asks only while its file is missing or names no mode (or under --ask),
// so an update from a version without modes asks once. --mode answers without asking; --yes,
// --no-optional and a run without a terminal write nothing, which leaves startup, the strict
// default, in force.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEFAULT_MODE, MODES, findProjectDir, isGitRepo, machineModeFile, projectModeFile, readModeFile } from "../../.agents/hooks/mode.mjs";
import { writeJson } from "./json.mjs";
import { askChoice, canPrompt } from "./prompts.mjs";

const SUMMARY = "poc: a throwaway with no real users or data, commits on trunk allowed; startup: real users, the standards as written; enterprise: regulated or multi-team, stricter";

export function setMachineMode(home, flags) {
  return setMode(machineModeFile(home), flags, {
    question: `Default mode for projects that set none (${SUMMARY}). poc here relaxes every such project.`,
    fallback: DEFAULT_MODE,
    label: "this machine's default mode",
  });
}

// The question's default is the machine's, so a team that installs into many projects answers
// with Enter. The guard reads the file at the repository's root as committed on trunk, so a
// target inside a repository gets the file at its root, and the run says to commit it.
export async function setProjectMode(projectDir, home, flags) {
  const root = findProjectDir(projectDir);
  const inRepo = root && isGitRepo(root);
  if (inRepo && resolve(root) !== resolve(projectDir)) console.log(`${projectDir} is inside the repository at ${root}: its mode lives at the root.`);
  const file = projectModeFile(inRepo ? root : projectDir);
  const mode = await setMode(file, flags, {
    question: `Mode for this project (${SUMMARY})?`,
    fallback: readModeFile(machineModeFile(home))?.mode ?? DEFAULT_MODE,
    label: "the project's mode",
  });
  if (mode) console.log(`Commit ${file} to trunk, through a PR or by hand: the git guard and the mode nudge read the copy there, so the mode takes effect once it lands.`);
  return mode;
}

// Returns the mode written, or null when the file was left as it was.
async function setMode(file, flags, { question, fallback, label }) {
  const current = readModeFile(file);
  if (current?.invalid) console.log(`${file} holds ${current.invalid}, not a mode, so ${DEFAULT_MODE} applies until it is fixed.`);
  const mode = flags.mode ?? (await ask(current, flags, question, fallback));
  if (!mode) {
    if (!current) console.log(`No file sets ${label}, so ${DEFAULT_MODE} applies; --mode <${MODES.join("|")}> sets it.`);
    return null;
  }
  if (current?.mode === mode) return null;
  mkdirSync(dirname(file), { recursive: true });
  writeJson(file, { mode });
  console.log(`Set ${label} to ${mode} in ${file}.`);
  return mode;
}

// A file that names a mode is kept unless --ask; a missing or broken one is asked about.
function ask(current, flags, question, fallback) {
  if (flags.yes || flags.noOptional || !canPrompt()) return null;
  if (current?.mode && !flags.ask) return null;
  return askChoice(question, MODES, fallback);
}
