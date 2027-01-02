# ADR 0014: A merge that deploys to production asks first

Date: 2026-12-31. Status: accepted. Narrows 0010.

## Context

ADR 0010 lets an agent with merge autonomy merge its own reviewed PRs without asking. It doesn't mention repos where a push to trunk deploys. There, the same grant also puts code in front of users, and a revert doesn't undo what happened in between.

## Decision

- With merge autonomy, a merge that deploys to production still waits for the user, unless they said merges there may go live: in the session, or in a line of the project's `AGENTS.md` on trunk. A yes to one PR covers only that PR.
- The agent finds out whether a merge deploys by reading the workflows, the hosting setup and the repo's deployments, as they will be after the merge (the PR's version, not trunk's). A PR that adds or widens a production deploy trigger counts as a deploy. No sign of a deploy, with every source read, means it deploys nothing, and so does a known trigger that the merge doesn't set off, such as a release tag. A source that can't be read while nothing else settles it, or a sign that can't be resolved, counts as a deploy.
- When the project is live and nothing shows what triggers a deploy (a server that pulls trunk leaves no trace in the repo), the agent asks the user once, and the answer goes in the project's `AGENTS.md`.
- Merges that deploy nothing, or only to a preview or staging environment, are unchanged.
- The rule is a merge condition in `merge-gate`, so every skill that merges follows it, `guardian` included.
- A PR that adds, changes or removes either line, the one that lets merges go live or the one that says what triggers a deploy, is the user's to merge, like any PR that changes who may merge.

## Alternatives

- **Leave ADR 0010 as it is.** A grant given while nothing deployed would silently become a grant to deploy once hosting is connected.
- **A third key in `.agents/mode.json`.** More code for the hooks to read, for what one line in the project's standards can say.
