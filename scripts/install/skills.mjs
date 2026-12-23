import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { SKILLS_SOURCE } from "./targets.mjs";

function skillDirs(source) {
  if (!existsSync(source)) return [];
  return readdirSync(source).filter((name) => statSync(join(source, name)).isDirectory());
}

// One link per skill, so a tool's skills folder can hold the user's own skills beside these.
// Returns the names of the links removed because the clone dropped the skill.
export function linkRepoSkills(linker, repoDir, skillsDir) {
  const source = join(repoDir, SKILLS_SOURCE);
  const names = skillDirs(source);
  for (const name of names) linker.link(join(skillsDir, name), join(source, name));
  return linker.sweepDroppedLinks(skillsDir, names, source);
}

// The `skills` CLI's own list of what it installed: `~/.agents`, or the XDG state folder where one is set.
export function skillLocks(home, stateHome) {
  const files = [join(home, ".agents", ".skill-lock.json"), ...(stateHome ? [join(stateHome, "skills", ".skill-lock.json")] : [])];
  return files.map((file) => ({ file, names: lockedSkillNames(file) })).filter(({ names }) => names.length);
}

function lockedSkillNames(lockFile) {
  try {
    return Object.keys(JSON.parse(readFileSync(lockFile, "utf8")).skills ?? {});
  } catch {
    return [];
  }
}

// The real folders under those names that live in `dirs`, each once however many tools link to it. A link that leads
// anywhere else is not the CLI's: this clone's own skill, or a fork the user pointed it at. The standards take no
// third-party skill (ADR 0013), but removing one is the user's step.
export function thirdPartySkills(names, dirs) {
  const parents = dirs.map(realPathOrNull).filter(Boolean);
  const found = dirs.flatMap((dir) => names.map((name) => realPathOrNull(join(dir, name)))).filter(Boolean);
  return [...new Set(found)].filter((path) => parents.includes(dirname(path)));
}

function realPathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
