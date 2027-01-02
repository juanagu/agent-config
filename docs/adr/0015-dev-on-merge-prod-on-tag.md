# ADR 0015: A merge to trunk publishes to dev, a tag publishes to production

Date: 2027-01-02. Status: accepted.

## Context

The standards said that work is trunk-based and that releases are tags, but not what a merge publishes. An agent with permission to merge had to work it out in each repo (ADR 0014), and nobody had to look at the result once it was deployed.

## Decision

- Work happens on short feature branches. Each merge to trunk that changes what runs deploys to dev after the fast tier is green; a docs-only merge, which runs no CI, deploys nothing. Nothing else updates dev.
- A `vX.Y.Z` tag on trunk deploys to production after that tag's full run is green. The agent pushes one only when the user asks for that release.
- There is no staging environment.
- Dev has its own database and secrets, never production's or a copy of real data.
- A merge that publishes to dev needs no yes beyond the permission to merge. The user can give that permission in the session, for a whole job. The merge is finished when dev runs the merged commit, or a later one, and the change was exercised there; a broken dev is fixed or reverted before the next merge.
- `guardian` never tells whoever reported a bug that it is fixed when the merge only reached dev: it says the fix comes with the next release.
- In dev the agent creates and changes the infrastructure the work needs without asking, on the providers the project already uses, and names dev in every call. Production, a new provider, a paid plan and deleting data still need the user's yes.
- `templates/ci.yml` carries both deploy jobs, behind the tier each one waits for.
- A repo that deploys another way keeps its own rule, and ADR 0014 covers its merges, until a PR of its own moves it.

## Alternatives

- **A staging environment between dev and production.** One more environment to keep alike and pay for; the tag's full run is the gate before production.
- **Production on every merge, behind flags.** Faster, but it puts every merge an agent makes in front of users.
- **Long-lived `develop` and `release` branches.** They drift from trunk, and what was tested isn't what ships.
