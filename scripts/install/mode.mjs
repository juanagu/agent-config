// The mode question (AGENTS.md, Modes). A global run sets the machine's default, a project run the
// project's own mode; each asks only while its file is missing (or under --ask), so an update
// from a version without modes asks once. --mode answers without asking; --yes, --no-optional and
// a run without a terminal write nothing, which leaves startup, the strict default, in force.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEFAULT_MODE, MODES, PROJECT_MODE_FILE, findProjectDir, isGitRepo, machineModeFile, projectModeFile, readModeFile } from "../../.agents/hooks/mode.mjs";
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
// with Enter. The guard reads the file at the repository's root as committed on trunk, so the
// run says so, and warns when the target is a folder inside a repository.
export async function setProjectMode(projectDir, home, flags) {
  const root = findProjectDir(projectDir);
  if (root && isGitRepo(root) && resolve(root) !== resolve(projectDir)) {
    console.warn(`Warning: ${projectDir} is inside the repository at ${root}, and the mode is read from ${projectModeFile(root)} only.`);
  }
  const mode = await setMode(projectModeFile(projectDir), flags, {
    question: `Mode for this project (${SUMMARY})?`,
    fallback: readModeFile(machineModeFile(home))?.mode ?? DEFAULT_MODE,
    label: "the project's mode",
  });
  if (mode) console.log(`Commit ${PROJECT_MODE_FILE} to trunk, through a PR or by hand: the git guard and the mode nudge read the copy there, so the mode takes effect once it lands.`);
  return mode;
}

// Returns the mode written, or null when the file was left as it was.
async function setMode(file, flags, { question, fallback, label }) {
  const mode = flags.mode ?? (await ask(file, flags, question, fallback));
  if (!mode || !MODES.includes(mode)) {
    if (!existsSync(file)) console.log(`No file sets ${label}, so ${DEFAULT_MODE} applies; --mode <${MODES.join("|")}> sets it.`);
    return null;
  }
  if (readModeFile(file)?.mode === mode) return null;
  mkdirSync(dirname(file), { recursive: true });
  writeJson(file, { mode });
  console.log(`Set ${label} to ${mode} in ${file}.`);
  return mode;
}

function ask(file, flags, question, fallback) {
  if (flags.yes || flags.noOptional || !canPrompt()) return null;
  if (existsSync(file) && !flags.ask) return null;
  return askChoice(question, MODES, fallback);
}
