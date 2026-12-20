# ADR 0010: Merge autonomy, a second key in a project's mode file

Date: 2026-12-20. Status: accepted.

## Context

Merging was the user's call unless a project's standards granted it, and only this repo's own `AGENTS.md` did, in a sentence. The user's bar for a merge is an agent's review: once the `merge-gate` loop has converged, asking before the merge only adds a wait. A grant needs a place that the hooks can read and that a branch can't change for itself, and the mode file (ADR 0007) already is one.

## Decision

- `.agents/mode.json` takes a second key, `autonomy`: `ask`, the default, or `merge`. With `merge` the agent pushes, opens its PR, reviews it and merges it without asking, through `merge-gate`.
- It is read the way the mode is, from trunk's committed copy, so granting it is a PR the user merges. It is never read from the machine's file: a laptop holds clones of other people's repos and work repos, and a machine-wide grant would reach all of them.
- The key can stand alone, `{ "autonomy": "merge" }`, and the mode then comes from the machine's default, as with no file: a `mode` written only to carry the key would pin startup below an enterprise machine. A file whose `mode` is broken, or a value that is not a level, grants nothing, so a broken file never relaxes a rule.
- This repo grants it in its standards, not in a committed `.agents/mode.json`: a hand install copies `.agents/`, and would carry the grant into every project copied from it.
- `merge-gate` under the grant doesn't stop after two medium rounds to ask. It keeps fixing main-path bugs until it converges and files the rare-path ones as issues. It hands back when a main-path bug survives two fix attempts, when a round finds as many main-path bugs as the one before, or after the fourth medium round, so the loop stays bounded. Before merging, it posts the review on the PR as a comment: GitHub refuses an approval from the PR's own author, and the agent acts as the user.
- A PR that changes who may merge is always the user's to merge: one that touches `.agents/mode.json`, a grant of merge rights in the standards, the gate's own rules, or the code that reads the mode and the grant. Otherwise the agent could lower the mode or widen its own grant. The test is what the PR changes, not which files it touches: in this repo nearly every PR touches the standards or a skill.
- A grant of merge rights in a project's standards runs the same rules as the key, as this repo's does.
- In a poc it changes nothing, because work lands on trunk. In enterprise mode the merge still waits for a human's approval.
- The session-start mode hook names the grant, a value it can't use, and a grant that is not yet on trunk. The git guard doesn't enforce it: the user can still tell the agent to merge in any repo, and a hook can't see that consent.
- The installer keeps the key when it rewrites a project's mode.

## Alternatives

- **A fourth mode.** Modes are about what a mistake costs. Autonomy is about who presses merge, and a startup or an enterprise project can want either.
- **A machine default.** Rejected for the reach described above.
- **Enforcement in the git guard.** Blocking `gh pr merge` without the key would also block a merge the user asked for in the chat.
- **One review pass before merging.** Faster, but it leaves whatever the fixes broke unreviewed.
