# Architecture decision records

One file per decision, with the alternatives it rejected. A new decision gets the next number; a reversed one gets a new ADR that supersedes it, never an edit.

| ADR | Decision |
| --- | --- |
| [0001](0001-one-source-four-tools.md) | One source of truth, four tool dialects: neutral standards, agents and skills, with a build that writes each tool's format. |
| [0002](0002-root-is-the-drop-in.md) | The repository root is the drop-in; the installer copies it into a project or links it into a tool's user folders. |
| [0003](0003-antigravity-not-gemini.md) | Antigravity CLI is the Google target, not Gemini CLI. |
| [0004](0004-tiers-not-models.md) | Agents name a tier (judgment, implementation), not a model. |
| [0005](0005-fastify-three-layers.md) | Fastify features are split into domain, data and api, with core/ for infrastructure and shared/ for cross-feature business code. |
| [0006](0006-python-on-azure-functions.md) | Python on Azure Functions is a supported backend stack, in `python-architecture` and `azure-functions-architecture`. Superseded by 0012. |
| [0007](0007-modes.md) | Three modes (poc, startup, enterprise), set per project in `.agents/mode.json` with a machine default, asked at install, read by the git guard and a session-start hook. |
| [0008](0008-feature-map.md) | A repo with feature folders keeps `docs/feature-map.md`, generated from its feature readmes by `templates/feature-map.mjs` and checked by the pre-push hook and CI; agents read it before searching. |
| [0009](0009-docs-tied-to-code.md) | Docs list the code they describe under `code:` and archify diagrams cite it in `sources`; `templates/docs-check.mjs`, run by the pre-push hook, fails on a listed path that is gone or a picture not made from its source, and warns when listed code changed after its doc. |
| [0010](0010-merge-autonomy.md) | `"autonomy": "merge"` in a project's `.agents/mode.json`, read from trunk and never from the machine, lets the agent push, open, review and merge its own PRs through `merge-gate`; enterprise still needs a human's approval. |
| [0011](0011-guardian.md) | A `guardian` skill, run with `/loop`, answers a Slack or Teams support channel through its MCP server, files reports as issues, fixes only issues a maintainer labelled, and merges by each repo's own mode and autonomy. |
| [0012](0012-drop-python-on-azure.md) | Python on Azure Functions is no longer a supported stack: both skills are removed and Fastify is the one backend stack. Supersedes 0006. |
| [0013](0013-own-skills-only.md) | No third-party skill is installed: the seven in use are replaced by our own, diagrams become Mermaid, and the guard refuses the install commands. |
| [0014](0014-deploying-merges-ask.md) | With merge autonomy, a merge that deploys to production still waits for the user, unless they said merges there may go live. Narrows 0010. |
| [0015](0015-dev-on-merge-prod-on-tag.md) | Every merge to trunk deploys to dev and a `vX.Y.Z` tag deploys to production, with no staging; the agent tags only when the user asks for that release. |
