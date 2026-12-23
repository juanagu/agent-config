import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

// Skills the `skills` CLI installed and that are still a folder of their own: the standards take no
// third-party skill (ADR 0013), but one already there is the user's to remove, so it is only named.
export function thirdPartySkills(home, skillsDir) {
  return lockedSkillNames(join(home, ".agents", ".skill-lock.json")).filter((name) => lstatSync(join(skillsDir, name), { throwIfNoEntry: false })?.isDirectory());
}

function lockedSkillNames(lockFile) {
  try {
    return Object.keys(JSON.parse(readFileSync(lockFile, "utf8")).skills ?? {});
  } catch {
    return [];
  }
}
