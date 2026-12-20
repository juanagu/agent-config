#!/usr/bin/env node
// Pre-shell hook for Claude Code, Cursor, GitHub Copilot and Antigravity CLI (`--tool <name>`, default
// claude; docs/architecture.md has the table). Enforces the mechanical half of the trunk-based workflow in
// AGENTS.md so it never depends on the model remembering a sentence:
//   - no commit, merge, rebase, cherry-pick, revert or am while on trunk, except their --abort and
//     --quit, which write no commit (--continue and --skip do, so they stay refused)
//   - no push straight to trunk, no force-push to or deletion of it, no bare push from a branch whose
//     upstream is trunk (it lands there under push.default=upstream)
//   - in a repo whose mode is poc (../mode.mjs, AGENTS.md → Modes; only the mode file committed on
//     trunk counts) the two rules above allow commits and plain pushes on trunk; deleting it (`:main`
//     included) and rewriting it (a force, `+`, --mirror, --prune) stay blocked, and so does the rest
//   - a line continuation is joined where the command is split (shell-parse.mjs), as the shell does
//   - no --no-verify, commit -n, or a -c override that disables hooks or signing
//   - no branch switch in a checkout listed in ~/.config/agent-config/git-guard.json (it serves a dev
//     server), `gh pr checkout` and `git stash branch` included, and no stash push (a bare `git stash`
//     included), save, pop or apply there either: stashing is the parking move before a switch, and it
//     rewrites the served working tree
//   - no stash entry without a message (bare `git stash`, `push`, `save`, `store`), no `pop`, `apply`,
//     `drop` or `branch` without a stash reference, and no `clear`: the stash stack is shared across
//     worktrees and sessions, so only a tagged entry applied by hash is safe
//   - no deploy or infrastructure CLI declared under protectedEnvironments in the same file acting on a
//     protected environment, or naming none, outside its read-only subcommands (environments.mjs)
//   - no `wrangler d1` call reaching the remote of a database listed under protectedDatabases (by name,
//     id, or its binding under a protected --env; --local and --preview stay allowed), and no
//     `npm|pnpm|yarn|bun run` of a script listed there as production-only (databases.mjs)
//   - no Cloudflare MCP tool call whose input mentions such a database (database-mcp.mjs; Claude Code and
//     Cursor, the tools whose hooks see MCP calls)
// The decision (`check`) is tool-agnostic; adapters.mjs holds each tool's payload and deny shape.
// An unparseable payload or an unknown tool lets the command run; an error while reading a command line that
// names git, gh or a declared CLI refuses it (fail-closed.mjs).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTERS } from "./adapters.mjs";
import { CONFIG_HINT, ConfigError, readConfig } from "./config.mjs";
import { mcpDatabaseReason } from "./database-mcp.mjs";
import { databaseReason, loadDatabaseRules } from "./databases.mjs";
import { configErrorReason, unreadableLineReason } from "./fail-closed.mjs";
import { environmentReason, loadEnvironmentRules } from "./environments.mjs";
import { pathKey } from "./path-key.mjs";
import { pushPositionals } from "./push-args.mjs";
import { heredocSubstitutions, segmentSubstitutions } from "./substitutions.mjs";
import {
  hasShortFlag,
  foldContinuations,
  moveDirectory,
  newDirectoryState,
  positionals,
  program,
  skipPrefix,
  splitSegments,
  toNativePath,
  tokens,
  holdsEscape,
  holdsUndecoded,
} from "./shell-parse.mjs";

const WRITES_COMMITS = new Set(["commit", "merge", "rebase", "cherry-pick", "revert", "am"]);
// Every command above has both: they stop or undo an operation in progress and write no commit, so
// refusing them could leave a checkout stuck mid-merge on trunk. `--skip` and `--continue` resume the
// sequence and write the remaining commits, so they stay refused.
const ENDS_OPERATION = new Set(["--abort", "--quit"]);
const STASH_ACTIONS = new Set(["push", "save", "pop", "apply", "list", "show", "drop", "clear", "branch", "create", "store"]);
const STASH_NEEDS_REF = new Set(["pop", "apply", "drop", "branch"]);
const STASH_NEEDS_MESSAGE = new Set(["push", "store"]);
const STASH_REWRITES_TREE = new Set(["push", "save", "pop", "apply"]);
const STASH_SAFE_FORM =
  "Use git stash push -u -m <tag>, then git stash apply <sha> (git stash list --format='%H %s' shows the hashes), or make a WIP commit on the branch.";
const GH_VALUE_FLAGS = new Set(["-R", "--repo", "-b", "--branch"]);
const CREATE_FLAGS = new Set(["-b", "-B", "-c", "-C", "--orphan"]);
const DISABLING_CONFIG = /^(core\.hookspath|commit\.gpgsign|gpg\.)/i;
const DEFAULT_TRUNKS = ["main", "master"];
// Loaded rather than imported: without the file (an older project install) every repo is startup,
// so a missing mode never relaxes a rule.
const modes = await import("../mode.mjs").catch(() => null);
// The mode's git reads end well inside the shortest hook timeout registered (15 s); past it the
// mode is unreadable, which keeps trunk guarded.
const MODE_BUDGET_MS = 8000;

function git(dir, args) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function isRef(dir, name) {
  try {
    git(dir, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function trunkOf(dir, branch) {
  try {
    // The full name: with a branch or tag called origin/main, `--short` prints remotes/origin/main.
    return git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD"]).replace(/^refs\/remotes\/origin\//, "");
  } catch {
    return DEFAULT_TRUNKS.find((t) => t === branch || isRef(dir, `refs/heads/${t}`)) ?? DEFAULT_TRUNKS[0];
  }
}

// The branch `branch` tracks, without its remote (`origin/main` → `main`), or null.
function upstreamOf(dir, branch) {
  try {
    // The full name: with a ref called origin/main, `--abbrev-ref` prints remotes/origin/main.
    return git(dir, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`]).replace(/^refs\/(heads|remotes\/[^/]+)\//, "");
  } catch {
    return null;
  }
}

// `gh pr checkout <n>` (and `gh co`) switches the current checkout to the PR's branch. It is read as
// a checkout of `pr/<n>`, a name git cannot resolve yet, so the switch rules apply to it as to any branch.
function parseGh(toks) {
  const i = skipPrefix(toks);
  if (program(toks[i]) !== "gh") return null;
  const args = [];
  for (let j = i + 1; j < toks.length; j++) {
    if (GH_VALUE_FLAGS.has(toks[j])) j++;
    else if (!toks[j].startsWith("-")) args.push(toks[j]);
  }
  const isCheckout = (args[0] === "pr" && args[1] === "checkout") || args[0] === "co";
  if (!isCheckout) return null;
  const pr = args[args[0] === "co" ? 1 : 2] ?? "current";
  return { sub: "checkout", rest: [`pr/${pr}`], dirOverride: null, configs: [] };
}

function parseGit(toks) {
  let i = skipPrefix(toks);
  if (program(toks[i]) !== "git") return null;
  i++;
  let dirOverride = null;
  const configs = [];
  while (i < toks.length && toks[i].startsWith("-")) {
    if (toks[i] === "-C") dirOverride = toks[i + 1];
    if (toks[i] === "-c") configs.push(toks[i + 1] ?? "");
    i += toks[i] === "-C" || toks[i] === "-c" ? 2 : 1;
  }
  return { sub: toks[i], rest: toks.slice(i + 1), dirOverride, configs };
}

function skipsHooks(sub, rest, configs) {
  if (rest.includes("--no-verify")) return true;
  if (configs.some((c) => DISABLING_CONFIG.test(c))) return true;
  return sub === "commit" && hasShortFlag(rest, "n");
}

function isForce(rest) {
  return rest.some((a) => a === "--force" || a.startsWith("--force-with-lease")) || hasShortFlag(rest, "f");
}

// `+main`, `refs/heads/main`, `HEAD:main` and `feat:refs/heads/main` all land on main.
function destinationOf(refspec) {
  const dst = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
  return dst.replace(/^\+/, "").replace(/^refs\/heads\//, "");
}

function isHead(ref) {
  return ref === "HEAD" || ref === "@" || /^(HEAD|@)[~^]/.test(ref);
}

// True when a refspec's destination is trunk, a glob included (`refs/heads/*:refs/heads/*`).
function landsOn(ref, trunk) {
  const dst = destinationOf(ref);
  if (!dst.includes("*")) return dst === trunk;
  const glob = new RegExp(`^${dst.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  return glob.test(trunk) || glob.test(`refs/heads/${trunk}`);
}

// `:main` pushes nothing to main, which deletes it.
const deletesBy = (ref, trunk) => ref.replace(/^\+/, "").startsWith(":") && landsOn(ref, trunk);

// `isTrunkOpen()`: the repo is a poc, so a plain push may land on trunk. Deleting it, or rewriting
// it (a force, a `+` refspec, --mirror, --prune), may not, in any mode. Asked only when the push
// reaches trunk, since it reads git.
function pushReason(rest, onTrunk, trunk, upstream, isTrunkOpen) {
  const refs = pushPositionals(rest);
  // `HEAD~1:feat/x` lands on feat/x; only a refspec without a destination lands where HEAD is.
  // After the remote, a ref that still holds a quote or escape could name anything: read as trunk.
  const unreadable = refs.slice(1).some((a) => holdsEscape(destinationOf(a)));
  const named = unreadable || refs.some((a) => landsOn(a, trunk) || (!a.includes(":") && isHead(a.replace(/^\+/, "")) && onTrunk));
  const deleting = `Deleting the remote ${trunk} isn't allowed.`;
  if (rest.includes("--delete") || rest.includes("-d")) return named ? deleting : null;
  if (refs.some((a) => deletesBy(a, trunk))) return deleting;
  // `:` and `+:` push every branch that exists on both sides, trunk included.
  const matching = refs.some((a) => a.replace(/^\+/, "") === ":");
  const everything = rest.includes("--all") || rest.includes("--mirror") || matching;
  const bare = refs.length <= 1 && !rest.includes("--tags");
  const rewrites = isForce(rest) || refs.some((a) => a.startsWith("+")) || rest.includes("--mirror") || rest.includes("--prune");
  const force = `Force-pushing ${trunk} rewrites shared history. Not allowed.`;
  if (bare && !onTrunk && upstream === trunk && !matching) {
    if (rewrites) return force;
    return isTrunkOpen() ? null : `This branch tracks ${trunk}, so a bare git push lands on it under push.default=upstream (and refuses under simple). Push with git push -u origin <branch>.`;
  }
  if (!named && !(bare && onTrunk) && !everything) return null;
  if (rewrites) return force;
  return isTrunkOpen() ? null : `Pushing straight to ${trunk} bypasses the PR gate. Push a branch and open a PR.`;
}

// True when the repo at `toplevel` runs in poc mode, the one mode with no PR gate. Only the mode
// file committed on trunk counts, so writing one in the working tree relaxes nothing.
function isPoc(toplevel, trunk) {
  if (!modes) return false;
  const readProject = () => modes.readCommittedMode(toplevel, trunk);
  return modes.resolveMode({ projectDir: toplevel, home: modes.modeHome(), readProject }).mode === "poc";
}

// The one worktree recipe. AGENTS.md's Workflow section quotes it; keep the two equal.
export function worktreeRecipe(trunk) {
  return `git worktree add ../worktrees/<repo>-wt-<name> --no-track -b <type>/<name> origin/${trunk}`;
}

const servedPreamble = (toplevel) => `${toplevel} serves a running dev server (it is listed in ${CONFIG_HINT}); `;

function switchReason(toplevel, trunk) {
  return (
    servedPreamble(toplevel) +
    "switching its branch hot-reloads other code under whoever is using the app. " +
    `Use a worktree instead: ${worktreeRecipe(trunk)}, then copy the env files and run npm ci there (AGENTS.md, Workflow).`
  );
}

// Stashing is the parking move before a switch, and it rewrites the served working tree the same way.
// `stash create` + `stash store` record the change without touching the tree.
function stashInServedReason(toplevel, trunk) {
  return (
    servedPreamble(toplevel) +
    "a stash push, save, pop or apply rewrites its working tree under whoever is using the app. " +
    "Record the change without a second rewrite: git stash create, then git stash store -m <tag> <sha> " +
    `(tracked changes only; copy untracked files by hand), and git stash apply <sha> in a worktree (${worktreeRecipe(trunk)}). ` +
    "The served tree keeps its uncommitted edits; tell the user, since cleaning it is their call."
  );
}

// The branch a `switch`/`checkout` lands on, or null when it only touches files.
// "-" (the previous branch) and a branch that exists only on origin both count as a switch.
function switchTarget(dir, sub, rest) {
  if (rest.includes("--") || rest.includes("-p") || rest.includes("--patch")) return null;
  const create = rest.findIndex((a) => CREATE_FLAGS.has(a));
  if (create !== -1) return rest[create + 1] ?? "-";
  const args = positionals(rest);
  if (sub === "switch") return args[0] ?? null;
  if (args.length !== 1) return null;
  const [arg] = args;
  const looksLikeBranch = arg === "-" || isRef(dir, arg) || isRef(dir, `origin/${arg}`) || !existsSync(path.resolve(dir, arg));
  return looksLikeBranch ? arg : null;
}

// A stash message is a value, not a positional or a flag: `git stash -u -m pop` is a push whose message
// is "pop", and `-m -h` is not a request for help.
function stashArgs(rest) {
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

const stashAction = (args) => (STASH_ACTIONS.has(args[0]) ? args[0] : "push");

// The stash stack is shared by every worktree and session of the repo: an entry without a message is
// anonymous, and an action without a stash reference takes whichever entry is on top.
function stashReason(rest, args) {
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
function asSwitch(parsed) {
  const [action, name] = stashPositionals(parsed.rest);
  return parsed.sub === "stash" && action === "branch" ? { ...parsed, sub: "switch", rest: ["-c", name] } : parsed;
}

// The branch HEAD is on, or HEAD when detached. The full name: with a tag called main,
// `rev-parse --abbrev-ref HEAD` prints heads/main.
function headBranch(dir) {
  try {
    return git(dir, ["symbolic-ref", "HEAD"]).replace(/^refs\/heads\//, "");
  } catch {
    return "HEAD";
  }
}

// Where the segment runs: the checkout's top level, and its branch as of this point in the command
// (a switch earlier in the same command moved HEAD, so from then on only the recorded branch is known).
function locate(dir, state) {
  try {
    const toplevel = git(dir, ["rev-parse", "--show-toplevel"]);
    const key = pathKey(toplevel);
    const switched = state.branches.has(key);
    const branch = switched ? state.branches.get(key) : headBranch(dir);
    return { toplevel, key, branch };
  } catch {
    return null;
  }
}

// The shared-stack rule is syntactic and holds even where the repo cannot be located. The served rule
// needs the repo and comes first where it applies, so a bare `git stash` in a served checkout is sent to
// the recording recipe rather than to a tagged push the next check would refuse.
function stashReasons(rest, dir, state) {
  const { args, flags } = stashArgs(rest);
  if (flags.includes("--help") || flags.includes("-h")) return null;
  if (STASH_REWRITES_TREE.has(stashAction(args))) {
    const where = locate(dir, state);
    if (where && isServed(state, where.key)) return stashInServedReason(where.toplevel, trunkOf(dir, where.branch));
  }
  return stashReason(rest, args);
}

// Git takes --abort and --quit only alone, so anything beside them (`merge -m --abort feat/x`) is a real
// merge whose message happens to read like the flag.
function endsOperation(rest) {
  return rest.length === 1 && ENDS_OPERATION.has(rest[0]);
}

function checkGit(parsedGit, dir, state) {
  if (parsedGit.sub === "stash") {
    const reason = stashReasons(parsedGit.rest, dir, state);
    if (reason) return reason;
  }
  const { sub, rest, configs } = asSwitch(parsedGit);
  if (skipsHooks(sub, rest, configs)) return "--no-verify (or a config override of hooks/signing) is not allowed. Fix what the hook reports instead.";
  const where = locate(dir, state);
  if (!where) return null;
  const { toplevel, key, branch } = where;
  const trunk = trunkOf(dir, branch);
  const onTrunk = branch === trunk;
  const served = isServed(state, key);

  if (WRITES_COMMITS.has(sub) && onTrunk && !(sub !== "commit" && endsOperation(rest)) && !isPoc(toplevel, trunk)) {
    return `You are on ${branch}. Writing commits to trunk locally (${sub}) bypasses the PR gate: git switch -c <type>/<name> first, then open a PR.`;
  }
  if (sub === "push") return pushReason(rest, onTrunk, trunk, upstreamOf(dir, branch), () => isPoc(toplevel, trunk));
  if (sub === "switch" || sub === "checkout") {
    const target = switchTarget(dir, sub, rest);
    if (!target) return null;
    if (served) return switchReason(toplevel, trunk);
    if (target !== "-") state.branches.set(key, target);
  }
  return null;
}

// Normalized on the first git segment that asks, and a list that isn't one guards no checkout, so it
// cannot fail the environment rule open with it.
function isServed(state, key) {
  const listed = state.config.protectedCheckouts;
  state.served ??= Array.isArray(listed) ? listed.map((p) => pathKey(p)) : [];
  return state.served.includes(key);
}

// A tool that does not say which shell runs (Cursor, Antigravity; on Windows usually PowerShell) is read
// both ways, and refused if either reading refuses.
export function check(command, cwd, shell) {
  for (const reading of shell ? [shell] : unknownShellReadings()) {
    const reason = checkOrRefuse(command, cwd, reading);
    if (reason) return reason;
  }
  return null;
}

// An error while reading a line refuses it when it names git, gh or a declared CLI (fail-closed.mjs).
function checkOrRefuse(command, cwd, shell) {
  try {
    return checkAs(command, cwd, shell);
  } catch (error) {
    if (error instanceof ConfigError) return configErrorReason(command, error);
    return unreadableLineReason(command, readConfig);
  }
}

// A tool that doesn't name its shell runs PowerShell only on Windows; reading a bash command as
// PowerShell elsewhere splits quoted text (`-m "say \"hi; git push"`) and refuses what bash runs.
export function unknownShellReadings(platform = process.platform) {
  return platform === "win32" ? ["bash", "powershell"] : ["bash"];
}

// A subcommand or flag with a `$'…'` backslash the guard could not decode could be any git command: refused.
// A message or value holding one is not compared by any rule, so it stays allowed.
const UNREADABLE_REASON = "A git subcommand or flag holds a $'…' escape this guard cannot decode, so it cannot tell what runs. Write the word plainly.";
const unreadableCall = ({ sub, rest }) => [sub ?? "", ...rest.filter((a) => a.startsWith("-"))].some(holdsUndecoded);

function checkAs(command, cwd, shell) {
  const config = readConfig();
  const environment = environmentReason(command, loadEnvironmentRules(config), shell);
  if (environment) return environment;
  const database = databaseReason(command, loadDatabaseRules(config), shell);
  if (database) return database;
  if (!/\b(git|gh)\b/.test(foldContinuations(command, shell))) return null;
  return checkSegments(command, newDirectoryState(cwd), shell, { config, served: null, branches: new Map() });
}

// The git rules over one command line. What a double-quoted string or here-string runs (`$( … )`, backticks)
// is read as a command of its own, in a copy of the directory state, since a subshell's `cd` does not stay.
function checkSegments(command, dirs, shell, state) {
  for (const inner of heredocSubstitutions(command, shell)) {
    const reason = checkSegments(inner, newDirectoryState(dirs.current), shell, state);
    if (reason) return reason;
  }
  for (const segment of splitSegments(command, shell)) {
    for (const inner of segmentSubstitutions(segment, shell)) {
      const reason = checkSegments(inner, newDirectoryState(dirs.current), shell, state);
      if (reason) return reason;
    }
    const toks = tokens(segment, shell);
    if (moveDirectory(dirs, toks)) continue;
    const parsed = parseGit(toks) ?? parseGh(toks);
    if (!parsed) continue;
    if (unreadableCall(parsed)) return UNREADABLE_REASON;
    const repoDir = parsed.dirOverride ? path.resolve(dirs.current, toNativePath(parsed.dirOverride)) : dirs.current;
    const reason = checkGit(parsed, repoDir, state);
    if (reason) return reason;
  }
  return null;
}

function toolFlag(argv) {
  const i = argv.indexOf("--tool");
  return i === -1 ? "claude" : argv[i + 1];
}

// Reads the payload in the tool's shape, decides, and answers in the tool's dialect. Anything unexpected
// (an unknown tool, a payload that does not parse, an error in the check) lets the command run.
function main() {
  const adapter = ADAPTERS[toolFlag(process.argv.slice(2))];
  let reason = null;
  try {
    if (!adapter) return 0;
    modes?.setDeadline(MODE_BUDGET_MS);
    const call = adapter.read(JSON.parse(readFileSync(0, "utf8")));
    if (!call) return 0;
    reason = call.mcp ? mcpDatabaseReason(call.mcp.name, call.mcp.input, readConfig(), call.mcp.hints) : check(call.command, call.cwd ?? process.cwd(), call.shell);
  } catch {
    return 0;
  }
  if (!reason) return 0;
  return adapter.deny(`git-guard: ${reason}`);
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    // realpath: a tool's user folder may be a junction or symlink into the config clone.
    return realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exit(main());
}
