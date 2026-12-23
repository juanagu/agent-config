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
//   - a line continuation is joined where the command is split (segments.mjs), as the shell does
//   - no third-party skill installed, updated or run: `npx skills add`, `gh skill install` (skill-installs.mjs)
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
// A call is found wherever ordinary shell syntax puts it (commands.mjs, programs.mjs): after a keyword, in a group,
// behind sudo or env, in `bash -c`. The rules live beside this file, one module each (push-rule, stash-rule,
// served-checkout); this one reads the line and applies them. The decision (`check`) is tool-agnostic; adapters.mjs holds each tool's payload and deny shape.
// An unparseable payload or an unknown tool lets the command run; an error while reading a command line that
// names git, gh or a declared CLI refuses it (fail-closed.mjs).
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTERS } from "./adapters.mjs";
import { ConfigError, readConfig } from "./config.mjs";
import { isDatabaseTool, mcpDatabaseReason } from "./database-mcp.mjs";
import { splitCommands } from "./commands.mjs";
import { databaseReason, loadDatabaseRules } from "./databases.mjs";
import { environmentReason, loadEnvironmentRules } from "./environments.mjs";
import { configErrorMessage, configErrorReason, unreadableLineReason } from "./fail-closed.mjs";
import { parseGh, parseGit, skipsHooks, UNREADABLE_REASON, unreadableCall } from "./git-calls.mjs";
import { pathKey } from "./path-key.mjs";
import { FROM_INPUT, readRun, shellScripts } from "./programs.mjs";
import { pushFromUnknownFolder, pushReason } from "./push-rule.mjs";
import { forgetAnswers, git, headBranch, isPoc, startModeBudget, trunkOf, upstreamOf } from "./repo.mjs";
import { distinct, followBlocks, newWorld } from "./scopes.mjs";
import { isServed, stashInServedReason, switchReason, switchTarget } from "./served-checkout.mjs";
import { foldContinuations } from "./segments.mjs";
import { isUnknownFolder, moveDirectory, newDirectoryState, stepInto } from "./shell-parse.mjs";
import { callWords } from "./shell-words.mjs";
import { asSwitch, STASH_REWRITES_TREE, stashAction, stashArgs, stashReason } from "./stash-rule.mjs";
import { heredocSubstitutions, segmentSubstitutions } from "./substitutions.mjs";
import { skillInstallReason } from "./skill-installs.mjs";

const WRITES_COMMITS = new Set(["commit", "merge", "rebase", "cherry-pick", "revert", "am"]);
// Every command above has both: they stop or undo an operation in progress and write no commit, so
// refusing them could leave a checkout stuck mid-merge on trunk. `--skip` and `--continue` resume the
// sequence and write the remaining commits, so they stay refused.
const ENDS_OPERATION = new Set(["--abort", "--quit"]);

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
  const { sub, rest, configs, gitDir } = asSwitch(parsedGit);
  if (skipsHooks(sub, rest, configs)) return "--no-verify (or a config override of hooks/signing) is not allowed. Fix what the hook reports instead.";
  const where = locate(dir, state);
  if (!where) return sub === "push" && (isUnknownFolder(dir) || gitDir) ? pushFromUnknownFolder(rest) : null;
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
    if (target !== "-" && target !== FROM_INPUT) state.branches.set(key, target);
  }
  return null;
}

// A hook that outlasts its timeout (15 s, the shortest registered) lets the command run, so a line still being
// read by the git rules after this long, both readings included, is refused.
const CHECK_BUDGET_MS = 8000;

// A tool that does not say which shell runs (Cursor, Antigravity; on Windows usually PowerShell) is read
// both ways, and refused if either reading refuses.
export function check(command, cwd, shell, budgetMs = CHECK_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  forgetAnswers();
  for (const reading of shell ? [shell] : unknownShellReadings()) {
    const reason = checkOrRefuse(command, cwd, reading, deadline);
    if (reason) return reason;
  }
  return null;
}

// An error while reading a line refuses it when it names git, gh or a declared CLI (fail-closed.mjs).
function checkOrRefuse(command, cwd, shell, deadline) {
  try {
    return checkAs(command, cwd, shell, deadline);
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

function checkAs(command, cwd, shell, deadline) {
  const config = readConfig();
  const environment = environmentReason(command, loadEnvironmentRules(config), shell);
  if (environment) return environment;
  const database = databaseReason(command, loadDatabaseRules(config), shell);
  if (database) return database;
  if (!/\b(git|gh)\b|skill/i.test(foldContinuations(command, shell))) return null;
  return readLine(command, newWorld(newDirectoryState(cwd)), shell, { config, served: null, seen: new Map(), deadline }).reason;
}

function spendTime(state) {
  if (Date.now() > state.deadline) throw new Error("the line takes too long to read");
}

// The git rules over one command line that starts in `world`: the `reason` to refuse it, or the worlds it may end in
// (`ends`), one for each way it could go. Nested substitutions are found by more than one route, so without `seen` the
// work doubles at each level; the same text in the same folder and on the same branches ends the same way.
function readLine(command, { dirs, branches }, shell, state) {
  const key = JSON.stringify([dirs.current, [...branches], shell, command]);
  if (!state.seen.has(key)) state.seen.set(key, readCommands(command, newWorld(newDirectoryState(dirs.current), branches), shell, state));
  return state.seen.get(key);
}

function readCommands(command, world, shell, state) {
  const scope = followBlocks(world, shell);
  // Runs `step` in each state the line could be in; it returns the reason to refuse, or the worlds that come after.
  const inEachWorld = (step) => {
    const after = [];
    for (const from of scope.worlds) {
      const { reason, worlds } = step(from);
      if (reason) return reason;
      after.push(...worlds);
    }
    scope.worlds = distinct(after);
    return null;
  };
  // What a substitution, a `( … )` argument, `bash -c` or `eval` runs is a command line of its own: its `cd` ends with it.
  // An `eval` runs in this shell (`stays`), so the folder it ends in is kept too.
  const readApart = ({ text, shell: reader, stays }) =>
    inEachWorld((from) => {
      const { reason, ends } = readLine(text, from, reader, state);
      const dirsAfter = (end) => (stays ? { ...from.dirs, current: end.dirs.current } : from.dirs);
      return { reason, worlds: ends?.map((end) => ({ ...from, dirs: dirsAfter(end), branches: end.branches })) };
    });

  for (const text of heredocSubstitutions(command, shell)) {
    const reason = readApart({ text, shell });
    if (reason) return { reason };
  }
  for (const { text, nested, stdin, endedBy, isPattern } of splitCommands(command, shell, () => spendTime(state))) {
    spendTime(state);
    const words = callWords(text, shell);
    if (!isPattern) scope.begin(words);
    const run = readRun(words, shell);
    const inner = [...segmentSubstitutions(text, shell), ...nested].map((script) => ({ text: script, shell }));
    for (const script of [...inner, ...shellScripts(run, stdin, shell)]) {
      const reason = readApart(script);
      if (reason) return { reason };
    }
    const reason = inEachWorld((from) => checkCall(run, from, state));
    if (reason) return { reason };
    scope.end(endedBy, text);
  }
  return { ends: scope.worlds };
}

// One command, from its program on: a directory change is followed, a skill install is refused, and a git or gh call is checked where it runs.
function checkCall({ words, folders, apart }, world, state) {
  const unchanged = { worlds: [world] };
  if (!words.length) return unchanged;
  const moved = apart ? null : moveDirectory(world.dirs, words);
  if (moved) return { worlds: [{ ...world, dirs: moved }] };
  const skillInstall = skillInstallReason(words);
  if (skillInstall) return { reason: skillInstall };
  const parsed = parseGit(words) ?? parseGh(words);
  if (!parsed) return unchanged;
  if (unreadableCall(parsed)) return { reason: UNREADABLE_REASON };
  const branches = new Map(world.branches);
  const reason = checkGit(parsed, folderOf(parsed, folders, world), { ...state, branches });
  return { reason, worlds: [{ ...world, branches }] };
}

// Where a git call acts: the folder it runs in, or the checkout `--git-dir` names when that can be read (a bare
// repository or a worktree's own git folder has none).
function folderOf(parsed, wrapperFolders, world) {
  const folder = [...wrapperFolders, ...parsed.folders].reduce(stepInto, world.dirs.current);
  const checkout = parsed.gitDir ? stepInto(folder, parsed.gitDir) : folder;
  return checkout !== folder && locate(checkout, world) ? checkout : folder;
}

function toolFlag(argv) {
  const i = argv.indexOf("--tool");
  return i === -1 ? "claude" : argv[i + 1];
}

// With a config that cannot be read, which databases are protected is unknown: a database tool is refused.
function mcpReason({ name, input, hints }) {
  try {
    return mcpDatabaseReason(name, input, readConfig(), hints);
  } catch (error) {
    return error instanceof ConfigError && isDatabaseTool(name, hints) ? configErrorMessage(name, error) : null;
  }
}

// Reads the payload in the tool's shape, decides, and answers in the tool's dialect. Anything unexpected
// (an unknown tool, a payload that does not parse, an error in the check) lets the command run.
function main() {
  const adapter = ADAPTERS[toolFlag(process.argv.slice(2))];
  let reason = null;
  try {
    if (!adapter) return 0;
    startModeBudget();
    const call = adapter.read(JSON.parse(readFileSync(0, "utf8")));
    if (!call) return 0;
    reason = call.mcp ? mcpReason(call.mcp) : check(call.command, call.cwd ?? process.cwd(), call.shell);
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
