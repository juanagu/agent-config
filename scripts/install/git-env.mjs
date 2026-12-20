import { spawnSync } from "node:child_process";

// What git itself lists as repository-local, used when git cannot be asked.
const FALLBACK_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"];

// The variables git exports to a hook point every `git -C <dir>` at the hook's repository
// instead of <dir>; git names them, so a new one is covered.
export function gitLocalEnvVars() {
  const result = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", env: process.env });
  const names = result.status === 0 ? result.stdout.split(/\s+/).filter(Boolean) : [];
  return names.length ? names : FALLBACK_VARS;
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
