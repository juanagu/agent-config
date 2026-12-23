# ADR 0013: No third-party skill is installed

Date: 2026-12-22. Status: accepted.

## Context

The installer ran `npx skills add` for six skills from other people's repos, and offered three more, taking whatever each repo held that day. A skill is text an agent obeys and scripts it runs, with the agent's permissions. In December 2026 [a campaign](https://vercel.com/kb/bulletin/security-bulletin-malicious-agent-skills-listed-on-skills-sh) listed thousands of malicious skills on skills.sh under popular names, `frontend-design` and `security-audit` among them. None of the sources used here was part of it, but nothing here would have stopped it either. One of the optional skills, `find-skills`, taught an agent to install more.

## Decision

- No skill comes from outside. The installer no longer runs `npx skills`, and `skills.txt` and `skills.optional.txt` are gone.
- `clean-code`, `conventional-commit`, `frontend-design`, `web-design-guidelines`, `security-threat-model` and `security-audit` keep their names and are written here from scratch, as text only.
- `diagrams` replaces `archify`: a diagram is a Mermaid block in its doc.
- `find-skills` and `skill-creator` leave the optional list with no replacement.
- The git guard refuses the commands that install or update a skill, and `AGENTS.md` states the rule.

## Alternatives

- **Pinning each skill to a reviewed commit.** Built first, and set aside. It stops a silent change, but someone has to read each version, and archify alone is about 670 files.
- **Copying them into this repo.** The same reading, plus their licences; one had no licence file at all.
- **Trusting skills.sh's scanners.** They rated some of the campaign's skills safe.

## Consequences

- Security-audit loses Cloudflare's scripts, which checked findings and coverage by program. Ours relies on a separate pass that tries to disprove each finding, and on a coverage table.
- Mermaid diagrams look plainer, and don't cite a line per node: the doc's `code:` list says when one may be stale. `docs-check` still checks the archify pictures repos already have, which stay until their content changes.
- `repo-onboarding` and `feature-map-backfill` lose archify's code analysis, and read the code directly or through CodeGraph.
- On the next `install.mjs --update`, our skills replace the installed folders of the same name (those are moved to the tool's `backup-` folder), and the installer lists what the `skills` CLI left behind, its lock file included, since `npx skills update` would reinstall everything named there. It deletes none.
- Skills a tool ships with, or that come with the user's account, are outside this decision. So are plugins and MCP servers.
