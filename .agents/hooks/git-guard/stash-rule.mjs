// The stash rules: the stack is shared by every worktree and session, so an entry is tagged and applied by
// reference, never popped blind.
import { hasShortFlag } from "./shell-parse.mjs";

const STASH_ACTIONS = new Set(["push", "save", "pop", "apply", "list", "show", "drop", "clear", "branch", "create", "store"]);
const STASH_NEEDS_REF = new Set(["pop", "apply", "drop", "branch"]);
const STASH_NEEDS_MESSAGE = new Set(["push", "store"]);
export const STASH_REWRITES_TREE = new Set(["push", "save", "pop", "apply"]);
const STASH_SAFE_FORM =
  "Use git stash push -u -m <tag>, then git stash apply <sha> (git stash list --format='%H %s' shows the hashes), or make a WIP commit on the branch.";

// A stash message is a value, not a positional or a flag: `git stash -u -m pop` is a push whose message
// is "pop", and `-m -h` is not a request for help.
export function stashArgs(rest) {
  const args = [];
  const flags = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--message" || /^-[a-zA-Z]*m$/.test(a)) {
      flags.push(a);
      i++;
    } else if (a.startsWith("-")) flags.push(a);
    else args.push(a);
  }
  return { args, flags };
}

const stashPositionals = (rest) => stashArgs(rest).args;

export const stashAction = (args) => (STASH_ACTIONS.has(args[0]) ? args[0] : "push");

// The stash stack is shared by every worktree and session of the repo: an entry without a message is
// anonymous, and an action without a stash reference takes whichever entry is on top.
export function stashReason(rest, args) {
  const action = stashAction(args);
  const more = args.slice(1);
  const shared = "a stash stack shared across worktrees and sessions";
  if (action === "clear") return `git stash clear deletes every entry on ${shared}. ${STASH_SAFE_FORM}`;
  if (STASH_NEEDS_REF.has(action)) {
    const hasRef = more.length >= (action === "branch" ? 2 : 1);
    return hasRef ? null : `git stash ${action} without a stash reference takes whatever is on top of ${shared}. ${STASH_SAFE_FORM}`;
  }
  if (action === "save") return more.length ? null : `git stash save without a message leaves an anonymous entry on ${shared}. ${STASH_SAFE_FORM}`;
  if (!STASH_NEEDS_MESSAGE.has(action)) return null;
  const hasMessage = rest.some((a) => a === "--message" || a.startsWith("--message=")) || hasShortFlag(rest, "m", true);
  return hasMessage ? null : `A git stash ${action} without a message leaves an anonymous entry on ${shared}. ${STASH_SAFE_FORM}`;
}

// `git stash branch <name> <stash>` creates and switches to <name>, so the switch rules apply to it.
export function asSwitch(parsed) {
  const [action, name] = stashPositionals(parsed.rest);
  return parsed.sub === "stash" && action === "branch" ? { ...parsed, sub: "switch", rest: ["-c", name] } : parsed;
}
