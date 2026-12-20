// Child-process environment for tests that run git: without the variables git exports to hooks, a
// run from inside a hook (pre-commit, pre-push) can never act on the real repository.
import { withoutGitLocalEnv } from "../../scripts/install/git-env.mjs";

export function cleanGitEnv(extra = {}) {
  return { ...withoutGitLocalEnv(), ...extra };
}
