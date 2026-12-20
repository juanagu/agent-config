#!/usr/bin/env node
// Installs agent-config two ways. --global: the tools' user folders link into this clone
// (one copy of the config, edited in place) and the third-party skills are installed.
// --project: the drop-in files are copied into a project for its whole team. Re-running
// either is safe; `node scripts/install.mjs --help` lists the options.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELP, parseArgs } from "./install/args.mjs";
import { scrubGitLocalEnv } from "./install/git-env.mjs";
import { pinnedRefOf } from "./install/bootstrap.mjs";
import { gitPull, hasCommand, offDefaultBranchWarning, runNode } from "./install/env.mjs";
import { checkGitIdentity } from "./install/git-identity.mjs";
import { installGlobal } from "./install/global.mjs";
import { modeHome } from "../.agents/hooks/mode.mjs";
import { setMachineMode } from "./install/mode.mjs";
import { answersFile, createPrompter, savedPinnedRef } from "./install/prompts.mjs";
import { installProject } from "./install/project.mjs";
import { isRealHome } from "./install/paths.mjs";
import { installSkill, linkInstalledSkills, readSkillList } from "./install/skills.mjs";
import { globalTargets } from "./install/targets.mjs";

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

// The ref the bootstrapper was told (--repo url#ref) wins, then the one it saved on an earlier
// run, then the one package.json pins.
const pinnedRef = (home) => process.env.AGENT_CONFIG_REF || savedPinnedRef(answersFile(home)) || pinnedRefOf(repoDir);

// The pull may change this very code, so the pulled installer runs in a fresh process.
function updateThenRerun(flags) {
  gitPull(repoDir, pinnedRef(flags.home ?? homedir()));
  return runNode(self, process.argv.slice(2).filter((arg) => arg !== "--update"));
}

async function installEverywhere(flags) {
  const home = flags.home ?? homedir();
  const prompter = createPrompter({ file: answersFile(home), ...flags });
  if (process.env.AGENT_CONFIG_REF) prompter.rememberPinnedRef(process.env.AGENT_CONFIG_REF);
  const installed = {};
  // Saved after every tool: an interrupted run keeps the answers and the hashes of what it wrote.
  for (const tool of flags.tools) {
    installed[tool] = await installGlobal(tool, repoDir, home, prompter, flags);
    prompter.save();
  }
  // The file the guard and the mode nudge read, which an override of their home moves.
  await setMachineMode(flags.home ?? modeHome(), flags);
  const failed = flags.skipSkills ? [] : await installSkills(prompter, home, installed);
  const identityWarning = checkGitIdentity(home);
  prompter.save();
  // Last, whatever the outcome: a warning printed earlier is easily lost above the installer's output.
  const warnings = [identityWarning, offDefaultBranchWarning(repoDir, pinnedRef(home))].filter(Boolean);
  if (failed.length) {
    console.error(`Failed to install: ${failed.join(", ")}`);
    for (const warning of warnings) console.warn(warning);
    return 1;
  }
  console.log("Start a new session in each tool to pick up the config.");
  for (const warning of warnings) console.warn(warning);
  return 0;
}

// `npx skills` installs into the real ~/.claude/skills; every other tool links to what landed
// there. An optional skill already in place is reinstalled without asking, like the ones in
// skills.txt, so a run after --yes does not ask about what it installed.
async function installSkills(prompter, home, installed) {
  if (!hasCommand("npx")) {
    console.log("npx not found: skipped the skills in skills.txt. Install npm and re-run.");
    return [];
  }
  if (!isRealHome(home)) {
    console.log("--home is set: skipped the third-party skills, which npx installs under the real home directory.");
    return [];
  }
  const claudeSkills = globalTargets("claude", home).skillsDir;
  const wanted = readSkillList(join(repoDir, "skills.txt"));
  for (const skill of readSkillList(join(repoDir, "skills.optional.txt"))) {
    const present = existsSync(join(claudeSkills, skill.name));
    if (present || (await prompter.confirm(`skill:${skill.name}`, `Install the ${skill.name} skill (${skill.description})?`, false))) wanted.push(skill);
  }
  const failed = wanted.filter((skill) => !installSkill(skill)).map((skill) => skill.name);
  const names = wanted.map((skill) => skill.name);
  for (const [tool, { linker, skillsDir }] of Object.entries(installed)) {
    if (tool !== "claude") linkInstalledSkills(linker, names, claudeSkills, skillsDir);
  }
  return failed;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error.message);
    process.exit(1);
  },
);
