# The git guard

A hook that runs before every shell command the agent issues and refuses the git and `gh` commands that bypass a trunk-based workflow or disturb a checkout that is serving a dev server, and the deploy or infrastructure commands you declare as aimed at a protected environment. It exists because a rule in a standards file is followed most of the time, and "most of the time" is how a commit lands on `main`.

## What it refuses

The exact forms are the header comment of `.agents/hooks/git-guard/git-guard.mjs`, pinned by its tests.

- **Writing commits to trunk**: `commit`, `merge`, `rebase`, `cherry-pick`, `revert`, `am` while on `main` (or the branch `origin/HEAD` points at).
- **Pushing to trunk**: naming it, a bare `git push` while on it, a bare push from a branch whose upstream is trunk, a force-push to it, deleting it.
- **Bypassing hooks**: `--no-verify`, `commit -n`, `-c` overrides of `core.hooksPath`, `commit.gpgsign` or `gpg.*`.
- **In a poc** (`AGENTS.md`, Modes; `.agents/hooks/mode.mjs` reads the repo's `.agents/mode.json` as committed on trunk: `origin/<trunk>` when it exists, else the local trunk; a machine default is never poc), commits on trunk and plain pushes to it are allowed. Deleting trunk (`--delete`, `:main`), rewriting it (a force, `+`, `--mirror`, `--prune`) and everything else on this list stay blocked. A mode file only in the working tree or on a branch relaxes nothing. A missing or broken mode file means startup, so nothing is relaxed by accident.
- **Switching branches in a protected checkout**: `switch`, `checkout`, `gh pr checkout`, `gh co`, `git stash branch`, and a stash push, save, pop or apply there, because each rewrites the served working tree. The block message gives the worktree recipe instead.
- **A declared CLI aimed at a protected environment**: see [Protected environments](#protected-environments).
- **Unsafe stash forms anywhere**: an entry without a message, a `pop`/`apply`/`drop`/`branch` without a stash reference, `clear`. The stash stack is shared across worktrees and sessions, so only a tagged entry applied by hash is safe.

It follows `cd`, `pushd`/`popd`, `Set-Location`, `git -C`, compound commands, heredocs (a commit message is not a command; `<<-` closes on a tab-indented delimiter, and a `<<` inside quotes or a `<<<` here-string opens nothing), Git Bash paths on Windows, and `git.exe`/`gh.exe`. Any error inside the hook fails open: the command runs. It is a guard against forgetting, not a security boundary.

## Protected checkouts

```json
{ "protectedCheckouts": ["C:/Users/me/Projects/my-app", "/home/me/projects/api"] }
```

in `~/.config/agent-config/git-guard.json`. `GIT_GUARD_CONFIG` overrides the path; `~/.claude/git-guard.json` is read when the new file is absent, for people coming from claude-code-config. The file is per machine and stays out of git. A listed folder matches by its real path, so a symlink or a wrong-case spelling on macOS finds the same checkout; two spellings that differ in case are also read as one on Windows, and on any filesystem the guard finds to ignore case (it checks whether the folder answers to its own name in flipped case, once per process: WSL's `/mnt/c`, an ext4 casefold folder). On a case-sensitive one, `App` and `app` are two checkouts.

## Protected environments

A hosting or infrastructure CLI can open a shell in a running production service, where its database credentials are already set, deploy to it, or change its config. The guard refuses those for every CLI you declare, in the same file:

```json
{
  "protectedEnvironments": [
    {
      "command": ["<cli name>", "<its npm package, for npx>"],
      "environmentFlags": ["--environment", "-e"],
      "protected": ["production"],
      "readOnly": ["status", "logs", "variables list"]
    }
  ]
}
```

- **A protected environment named** (`-e production`, `--environment=production`, `-eproduction`, quoted or not, any case): refused, except the `readOnly` subcommands. A read-only entry matches only as the command's first words, before any option, so `--service logs up` is not read as `logs`; an entry of several words (`variables list`) needs all of them.
- **No environment named**, or a flag left without a value: refused outside `readOnly`, because the CLI would act on whichever environment the folder is linked to. The block message says to name a non-protected one with the first flag.
- **An environment the shell works out at run time** (`-e $ENV`, `-e "$(cat env)"`, a glob): read as a protected one, since it could be.
- **A non-protected environment named** (`-e staging`): allowed. When several are named and one is protected, refused.
- **Deny by default**: a subcommand the config doesn't list is treated as a write. Help runs only in its plain forms (`<cli> --help`, `<cli> up --help`, `<cli> help up`): many CLIs pass what follows a subcommand to the program they run, where `-h` may be a host (`run psql -h db`). An environment flag after `--` belongs to that program too, so it names nothing for the CLI.
- **`command`** is one name or a list: the binary, and the package `npx` or `bunx` runs it as (`@scope/cli`).
- No `protectedEnvironments` key, or no entry for a CLI, changes nothing. A malformed entry (no `command`, an empty `environmentFlags`, no `protected` list) is skipped.

**Fail closed.** Any unquoted word naming a declared CLI is read as a call to it, wherever it sits: as written (`@scope/cli`), by its basename (`/usr/local/bin/cli`, `cli.exe`), or without a package version (`cli@latest`). So it is caught behind any runner or wrapper (`sudo`, `timeout`, `npx`, `pnpm dlx`, `npm exec`), after a background `&`, inside `( … )`, `$( … )` or backticks, in a shell's command string (`bash -e -c '…'`, `pwsh -NoProfile -Command '…'`, `cmd /c "…"`), in a heredoc a shell receives, and across a backslash line continuation. The cost is the occasional false refusal of a word that only mentions the CLI (`grep <cli> notes.txt`, a folder named after it): run that yourself. Text that is never run stays out of it: a single-quoted string, a double-quoted one outside its `$( … )` and backticks, and a heredoc fed to anything but a shell, so a commit message or PR body can name the CLI. It is not recognised inside a script, an alias, a function, `eval`, or a variable holding the name. Like the rest of the guard, it stops a session that forgot to check, not one set on getting round it. When the agent needs one of these commands run, the message tells it to ask you to run it yourself.

### A provider's MCP connector

An MCP connector for the same provider doesn't go through the shell, so this hook never sees its calls, and it holds its own login. A tool's deny rules match tool names, not their arguments, so they can't say "only this environment". Where the connector can act on the whole account, deny every one of its tools, reads included: a read such as listing variables returns secrets. In Claude Code a deny rule on the server does it (`docs/claude-code.md`, Using it); in Cursor, Copilot and Antigravity, turn the connector off in that tool's MCP settings for any session that should not touch the account.

## Accepted limits

The guard reads one command line, not what a program later runs, so these stay open by design:

- **Scripts, aliases, functions, `eval`, a variable holding a CLI's name (`$CLI up`)**: the line that reaches the hook names none of them as the command, and what a script or alias expands to never passes through it. Closing this would mean reading files and shell state, which is a sandbox's job, not a hook's.
- **Cost**: every shell command spawns the hook and reads `git-guard.json` before the `git|gh` check. Measured on macOS, 50 runs of `ls -la`: process start is 60 to 100 ms with or without the file, and the config read, rule loading and check take about 0.2 ms in process, far under the 5 ms line, so there is no cache. Revisit if the config grows large.
- **Shell forms not yet covered** will turn up. Each is a test in `environments.test.mjs` (or `git-guard.test.mjs` for the git rules) first, then the fix; a false refusal of a common command (a commit, a PR body, help) comes before a new bypass.

Line continuations are joined inside `splitSegments` (`shell-parse.mjs`), where quotes, escapes and heredoc bodies are known, for both the git rules and the environment rule: in the Bash tool an unescaped backslash-newline is removed outright, as bash does (not inside single quotes or a heredoc body); in the PowerShell tool a backtick-newline reads as a space and a backslash is a path separator, never a continuation. Cursor and Antigravity do not say which shell runs. On Windows, where it is usually PowerShell, their commands are checked both ways, as bash and as PowerShell, and refused if either reading refuses; elsewhere they are read as bash only, since a PowerShell reading would split a bash string at an escaped quote and refuse what bash runs. A `-c` or `-Command` string is read by the shell named before the flag.

## One core, one adapter per tool

`check(command, cwd, shell)` knows git and shells and nothing about any tool; the protected-environment rule is `environments.mjs` and the config file `config.mjs`. `main()` reads stdin, picks the adapter named by `--tool`, and answers in that tool's dialect:

| `--tool` | Reads the command from | Answers a block with |
| --- | --- | --- |
| `claude` (default) | `tool_input.command` when `tool_name` is `Bash` or `PowerShell` | exit 2, reason on stderr |
| `cursor` | `command` | `{"continue":true,"permission":"deny","user_message":…,"agent_message":…}` |
| `copilot` | `toolArgs.command` when `toolName` is `bash`/`powershell`, or `tool_input.command` when `tool_name` is `Bash` | `{"permissionDecision":"deny","permissionDecisionReason":…}` |
| `antigravity` | `toolCall.args.CommandLine` when `toolCall.name` is `run_command` | `{"decision":"deny","reason":…}` |

The registration files are generated by `scripts/build.mjs` from `scripts/build/targets.mjs` (`HOOK_TARGETS`), one per tool, with the command relative to the project root; the global installer writes the same entries with an absolute path into the tool's user-level hooks file. `docs/compatibility.md` links each tool's hook documentation.

## Trying it by hand

```sh
echo '{"tool_name":"Bash","tool_input":{"command":"git push origin main"},"cwd":"."}' \
  | node .agents/hooks/git-guard/git-guard.mjs --tool claude; echo "exit $?"

echo '{"command":"git commit -m x","cwd":"."}' \
  | node .agents/hooks/git-guard/git-guard.mjs --tool cursor
```

The first prints the reason on stderr and exits 2 (when run on `main`); the second prints the Cursor deny object. `npm test` runs the full suite, which builds throwaway repositories and drives the hook with every tool's payload.

## Changing it

A change is verified by every spelling a shell produces, in `git-guard.test.mjs` with each tool's own payload shape (`--tool`), never by trying one command or only the forms the issue named. Add the test first, then the rule. The spellings that have slipped before:

- a flag before the subcommand, and a flag that takes a value (`gh -R owner/repo pr checkout`);
- the `.exe` names;
- a compound command where an earlier segment changes state (`cd`, `pushd`/`popd`, a switch before a push);
- PowerShell's named-parameter and no-argument forms;
- the help forms, which must stay allowed.

A new blocked form is tested beside its allowed sibling. The suite points the hook at a temporary home (`GIT_GUARD_HOME`), so it never reads or writes your own `~/.config/agent-config/git-guard.json`; a test that edits that fixture restores it. A new tool is a new adapter and a new `describe` block, plus a row in `HOOK_TARGETS` and in `docs/compatibility.md`.
