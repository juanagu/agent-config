# How agent-config is put together

One source, four tools. This page is the contract every file in the repo follows; the README says what the repo is for, this page says where each piece lives and how it reaches each tool.

## The repo root is the drop-in

The repository root is laid out exactly as a project that uses it: copy `AGENTS.md`, `CLAUDE.md`, `.agents/`, `.claude/`, `.cursor/` and `.github/hooks/` plus `.github/agents/` into a project and every supported tool finds its files where it expects them. The repo's own sessions read the same files, so they cannot drift from what a user gets.

```
agent-config/
├── AGENTS.md                 the standards; the one file every tool reads
├── CLAUDE.md                 Claude Code: imports AGENTS.md, adds Claude-only notes
├── .agents/                  shared by Cursor, Copilot and Antigravity CLI
│   ├── skills/<name>/        skills, Agent Skills standard (canonical copy)
│   ├── hooks/git-guard/      the git guard: core + one adapter per tool
│   ├── hooks/audit-nudge/    the weekly dependency-audit reminder (session start)
│   ├── hooks/disk-nudge/     the low-disk-space warning (session start; sibling-notice.mjs beside it is shared with the other nudges)
│   ├── hooks/mode-nudge/     names a poc or enterprise project's mode (session start)
│   ├── hooks/mode.mjs        resolves the mode (AGENTS.md, Modes) for the guard, the mode nudge and the installer
│   ├── hooks.json            Antigravity CLI hook registration    (generated)
│   └── agents/<name>.md      Antigravity CLI subagents             (generated)
├── .claude/
│   ├── settings.json         Claude Code hook registration         (generated)
│   ├── agents/<name>.md      Claude Code subagents                 (generated)
│   └── skills/<name>/        copies of .agents/skills, no evals    (generated)
├── .cursor/
│   ├── hooks.json            Cursor hook registration              (generated)
│   └── agents/<name>.md      Cursor subagents                      (generated)
├── .github/
│   ├── hooks/git-guard.json  Copilot hook registration             (generated)
│   └── agents/<name>.agent.md  Copilot custom agents               (generated)
├── agents/<name>.md          SOURCE of every agent, tool-neutral frontmatter
├── agents/evals/<name>/      each agent's behavioural evals and routing cases (not installed)
├── scripts/build.mjs         writes every file marked (generated)
├── scripts/install.mjs       copies into a project, or links into a tool's user folders
├── bin/bootstrap.mjs         `npx -y github:juanagu/agent-config`
├── templates/                CI workflow, pre-push hook, feature map generator and docs check for a new repo
├── docs/                     this page, per-tool guides, compatibility matrix, ADRs
└── tests/                    everything above is checked; `npm test`
```

`npm run build` regenerates every file marked (generated). `npm test` fails when a generated file is stale, so a change to `agents/` or to the hook registration is made in the source and built, never edited in a tool folder.

## What each tool reads

| Piece | Claude Code | Cursor | GitHub Copilot | Antigravity CLI |
| --- | --- | --- | --- | --- |
| Standards | `AGENTS.md` natively (v2.1.277+), or through `CLAUDE.md`'s `@AGENTS.md` import | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` |
| Skills | `.claude/skills/` | `.agents/skills/` | `.agents/skills/` | `.agents/skills/` |
| Agents | `.claude/agents/*.md` | `.cursor/agents/*.md` | `.github/agents/*.agent.md` | `.agents/agents/*.md` |
| Hook registration | `.claude/settings.json` → `hooks.PreToolUse` | `.cursor/hooks.json` → `beforeShellExecution`, `beforeMCPExecution` | `.github/hooks/git-guard.json` → `preToolUse` | `.agents/hooks.json` → `PreToolUse` |
| Hook code | `.agents/hooks/git-guard/` | same | same | same |
| Dependency-audit, disk-space and mode nudges (user level) | `~/.claude/settings.json` → `hooks.SessionStart` | `~/.cursor/hooks.json` → `sessionStart` | `~/.copilot/hooks/audit-nudge.json`, `disk-nudge.json` and `mode-nudge.json` → `sessionStart` | `~/.gemini/config/hooks.json` → `SessionStart` |
| Mode | `.agents/mode.json` in the project, else `~/.config/agent-config/mode.json` | same | same | same |
| Merge autonomy | `"autonomy"` in the project's `.agents/mode.json` only, with or without a `mode` (ADR 0010) | same | same | same |

Cursor and Copilot also read `.claude/agents/` and `.claude/skills/`; the per-tool folders exist so that each tool gets frontmatter in its own dialect (Cursor's `readonly`, Copilot's `tools` list) and so a name conflict resolves predictably: a tool's own folder wins.

`docs/compatibility.md` holds the matrix with the documentation each row was verified against and the date.

## Agents: one source, four dialects

`agents/<name>.md` is the source. Its frontmatter is tool-neutral:

```yaml
---
name: backend-engineer
description: One paragraph: what it is for, when to dispatch it, what it is not for.
tier: implementation        # judgment | implementation
access: write               # read | write   (write = may edit files and run state-changing commands)
effort: medium              # low | medium | high  (optional; Claude Code only today)
color: green                # optional; Claude Code only today
---
```

The body is the system prompt, written in the neutral vocabulary of `AGENTS.md`'s "Vocabulary" section: *standards* for `AGENTS.md`, *agent* for a subagent, *skill*, *review pass*, *load the skill*. It never names a tool-specific command, path or built-in tool.

`scripts/build.mjs` maps the frontmatter:

| Neutral | Claude Code `.claude/agents/` | Cursor `.cursor/agents/` | Copilot `.github/agents/*.agent.md` | Antigravity `.agents/agents/` |
| --- | --- | --- | --- | --- |
| `tier: judgment` | `model: opus` | `model: inherit` | *(omitted; the picker's model)* | `model: pro` |
| `tier: implementation` | `model: sonnet` | `model: inherit` | *(omitted)* | `model: inherit` |
| `access: read` | `tools: Read, Glob, Grep, Bash, Skill` | `readonly: true` | `tools: [search, runCommands]` | *(omitted; inherits)* |
| `access: write` | `tools: Read, Glob, Grep, Edit, Write, Bash, Skill` | *(omitted)* | `tools: [search, edit, runCommands]` | *(omitted; inherits)* |
| `effort`, `color` | passed through | dropped | dropped | dropped |
| `name`, `description` | passed through | passed through | passed through | passed through |

Why tiers and not model names: a model name goes stale in months and means nothing to another tool. A tier says what the call costs when it is wrong (`AGENTS.md`, Agents). `model: inherit` on Cursor and the omission on Copilot mean the agent runs on whatever the user picked; the tier stays in the source's frontmatter, so a user who wants to pin a model edits `scripts/build/targets.mjs` once rather than fourteen files.

`access: read` keeps an agent from editing, not from running: on Claude Code and Copilot it still has a shell, which is how `ui-ux-expert` launches an app and drives it. It also has to open its captures as images: Claude Code's `Read` does, and on Copilot that is unchecked ([copilot.md](copilot.md)). Cursor's `readonly` also refuses state-changing shell commands, so there the expert reviews designs and reports live QA as blocked ([cursor.md](cursor.md#gotchas)). What a project needs for that QA (a browser, an emulator, a simulator, the test runner) comes from the project and the machine; the build grants nothing extra.

## The git guard: one core, one adapter per tool

`.agents/hooks/git-guard/git-guard.mjs` reads the hook payload on stdin, decides, and answers in the dialect named by `--tool`:

| `--tool` | Reads the command from | Shell tool filter | Denies with |
| --- | --- | --- | --- |
| `claude` (default) | `tool_input.command` | `tool_name` ∈ Bash, PowerShell | exit 2, reason on stderr |
| `cursor` | `command` | *(event is shell-only)* | exit 0, `{"continue":true,"permission":"deny","user_message":…,"agent_message":…}` |
| `copilot` | `toolArgs.command`, or `tool_input.command` | `toolName` ∈ bash, powershell (or `tool_name` Bash) | exit 0, `{"permissionDecision":"deny","permissionDecisionReason":…}` |
| `antigravity` | `toolCall.args.CommandLine` | `toolCall.name` = run_command | exit 0, `{"decision":"deny","reason":…}` |

The working directory comes from `cwd` (Claude, Cursor, Copilot) or `toolCall.args.Cwd`, then `workspacePaths[0]` (Antigravity). The decision itself, `check(command, cwd)`, is tool-agnostic; the adapters are the only place a tool's payload shape appears. An unreadable payload lets the command run; an error while reading a command line refuses it when it names `git`, `gh`, `wrangler` or a declared CLI (`docs/git-guard.md`).

Protected checkouts (the ones serving a dev server) and protected environments (`environments.mjs`: a declared CLI may not act on them) are listed in `~/.config/agent-config/git-guard.json`; `GIT_GUARD_CONFIG` overrides the path, and the legacy `~/.claude/git-guard.json` is read when the new file is absent.

## Installing

`scripts/install.mjs` has two modes, both table-driven from `scripts/install/targets.mjs`:

- **project** (`--project <dir>`, default the current directory): copies the drop-in files for the chosen tools (`--tool` repeatable; default all four) into the project, skipping `evals/` and `*.test.mjs`. A hook registration file the project already has (`.claude/settings.json`, `.cursor/hooks.json`, …) gets the git-guard entry merged in, or an older git-guard entry re-pointed; any other file that differs is reported as a conflict and left alone unless `--force`.
- **global** (`--global`): links the clone into each tool's user folders where the tool documents one (Claude Code `~/.claude/`; Cursor `~/.cursor/`; Copilot `~/.copilot/`; Antigravity `~/.gemini/…`): one entry per agent and per skill, so the user's own stay beside them; the hook registration merged into the tool's user-level hooks file with an absolute command, re-pointing an entry from an older install; for Claude Code, the `attribution` keys the user has not set, so commits and PRs are never credited to it (a value the user set is kept, and an `includeCoAuthoredBy` set either way stands in for all of them); the weekly dependency-audit nudge as a session-start hook (offered, yes by default, `--no-audit-nudge` to decline; global mode only, because the date it reads belongs to the machine); the low-disk-space nudge the same way (`--no-disk-nudge` to decline; it reads the free space of the home drive and the last-docker-prune stamp, nothing else); the mode nudge, essential, so `--no-optional` adds it too (`--no-mode-nudge` to decline; it reads the project's `.agents/mode.json` and the machine default, nothing else); the machine's default mode, startup or enterprise, asked while `~/.config/agent-config/mode.json` is missing or names no mode (`--mode` answers it; poc is refused there, ADR 0007); a copy of `AGENTS.md` where the tool reads a user-level standards file, refreshed while the user has not edited it (its hash is kept in `~/.config/agent-config/config-install.json`). Cursor has no user-level standards file (its User Rules live in the app's settings), so the installer prints the paste-in instruction instead. Last, it warns when git's global `user.email` (read with `--includes`) is unset or a machine default (no `@`, no dot in the domain, or a `.local` or `.localdomain` one), with the command that sets the GitHub noreply address, filled in when `gh` knows the account; it never runs it or writes `~/.gitconfig`, and skips the check when `user.useConfigOnly` is set.

`bin/bootstrap.mjs` is the `npx` entry point: clones a permanent copy (default `~/Projects/agent-config`), or fast-forwards it, then runs that copy's installer.

## Vocabulary across tools

| In this repo | Claude Code | Cursor | GitHub Copilot | Antigravity CLI |
| --- | --- | --- | --- | --- |
| standards | `CLAUDE.md` / `AGENTS.md` | `AGENTS.md`, rules | `AGENTS.md`, instructions | `AGENTS.md`, rules |
| agent | subagent | subagent | custom agent | custom subagent |
| skill | skill | skill | skill | skill (also a `/` command) |
| dispatch an agent | Agent tool | `/name` or delegation | `@name` or handoff | `invoke_subagent` / `@name` |
| review pass | `/code-review <level>` | `code-reviewer` agent | `code-reviewer` agent | `code-reviewer` agent |
| hook | `PreToolUse` on `Bash` | `beforeShellExecution` | `preToolUse` on `bash` | `PreToolUse` on `run_command` |
