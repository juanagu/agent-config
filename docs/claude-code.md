# Claude Code

What agent-config gives a Claude Code session, how to install it, and how to check it loaded.

## Install

**In one project** (committed, shared with the team):

```sh
npx -y github:juanagu/agent-config -- --project . --tool claude
```

This writes `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `.claude/agents/`, `.claude/skills/`, and `.agents/hooks/git-guard/`. If the project already has a `CLAUDE.md`, the installer leaves it and tells you to add the line `@AGENTS.md` to it.

**For every project on this machine** (links `~/.claude` into a clone):

```sh
npx -y github:juanagu/agent-config -- --global --tool claude
```

It clones the repo to `~/Projects/agent-config` (or fast-forwards it), then: adds a one-line `@` import at the top of `~/.claude/CLAUDE.md` (the rest of the file is yours), links each agent into `~/.claude/agents/` and each skill into `~/.claude/skills/` (one entry each, so your own agents and skills stay beside them), creates `~/.claude/settings.json` from a template when it is missing (otherwise offers the git guard hook, or re-points an entry from an older install), adds the `attribution` keys you have not set, offers the weekly dependency-audit nudge as a `SessionStart` hook (yes by default; `--no-audit-nudge` declines) and a low-disk-space warning the same way (`--no-disk-nudge`), adds the mode nudge (`--no-mode-nudge` declines), asks for this machine's default mode while none is set (`--mode` answers it), offers Context7 for library docs (see below), and checks git's global `user.email` ([architecture](architecture.md#installing) has the details). Re-running updates everything. Flags: `--yes`, `--no-optional`, `--help`.

Then start a new session: hooks and agents are read at session start.

## What loads where

| Piece | Path | Notes |
| --- | --- | --- |
| Standards | `CLAUDE.md` → `@AGENTS.md` | Claude Code v2.1.277+ also reads `AGENTS.md` on its own when no `CLAUDE.md` exists; the import makes both cases identical. |
| Agents | `.claude/agents/*.md` | `model: opus` for judgment-tier agents, `sonnet` for implementation; `tools`, `effort` and `color` set. Run `/agents` to list them. |
| Skills | `.claude/skills/*/SKILL.md` | Generated copies of `.agents/skills/`. Type `/` to see them. |
| Git guard | `.claude/settings.json` → `hooks.PreToolUse` | Matches `Bash|PowerShell|mcp__.*` (the MCP part is the protected-database rule, which picks its tools by name from `git-guard.json`); blocks with exit 2 and the reason on stderr. `/hooks` shows it. |
| Disk-space nudge | `~/.claude/settings.json` → `hooks.SessionStart` (global install only) | Matcher `startup`. Prints one line telling Claude to report the free space, run the `docker-reclaim` skill's report and prune only if Docker's images or build cache are the cause, when the home drive, or the drive holding a Docker Desktop disk image moved off it (read from Docker Desktop's settings file on Windows, macOS and Linux), has under 20 GB free (`AGENT_CONFIG_DISK_MIN_GB` changes it), nothing otherwise; also reads the last-docker-prune stamp (`AGENT_CONFIG_DOCKER_PRUNE_STAMP` changes its path) for the date shown in its text; it never silences the nudge. |
| Dependency-audit nudge | `~/.claude/settings.json` → `hooks.SessionStart` (global install only) | Matcher `startup`. Prints one line telling Claude to run `/dependency-audit` when the last run is missing or a week old, nothing otherwise; never fails or touches the network. |
| Mode nudge | `~/.claude/settings.json` → `hooks.SessionStart` (global install only) | Matcher `startup|clear|compact`, so a cleared or compacted context hears it again. Names the project's mode when it is poc or enterprise (reading `.agents/mode.json` as committed on trunk), says a mode file is broken or a change to it is not on trunk yet, and names a merge autonomy grant; nothing for startup without one. Finds the project from the payload's `cwd`, then `CLAUDE_PROJECT_DIR`. |

## Using it

- **Dispatch an agent**: Claude does it itself when a task matches an agent's description; or say "use the `designer` agent for this".
- **Live visual QA**: `ui-ux-expert` runs the app itself, through its shell ([below](#live-visual-qa)).
- **Review pass**: `/code-review medium` (or `low`, `high`). The `code-reviewer` agent exists for the other tools; in Claude Code prefer the command, it has verified verdicts built in.
- **Skills**: `/decide-or-ask`, `/open-pr`, `/merge-gate`, `/resolve-pr-comments`, `/retro`, `/feature-map-backfill`, `/repo-onboarding`, `/guardian`, `/guardian-setup`, `/dependency-audit`; the `*-architecture` skills load on their own when you work in that stack.
- **Protected checkouts**: list the checkouts that serve a dev server in `~/.config/agent-config/git-guard.json`:

  ```json
  { "protectedCheckouts": ["C:/Users/me/Projects/my-app"] }
  ```

- **Protected databases**: list each production Cloudflare D1 database under `protectedDatabases` in the same file (`docs/git-guard.md`).
- **Protected environments**: declare each hosting CLI under `protectedEnvironments` in the same file (`docs/git-guard.md`). For a connector to the same provider, deny the whole server in `~/.claude/settings.json`, reads included, since its reads can return secrets: `"permissions": { "deny": ["mcp__<server>"] }`. `/mcp` shows the server's name.

## Library docs

The standards send an agent to current library docs before it codes against an API that may have moved. Context7 serves them as an MCP server. The global install offers it (no by default, since queries leave the machine; `--context7` or `--yes` accepts): it registers the server user-scoped over its remote endpoint (no local `npx`) and adds `mcp__context7__*` to the allow list in `~/.claude/settings.json`. With the server already there (user scope in the active `.claude.json`, or the enabled plugin, whose rule is `mcp__plugin_context7_context7`), it offers the allow rule alone, yes by default; a server in one project's `.mcp.json` or local scope does not count, so the user-scoped one is still offered. The two questions are answered separately and kept separately, and `--no-context7` declines both. Without the `claude` CLI on PATH, or with `--home` naming a directory other than your home, it prints the command instead:

```sh
claude mcp add --scope user --transport http context7 https://mcp.context7.com/mcp
```

It works without a key at a lower rate limit. With a key from context7.com, remove the server and add it again with `--header "CONTEXT7_API_KEY: <key>"`; it lands in `~/.claude.json`, never in a repo. Queries go to Upstash, so keep project details and secrets out of them. `claude mcp list` shows `context7` as connected.

Don't use Context7's own setup (`npx ctx7 setup`) on top: it writes `~/.claude/rules/context7.md` and a `context7-mcp` skill, which tell the agent to always query Context7, against the standards' order (the package's bundled docs first, skip APIs that haven't moved), and repeat the usage steps the server already sends. The installer names them when it finds them; delete both.

## Live visual QA

`ui-ux-expert` gets `Read, Glob, Grep, Bash, Skill`: `Bash` launches the app and drives it, `Read` opens the captures as images. What the machine needs:

- **Web**: Google Chrome and a Playwright install, the project's or one in the scratchpad, launched with `channel: 'chrome'`. This is the default: it runs a clean profile, without your logins.
- **iOS**: Xcode with a simulator runtime. `xcrun simctl` boots, installs, sets appearance and text size and captures; `xcodebuild test`, `flutter test integration_test -d <id>` or Maestro taps and types. VoiceOver isn't in the simulator: it needs a device.
- **Android**: the Android SDK with an AVD. `emulator` and `adb` don't have to be on the `PATH`; name the SDK's folder in the run recipe when they aren't.

A missing one is reported as `BLOCKED` for that target. Allow the commands your project uses in its `.claude/settings.json`, or a run in the background is refused and reports `BLOCKED` too.

**[Claude in Chrome](https://code.claude.com/docs/en/chrome) is not available to it as installed**: the agent's `tools` list names no MCP server, and an allowlist is all a subagent gets. It would also act in your own Chrome, with your logins. To use it anyway, start with `claude --chrome` and add `mcp__claude-in-chrome__*` to `tools` in a copy of the agent in your project's `.claude/agents/`, not in the build's table, which would give it to every read-only agent.

Claude picks the agent from the request and the descriptions, so a pick can be wrong. To see what ran, look for `Agent` calls in the transcript, or log the `SubagentStart` hook's `agent_type`; that hook can't stop a launch. If it starts on work with no visible effect, say so and correct the description, rather than adding a keyword filter.

## Session effort

Agents carry their own `effort` (`medium` in both tiers, except `security-engineer` on `high` and `technical-writer` on `low`); the main session's comes from your user settings, which agent-config doesn't manage because the key names a model ID that goes stale. The standards keep the session at medium, so set it once in `~/.claude/settings.json`, under each model you run:

```json
"modelSettings": {
  "claude-opus-5-6": { "effortLevel": "medium" },
  "claude-sonnet-5-6": { "effortLevel": "medium" }
}
```

Why medium: on FrontierCode 2.0, [Anthropic's release figures](https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6) put Opus 5.6 at 56% on medium against 57.6% on xhigh, and Sonnet 5.6 at 47% against 52.1%, and each step up costs more per task. Raise one dispatch or session for a stated reason (`AGENTS.md`, Agents).

Why `security-engineer` is on high: it runs rarely, and a missed hole costs far more than triaging a false alarm. In [CodeRabbit's review tests](https://www.coderabbit.ai/blog/claude-opus-sonnet-5-6-code-review), Opus 5.6 caught 85.1% of critical bugs on high against 80.7% on medium; they are general bugs, not a security benchmark, and xhigh did worse (78.1%), so don't go past high. `code-reviewer` stays on medium: it runs on every PR, all known issues move less (75.5% against 73.8%), and comments get noisier as effort rises.

**Medium assumes the 5.6 models.** The agents name `opus` and `sonnet`, which mean Opus 5.6 and Sonnet 5.6 from Claude Code v2.1.354 on, and later than that on Enterprise plans (an admin turns them on) and some cloud providers. Opus 5.5 loses far more on medium (31% on the same benchmark), so run `claude update` first. Where `opus` is still 5.5, keep high: `"claude-opus-5-5": { "effortLevel": "high" }` for the session, and `effort: high` on the judgment agents, in a fork's `agents/` ([customizing](customizing.md)) or, in a project install, in its `.claude/agents/`. Don't edit the installed clone: an update refuses to run over uncommitted changes.

When the model changes, move the key to the new ID and check the choice against the new figures.

## Check it worked

- `/memory` shows `AGENTS.md` (through `CLAUDE.md`) under memory files.
- `/agents` lists `architect-engineer`, `designer`, `ui-ux-expert`, `code-reviewer` and the rest.
- `~/.claude/settings.json` has `"attribution": {"commit": "", "pr": "", "sessionUrl": false}` (unless you set your own `attribution` or `includeCoAuthoredBy`, which the installer keeps), and `git config --global user.email` prints an address GitHub knows.
- `/hooks` shows `git-guard` under `PreToolUse` and, after a global install, `audit-nudge`, `disk-nudge` and `mode-nudge` under `SessionStart`.
- In a project whose `.agents/mode.json` on trunk says `poc`, `node ~/Projects/agent-config/.agents/hooks/mode-nudge/mode-nudge.mjs` prints the mode line; in one with no file, nothing.
- `AGENT_CONFIG_AUDIT_STAMP=/nonexistent node ~/Projects/agent-config/.agents/hooks/audit-nudge/audit-nudge.mjs` prints the nudge; after a `dependency-audit` run it prints nothing for a week. `AGENT_CONFIG_DISK_MIN_GB=100000 node ~/Projects/agent-config/.agents/hooks/disk-nudge/disk-nudge.mjs` prints the disk nudge.
- In a scratch repo on `main`, ask Claude to run `git commit --allow-empty -m test`: it is blocked with the reason and the worktree recipe.

## Gotchas

- **A user-level `CLAUDE.md` hides a project `AGENTS.md`.** When any `CLAUDE.md` exists in the directory chain, Claude reads only `CLAUDE.md` files. That is why this repo ships a `CLAUDE.md` whose first line imports `AGENTS.md`; keep that line when you edit it.
- **Hooks need Node on `PATH`.** The hook fails open when `node` or `git` is missing: the command runs. It is a guard against forgetting, not a security boundary. On macOS the desktop app resolves its PATH from your shell rather than the Dock's bare `/usr/bin:/bin:/usr/sbin:/sbin`; to know whether that PATH has `node`, ask a desktop session to run `command -v node`, then run the [hook check](#check-it-worked) there. If `node` is missing, put your Node or version-manager setup in the login profile (`~/.zprofile`, `~/.bash_profile`) rather than editing the hook commands, which the installer rewrites.
- **Tools that append to `~/.claude/CLAUDE.md`** (some MCP installers do) make the file load twice. Keep it to the one import line and move anything useful into your fork's `AGENTS.md`.
- **Agent frontmatter must be valid YAML.** The build quotes descriptions for you; if you hand-write an agent whose description contains `: `, quote it, or the agent silently fails to load.
