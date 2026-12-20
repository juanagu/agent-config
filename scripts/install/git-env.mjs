import { spawnSync } from "node:child_process";

// What git itself lists as repository-local, used when git cannot be asked.
const FALLBACK_VARS = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_GRAFT_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE", "GIT_IMPLICIT_WORK_TREE",
];

// git also lists its config-through-the-environment variables (GIT_CONFIG_PARAMETERS,
// GIT_CONFIG_COUNT, and the GIT_CONFIG_KEY_n/VALUE_n tied to it) as local, but those carry the
// user's settings (a credential helper, an insteadOf rewrite), not the repository's location.
const isConfigVar = (name) => name.startsWith("GIT_CONFIG");

let cachedNames = null;

// The variables git exports to a hook point every `git -C <dir>` at the hook's repository
// instead of <dir>; git names them, so a new one is covered. The names are asked once; the
// environment they are removed from is read on every call.
export function gitLocalEnvVars() {
  if (cachedNames) return cachedNames;
  const result = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", env: process.env });
  const names = result.status === 0 ? result.stdout.split(/\s+/).filter(Boolean) : [];
  cachedNames = (names.length ? names : FALLBACK_VARS).filter((name) => !isConfigVar(name));
  return cachedNames;
}

export function withoutGitLocalEnv(env = process.env) {
  const clean = { ...env };
  for (const name of gitLocalEnvVars()) delete clean[name];
  return clean;
}

// Once at an entry point, so every child (git, node, npx) inherits the clean environment.
export function scrubGitLocalEnv() {
  for (const name of gitLocalEnvVars()) delete process.env[name];
}
