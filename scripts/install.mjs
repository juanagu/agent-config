#!/usr/bin/env node
// Installs agent-config two ways. --global: the tools' user folders link into this clone
// (one copy of the config, edited in place).
// --project: the drop-in files are copied into a project for its whole team. Re-running
// either is safe; `node scripts/install.mjs --help` lists the options.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELP, parseArgs } from "./install/args.mjs";
import { scrubGitLocalEnv } from "./install/git-env.mjs";
import { resolvePinnedRef } from "./install/bootstrap.mjs";
import { gitPull, offDefaultBranchWarning, runNode } from "./install/env.mjs";
import { checkGitIdentity } from "./install/git-identity.mjs";
import { installGlobal } from "./install/global.mjs";
import { modeHome } from "../.agents/hooks/mode.mjs";
import { setMachineMode } from "./install/mode.mjs";
import { answersFile, createPrompter } from "./install/prompts.mjs";
import { installProject } from "./install/project.mjs";
import { isRealHome } from "./install/paths.mjs";
import { hasHook, readSettings, RETIRED_RTK_NEEDLE } from "./install/settings.mjs";
import { skillLocks, thirdPartySkills } from "./install/skills.mjs";
import { globalTargets, TOOLS } from "./install/targets.mjs";

const self = fileURLToPath(import.meta.url);
const repoDir = dirname(dirname(self));

scrubGitLocalEnv();

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  if (flags.update) return updateThenRerun(flags);
  if (flags.project !== null) return installProject(repoDir, flags);
  return installEverywhere(flags);
}

const pinnedRef = (home) => resolvePinnedRef(repoDir, home);

// The pull may change this very code, so the pulled installer runs in a fresh process.
function updateThenRerun(flags) {
  gitPull(repoDir, pinnedRef(flags.home ?? homedir()));
  return runNode(self, process.argv.slice(2).filter((arg) => arg !== "--update"));
}

async function installEverywhere(flags) {
  const home = flags.home ?? homedir();
  const prompter = createPrompter({ file: answersFile(home), ...flags });
  // Saved after every tool: an interrupted run keeps the answers and the hashes of what it wrote.
  for (const tool of flags.tools) {
    await installGlobal(tool, repoDir, home, prompter, flags);
    prompter.save();
  }
  // The file the guard and the mode nudge read, which an override of their home moves.
  await setMachineMode(flags.home ?? modeHome(), flags);
  const identityWarning = checkGitIdentity(home);
  prompter.save();
  // Last, whatever the outcome: a warning printed earlier is easily lost above the installer's output.
  const warnings = [identityWarning, warnAboutThirdPartySkills(home), warnAboutRtkHook(home, flags.tools), offDefaultBranchWarning(repoDir, pinnedRef(home))].filter(Boolean);
  console.log("Start a new session in each tool to pick up the config.");
  for (const warning of warnings) console.warn(warning);
  return 0;
}

// Every tool's folder is searched, whatever --tool says: the CLI's lock is the only record of what it installed, and it
// is named for deletion too, since `npx skills update` reinstalls everything it lists over the links made here.
function warnAboutThirdPartySkills(home) {
  const locks = skillLocks(home, isRealHome(home) ? process.env.XDG_STATE_HOME : undefined);
  if (!locks.length) return null;
  const names = locks.flatMap((lock) => lock.names);
  const dirs = [...TOOLS.map((tool) => globalTargets(tool, home).skillsDir), join(home, ".agents", "skills")];
  const folders = thirdPartySkills(names, dirs);
  const toDelete = [...folders, ...locks.map(({ file }) => file)];
  return `The skills CLI installed third-party skills here (${[...new Set(names)].join(", ")}), and this config uses none (ADR 0013). Delete what is left of them, so none loads and "npx skills update" cannot bring them back:\n${toDelete.map((path) => `  ${path}`).join("\n")}`;
}

// The installer used to add this hook, and the entry may by now be the user's own choice, so it is named rather than removed.
function warnAboutRtkHook(home, tools) {
  if (!tools.includes("claude")) return null;
  const { path, settings } = readSettings(globalTargets("claude", home).dir);
  if (!hasHook(settings, RETIRED_RTK_NEEDLE)) return null;
  return `${path} still runs the rtk hook on every shell call, and this config no longer uses it. Delete the PreToolUse entry whose command is "rtk hook claude"; while it is there and rtk is not installed, each call reports an error.`;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error.message);
    process.exit(1);
  },
);
