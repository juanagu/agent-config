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
- **A production D1 database's remote**: `wrangler d1 …` on a database listed under `protectedDatabases`, a listed production-only package script, and a Cloudflare MCP call that mentions such a database: see [Protected databases](#protected-databases).
- **Installing, updating or running a third-party skill**: the `skills` CLI's `add`, `install`, `update`, `sync` and `use`, called directly or through a package runner, `add-skill`, and `gh skill install` or `update` (`skill-installs.mjs`; [ADR 0013](adr/0013-own-skills-only.md)). They are found in the same places as a git call. Listing, previewing and removing skills runs.
- **Unsafe stash forms anywhere**: an entry without a message, a `pop`/`apply`/`drop`/`branch` without a stash reference, `clear`. The stash stack is shared across worktrees and sessions, so only a tagged entry applied by hash is safe.

A `git` or `gh` call is found wherever ordinary shell syntax puts it (`commands.mjs`, `programs.mjs`, tests in `ordinary-syntax.test.mjs`):

- after a keyword or in a group: `if …; then git push`, `for … do`, `( … )`, `{ … }`, a function body, a `case` branch, after a single `&`, and in PowerShell a `{ … }` block, an assignment (`$out = git push`) or after the call operator;
- behind a wrapper with its options: `sudo -u me`, `env X=1`, `time`, `timeout 60`, `nohup`, `nice`, `xargs`, `exec`, `command` and the like, or by its path (`/usr/bin/git`);
- in what another shell runs: `bash -c "…"`, `bash <<EOF`, `cat <<EOF | bash`, `pwsh -Command`, `cmd /c`, `eval "…"`.

A redirection and its file are not arguments (`git push origin 2>&1` is a bare push). Git's own variants read alike: `HEAD:heads/main`, `--git-dir` and repeated `-C`, a shortened long option (`--no-verif`, `--delet`), clustered short flags (`-qd`).

It follows `cd`, `pushd`/`popd`, `Set-Location`, `git -C`, compound commands (a `cd` inside `( … )`, or in a list sent to the background with `&`, ends with it; after an `if`, a loop, a `case` or a function body, which may not have run, what follows is judged both with and without the block's `cd` or switch, and refused if either is, `scopes.mjs`), heredocs (a commit message is not a command; `<<-` closes on a tab-indented delimiter, and a `<<` inside quotes or a `<<<` here-string opens nothing), Git Bash paths on Windows, and `git.exe`/`gh.exe`. A payload that does not parse, or an unknown tool, lets the command run; an error while reading a command line (nesting past 64 levels of `$( … )`, a stack overflow, a bug) refuses it when the line names `git`, `gh`, `wrangler`, a skill install, or a declared CLI or script (`fail-closed.mjs`), and lets any other run. It is a guard against forgetting, not a security boundary.

## Protected checkouts

```json
{ "protectedCheckouts": ["C:/Users/me/Projects/my-app", "/home/me/projects/api"] }
```

in `~/.config/agent-config/git-guard.json`. `GIT_GUARD_CONFIG` overrides the path; `~/.claude/git-guard.json` is read when the new file is absent, for people coming from claude-code-config. A file that exists but cannot be read or parsed is refused as its own case: every line that names git, gh or wrangler, and every MCP call to a tool whose name or server matches `cloudflare`, is blocked with a message naming the file and the parse error (fix or move the file; an agent must not edit it unless asked), and every other command still runs. A missing file means no config.

The file is per machine and stays out of git. A listed folder matches by its real path, so a symlink or a wrong-case spelling on macOS finds the same checkout; two spellings that differ in case are also read as one on Windows, and on any filesystem the guard finds to ignore case (it checks whether the folder answers to its own name in flipped case, once per process: WSL's `/mnt/c`, an ext4 casefold folder). On a case-sensitive one, `App` and `app` are two checkouts.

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

## Protected databases

A production database is reached by a connection string, and also by `wrangler d1 execute <name> --remote`, which runs whatever SQL it is given against live data, and by the Cloudflare MCP tools, which hold the account's login. List each one, in the same file:

```json
{
  "protectedDatabases": [
    {
      "provider": "cloudflare-d1",
      "names": ["<database name>", "<database id>"],
      "binding": "DB",
      "environments": ["production", "default"],
      "scripts": ["db:prod", { "name": "migrate", "args": ["--env", "production"] }]
    }
  ],
  "protectedDatabaseMcpTools": "cloudflare"
}
```

- **`names`** (required, at least one): the database's name and id. **`provider`** is required and is `cloudflare-d1` for now; an entry without it, or with no names, is skipped, as are bad optional parts (a non-string binding, a script without a name).
- **`binding`** and **`environments`**: wrangler takes a binding name where it takes a database. The binding is the protected database when `--env` (or `-e`) is one of `environments`; `default` stands for no `--env`. An `--env` the shell expands at run time is read as protected.
- **`wrangler d1 …` is refused when it names a protected database and reaches its remote.** `execute`, `export` and `migrations` act on the local database unless `--remote` is given (`--remote=false` and `--remote false` are local, and so is `--local=false`: wrangler 4.176.0's `execute`, `export` and `migrations` handlers reach the remote only for `--remote` or `--preview`, whatever `--local` says); every other subcommand that takes a database (`info`, `delete`, `time-travel`, `insights`, and any future one) is always remote. Allowed: `--local`, the default of the first three, a plain `--preview` (or `--preview=true`, `--preview true`) on `execute` and `migrations`, the only two subcommands with a preview database (`--preview=false`, an expanded value, or `--preview` on `delete`, `info`, `export` and the rest does not exempt the call), any other database, `list`, `create`, `insights` with no name, help. A database word the shell expands at run time (`$DB`, `$(cat db)`) is read as protected, and so is a bare `$FLAGS` after the database, which could be `--remote`. Flags are read from all of wrangler's arguments, before `d1` as well as after (`wrangler --remote d1 execute …`). A flag's value (`--command`, `--file`) is never read as the database. The environment comes from `--env`/`-e`, and without one from a `CLOUDFLARE_ENV=<value>` assignment in front of the call (also behind `env` or `npx`; wrangler 4.176.0 reads it for every command as `args.env ?? CLOUDFLARE_ENV`); an expanded value is read as protected. Without either, the hook's own `CLOUDFLARE_ENV` (the session's environment) is used before `default`. Any mention of `CLOUDFLARE_ENV` on the line (`export "CLOUDFLARE_ENV=…"`, `unset`, `printf -v`, `read`, `declare`, `env -u`, `$env:`, `Set-Item "Env:…"`, `SetEnvironmentVariable`, an assignment word, `${CLOUDFLARE_ENV:=…}`, a quoted name, a heredoc fed to a shell) makes the value unknown, whatever the syntax; the exceptions are a mention only in a message argument of `git` or `gh` (`-m`, `--message`, `-F`, `--file`, `--body`, `--title`, outside a `$( … )` in it) and a heredoc that is one: fed to `git` or `gh` (`-F -`, `--body-file -`) or, inside a message's `$( … )`, to `cat` (`env-mentions.mjs`). Any other heredoc body that names the variable counts, whatever reads it (`cat`, a `while read … done <<EOF` loop, `source`); a message holding a `$`-expansion that names the variable (`${CLOUDFLARE_ENV:=x}`) still counts. An expanded word in the database slot, or as the second word of `migrations`/`time-travel` (`execute $F acme-prod`), could be `--remote`, so the call is refused when any other word names a protected database. An `export CLOUDFLARE_ENV=…` on an earlier line or segment is not carried over, and neither is a value wrangler loads from a `.env` file (accepted limits).
- **Where it is found** is where the environment rule finds a declared CLI (`call-scan.mjs`): behind `npx`, `bunx`, `pnpm dlx`, `npm exec`, wrappers, `$( … )`, shell strings, heredocs and continuations, with `wrangler@4`, a path, `.exe`, `.cmd` or `.ps1` (also for the CLIs the environment rule declares). A `--` straight after the CLI's word belongs to the runner (`npm exec wrangler -- d1 …`, `npx`, `pnpm dlx`, `yarn dlx`, `bunx`), so the flags after it are the CLI's; on a direct call (`wrangler -- d1 …`) it is not a runner's, and the flags after it are left unread, so the environment is the default one.
- **`scripts`**: `npm|pnpm|yarn|bun run <script>` (and npm's `run-script`, `rum`, `urn`, and `yarn <script>`, `pnpm <script>`) is refused for a listed script. With no run verb, npm reads a lifecycle word (`test`, `start`, `stop`, `restart`, `t`, `tst`) as the script only when it is the first word, so `npm test db:prod` is a call to `test`; yarn, pnpm and bun also take a bare script after a subcommand or a package (`yarn workspace app db:prod`), so every word is a candidate and `pnpm db:prod test` or `yarn test db:prod` is refused when `db:prod` is listed. `bun test` is bun's own test runner and never a script. A script given as `{ "name", "args" }` is refused only when the call carries those arguments in a row (`--env production`, `--env=production`, `-e production`, `-e=production` and `-eproduction` read alike, in the call and in the entry, before or after `--`; a value the shell expands counts as a match; any other alias, such as `-p` for `--prod`, has to be listed as its own entry). A listed name that is only an argument to something else (`npm install db:prod`) is not a call.
- **Cloudflare MCP tools** (Claude Code and Cursor; Cursor's payload is an MCP call only when its `hook_event_name` is `beforeMCPExecution`, any other is read as a shell command): a tool whose name matches `protectedDatabaseMcpTools` (a case-insensitive regular expression; default `cloudflare`, which covers `mcp__cloudflare__execute` and `mcp__claude_ai_Cloudflare_Developer_Platform__d1_database_query`; Cursor's name is `<server>__<tool>`, and its server's `url` or launch `command` are tested against the pattern too; a server whose key lacks "cloudflare" and whose URL does not either, such as one named `cf`, needs `protectedDatabaseMcpTools` set to match its name for a database *name* to be read) is refused when any string value or key in its input (a JSON string input is parsed first) holds a listed name or id as a whole identifier (`acme-prod` in code, `database_id`; `acme-prod-copy` is another database). A listed database *id* (a UUID) is refused in the input of any MCP tool, whatever its name or server, since it appears nowhere by accident; names are words that can appear elsewhere, so they are read only in the tools the pattern picks. With no `protectedDatabases` the call passes after one config read. The Claude Code matcher is `Bash|PowerShell|mcp__.*`, so the pattern in the config decides which MCP tools are read; the global installer widens an older `Bash|PowerShell` entry, and adds Cursor's `beforeMCPExecution` next to its `beforeShellExecution`. Copilot and Antigravity: not read, because their hook documentation lists no MCP event (Copilot's `preToolUse` takes any tool name but its arguments are untyped there); turn the Cloudflare connector off, or deny its tools, in those tools.
- **Verified against** wrangler 4.176.0's `wrangler d1 --help` and each subcommand's help (the `--local`, `--remote` and `--preview` flags and which are the default), 2026-12-20.

Like the environment rule it reads one command line: a SQL file, a script, or code that builds the database name from pieces (`"acme-" + "prod"` in an MCP call's code) is not read.

## Accepted limits

The guard reads one command line, not what a program later runs, so these stay open by design:

- **Scripts, aliases, a function defined earlier, a variable or an array holding a command (`$CLI up`, `args=(git push); "${args[@]}"`), and for the environment and database rules `eval`**: the line that reaches the hook names none of them as the command, and what a script or alias expands to never passes through it. Closing this would mean reading files and shell state, which is a sandbox's job, not a hook's.
- **Cost**: every shell command spawns the hook and reads `git-guard.json` before the `git|gh` check. Measured on macOS, 50 runs of `ls -la`: process start is 60 to 100 ms with or without the file, and the config read, rule loading and check take about 0.2 ms in process, far under the 5 ms line, so there is no cache. Revisit if the config grows large.
- **Words are read after quote removal**: `tokens()` strips quote pairs and escapes anywhere in a word (`m''ain`, `ma\in` and `$'main'` are all `main`), and a pushed ref that still holds a quote, backslash, backtick or an escape it cannot decode afterwards (an unmatched quote, `$'ma\qin'`) is read as trunk, since the shell could turn it into anything. A remote written as a Windows path is the first argument and is not read this way. Bash `$'…'` strings (where `\'` is an escaped quote) and, under the PowerShell reading, a backtick escape and `@'…'@` / `@"…"@` here-strings are skipped as text; a here-string is recognised only when its opener ends the line.
- **Substitutions in double quotes are read by the git rules too**: the text inside the `$( … )` and backticks of a double-quoted string, and inside a PowerShell `@"…"@` here-string, is checked as a command of its own (`echo "$(git push --force origin main)"`), by the same extractor the environment and database rules use (`quote-scan.mjs`, `substitutions.mjs`). A `$( … )` opens its own quoting context, as in the shell: inside it, double quotes nest (`"$(git push -f origin "main")"` is refused), a `)` in quotes, a comment or a `case` pattern does not end it, and a heredoc body is skipped to its terminator when its delimiter is quoted (`<<'EOF'`, `<<"EOF"`, `<<\EOF`), so the default commit form `git commit -m "$(cat <<'EOF' … EOF )"` is allowed whatever quotes, backticks or `$( … )` its text holds; an unquoted delimiter's body is expanded by the shell, so its `$( … )` and backticks are read as commands. `case` and `esac` count only in command position (`echo case` is a word). Single-quoted strings, `@'…'@` here-strings and an escaped `\$(` stay text; escape marks are counted in pairs, so `\\$(` (two backslashes; in PowerShell two backticks) is a live substitution. A PowerShell backtick is an escape, so only `$( … )` runs there. A substitution that never closes is read to the string's end as a command (fail closed). A bare `$( … )` or backtick pair outside any quote (`echo $(git push -f origin main)`, `x=$(…)`) is read the same way. Each substitution lists only the ones directly in it and reading its text again finds the rest, and a text already read in the same folder and on the same branches isn't read again. A line nested past 64 levels, one whose git calls take more than 8 seconds to read, one that could go more than 64 ways, or one whose commands (heredoc bodies aside) pass 50,000 characters and name a declared CLI, `wrangler` or a listed script, is refused: a hook that outlasts its timeout would let the command run. A backtick body is unescaped as bash does before it is read (`` \` `` is a backtick, `\\` a backslash, `\$` a dollar sign), so a backtick pair nested in another is read. The `<<EOF` bodies of a line that holds no substitution around them are read too (`splitSegments` drops them, so `heredocSubstitutions` in `substitutions.mjs` scans the whole line for the unquoted-delimiter ones), and so is a heredoc inside a bare `$( … )`, and what `<( … )` and `>( … )` run.
- **Comments**: an unquoted `#` at the start of a word (bash and PowerShell) hides the rest of its line, so `git status # "$(git push --force origin main)"` is allowed. `a#b`, `$#` and a `#` inside quotes are not comments.
- **Push flags that take a value** (`-o`/`--push-option`, `--repo`, `--receive-pack`, `--exec`) have that value skipped before refs are read, so `git push origin feat -o "description=it's done"` is allowed (`push-args.mjs`). A short cluster takes the next word only when its first `o` is its last character: `-ofoo` carries its own value.
- **PowerShell doubled quotes** are one literal quote: `'it''s'` is `it's` and `"say ""hi"""` is `say "hi"`. Bash has no such form, where `'it''s'` is `its`.
- **Forms left open on purpose.** Each needs a command built to get past the guard, or can't be read from the line, and reading it would cost more parser or refuse common commands. A push that gets through one of them is stopped only by branch protection on the remote, where the repo has it:
  - **Git rules**: a pushed ref the shell expands (`git push origin "$BRANCH"` is common, and nothing in the line says it is trunk), or one `xargs` adds; a commit in a folder the shell works out at run time (`cd "$REPO" && git commit`): its branch cannot be read, so only a push that names `main` or `master` is refused there; a loop body that commits before its own `cd` or switch, where only the second pass is on trunk; a plain `cd` or switch after `&&` or `||` (`[ -d app ] && cd app; git commit`), read as having run; a repository named by `GIT_DIR`; text piped to a shell (`echo "git push" | sh`); a runner not in `programs.mjs`; an extglob in a `case` pattern (`@(a|b))`), whose `)` ends a substitution early; `git push --repo <remote> <ref>`, where the ref is read as the remote.
  - **PowerShell**: a `)` in a `<# … #>` comment inside a substitution; a here-string opener glued to an argument (`--m=@'`), which PowerShell reads as an ordinary quote.
  - **Environment and database rules**: a CLI name or flag split by quotes or escapes (`wran''gler`, `"--rem"ote`) or built at run time (`--$X`), since these rules read words as written; some spellings of a `CLOUDFLARE_ENV` change (after a comment that ends in a backslash, in the second heredoc of a line, or under a heredoc delimiter holding `-` or `.`).
- **Known gaps, to be fixed** ([#103](https://github.com/juanagu/agent-config/issues/103)): the folder or branch is misjudged after an `if` whose condition is a `cd` or switch that failed, a `cd -` after an `eval` that moved, a shell script behind `env -C` or `sudo --chdir`, and `--git-dir` naming another repository in a served checkout; a function that commits is judged where it is defined, not where it is called.
- **Shell forms not yet covered** will turn up. Each is a test in `environments.test.mjs` or `databases.test.mjs` (or `git-guard.test.mjs` for the git rules) first, then the fix; a false refusal of a common command (a commit, a PR body, help) comes before a new bypass.

Line continuations are joined where a line is split (`segments.mjs`), where quotes, escapes and heredoc bodies are known, for the git rules and the environment rule alike: in the Bash tool an unescaped backslash-newline is removed outright, as bash does (not inside single quotes or a heredoc body); in the PowerShell tool a backtick-newline reads as a space and a backslash is a path separator, never a continuation. Cursor and Antigravity do not say which shell runs. On Windows, where it is usually PowerShell, their commands are checked both ways, as bash and as PowerShell, and refused if either reading refuses; elsewhere they are read as bash only, since a PowerShell reading would split a bash string at an escaped quote and refuse what bash runs. A `-c` or `-Command` string is read by the shell named before the flag.

## One core, one adapter per tool

`check(command, cwd, shell)` knows git and shells and nothing about any tool; the protected-environment rule is `environments.mjs`, the protected-database rule `databases.mjs` (shell) and `database-mcp.mjs` (MCP tools), both reading command lines through `call-scan.mjs`, and the config file `config.mjs`. `main()` reads stdin, picks the adapter named by `--tool`, and answers in that tool's dialect:

| `--tool` | Reads the command from | Answers a block with |
| --- | --- | --- |
| `claude` (default) | `tool_input.command` when `tool_name` is `Bash` or `PowerShell`; `tool_input` whole when it starts `mcp__` | exit 2, reason on stderr |
| `cursor` | `command`; `hook_event_name`, `tool_name`, `tool_input` and `mcp_server_name` for `beforeMCPExecution` | `{"continue":true,"permission":"deny","user_message":…,"agent_message":…}` |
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
