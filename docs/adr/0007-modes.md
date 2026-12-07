# ADR 0007: Three modes (poc, startup, enterprise), set per project

Date: 2026-12-06. Status: accepted.

## Context

The standards were written for a product with real users, and every project paid their full cost: artboards before building, screenshots at two viewports, a review loop that must converge, PRs for every change, feature readmes and cold-start checks. For a throwaway that tests an idea, most of that is waste. For a regulated, multi-team product, some of it is not enough. A single strictness for every project was wrong for both.

## Decision

A project runs in one of three modes, named by what being wrong costs: `poc`, `startup` (the default, the standards as written) and `enterprise`. `AGENTS.md` → Modes holds one table of how poc and enterprise differ from startup, so each rule is still stated once, and it lists what stays the same in every mode.

- **Where it lives.** `.agents/mode.json` (`{ "mode": "poc" }`) at the repo root, as committed on trunk (`origin/<trunk>` when the repo has a remote, else the local trunk). A copy in the working tree or on a branch counts for nothing, so a file written by mistake relaxes nothing: the change that relaxes the gate goes through the gate, or the user commits it. Like the rest of the guard, this stops mistakes rather than an agent set on getting around it, which could move a local ref or edit the machine file; the standards forbid working around a block. Without that file, the machine default in `~/.config/agent-config/mode.json` decides (startup or enterprise only); without either, startup. A project file that names no mode, does not parse, or that git cannot read (an error, or the time budget the hooks set running out) means startup, or enterprise where the machine default is enterprise: a failure never relaxes a rule, and never takes a laxer mode from the machine. `.agents/hooks/mode.mjs` is the one resolver, read by the git guard, the session-start mode hook and the installer.
- **Asked at install.** A global install asks for the machine default and a project install asks for the project's mode, each only while its file is missing (or under `--ask`). So an update from a version without modes asks once. `--mode <name>` answers without asking. `--yes`, `--no-optional` and a run without a terminal write nothing, which leaves startup in force.
- **Enforced where a tool can.** The git guard allows commits and plain pushes on trunk in a poc repo. Deleting trunk (`--delete`, `:main`), rewriting it (a force, a `+` refspec, `--mirror`, `--prune`), `--no-verify`, and the served-checkout, stash and environment rules stay blocked. A session-start hook (`mode-nudge`) states the mode when it is poc or enterprise, so the agent hears it without having to remember to read a file. It reads trunk's copy as the guard does, says so when the working tree's file names another mode, and finds the project from the session's payload (each tool names its folder differently). It is registered as an essential piece of the global install, so `--no-optional` still adds it; in Claude Code it also fires after `/clear` and `/compact`.
- **Graduation is one PR**, listed in Modes: the pre-push hook and CI, feature readmes, the smoke set, branch protection, and the mode file set to startup.

## Alternatives

- **Three copies of the standards.** Rejected: they drift, and a rule fixed in one copy stays wrong in the other two.
- **Named by company type (startup, enterprise).** Kept as labels only. The definitions go by stakes, because a startup's payments service needs enterprise care and an enterprise's spike is a poc.
- **The working tree's mode file.** Rejected after review: one shell command would have switched the guard off.
- **Blocking every command that moves a trunk ref** (`update-ref`, `fetch` into `origin/<trunk>`, `branch -f`). Not done: it is a deliberate workaround, not a mistake, and a long list of ref spellings to keep current. Revisit if an agent is seen doing it.
- **The mode as a line in the project's `AGENTS.md`.** Rejected: a project install copies `AGENTS.md` as it is, so a line added there makes every later install report a conflict. The git guard would also have to parse prose.
- **A machine default only.** Rejected: one machine holds throwaways and products side by side.
- **poc as a machine default.** Rejected by the user: every repo that predates modes would lose its PR gate, products with real users included. The machine default is startup or enterprise; a machine file that says poc reads as invalid, which means startup, and `--global --mode poc` is refused.

## Consequences

- An unset or broken mode is the strict one, so an install that predates modes, or that ran without a terminal, behaves exactly as before.
- A project install does not register the session-start mode hook (no project install registers a session-start hook). There, the agent learns the mode from `AGENTS.md`, which tells it to read the file. The guard still reads it, because `.agents/hooks/mode.mjs` is copied with the guard.
- Enterprise adds process that the standards describe but no hook enforces: human approval, CODEOWNERS, coverage floors. Those belong in the repo's branch protection and CI, which the enterprise row asks for.
