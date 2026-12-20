---
name: "dependency-audit"
description: "Free, recurring vulnerability check for one repo or every sibling clone of a project: npm audit split into production and dev for every lockfile in the repo, the Node version pinned in Dockerfiles, CI, .nvmrc and engines against nodejs.org's security releases, the local node, and the repo's open Dependabot alerts; triaged into one table, with an issue per confirmed actionable finding. Trigger when the user asks for a dependency or vulnerability audit, when the session-start nudge says the weekly audit is due, and before pushing a release tag. Not for a code security review or threat model (security-audit, security-threat-model) or for upgrading one known package."
---

# Dependency audit

Free checks only: npm's audit endpoint, nodejs.org's release index and GitHub's Dependabot alerts, which are on for every repo. The output is a triaged table and issues; fixes go through the normal PR workflow.

## Steps

1. **Gather.** Run the helper beside this file (Node built-ins only), on the repo, or on every clone of the project:

   ```sh
   node <this skill's folder>/audit.mjs <repo-dir>
   node <this skill's folder>/audit.mjs --all <folder holding the clones> --match <prefix, e.g. cmc->
   ```

   It prints one JSON report: per repo `npm` (one entry per npm project found anywhere in the repo, by `path`; `[]` means no `package.json` at all, and a `package.json` no lockfile covers is an entry with `skipped`; each audited entry has findings carrying `scope`, `fix` and `advisories`), `runtime` (each Node pin with a `status`), `dependabot` (open alerts), plus `local` for this machine's `node --version`. npm's endpoint times out under load; the helper retries with backoff and, when it stays down, reports `source: "lockfile"` with the installed versions instead. Say so in the table: npm's half is unchecked that run, and the Dependabot alerts are the only advisory source for it. `unavailable` (no `gh`, a 403), a repo with an `error`, and an `unresolved` pin (a Dockerfile `ARG` with no default before the first `FROM`, a matrix it can't find) and an npm entry with an `error` or `skipped`, are likewise unchecked, never clean. A nested `package.json` counts as covered when a lockfile above it lists it (a member that lock doesn't list is its own `skipped` entry, "run npm install") or an unlocked `workspaces` root above it matches it (a `workspaces` field in a folder already covered is ignored, as npm ignores it), and a folder with `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `yarn.lock` or a bun lock, or a `workspaces` root with no `package-lock.json`, covers its whole tree, so such a monorepo is one `skipped` entry at its root; fixtures and build or deploy output are not walked; any other `package.json` that declares dependencies is `skipped`, and one that declares none (an ESM marker, a fixture) has nothing to audit and isn't listed.

2. **Triage** each finding, merging an npm finding and a Dependabot alert for the same advisory into one row:
   - **Production before dev.** `scope: production` first, npm's and Dependabot's alike; dev tooling second.
   - **What the fix costs.** `patch-minor`: a semver-compatible update. `major`: a breaking upgrade. `none`: nothing upstream yet. `downgrade` (npm proposing an older major than the one installed, as with `eslint-config-next@14` for an installed 16) counts as **no fix**.
   - **Release age.** A fix is adopted once the release is two weeks old (`npm view <package> time`), and so is a Node pin's target and every package the fix moves in the lockfile. A hijacked release is usually caught and pulled within days, and an urgent fix is no exception. A younger fix is still filed, with the date it becomes eligible, and its PR waits until then. Pin the newest version past that age, not the latest.
   - **Reachability.** Note when the vulnerable code never runs where it could be reached: a dev server or UI that isn't started (Vitest's `--ui`/`--api`, a bundler's dev server used only on localhost), a build-time tool, or a manifest that is never installed (eval fixtures, examples). Unreachable lowers the priority; it does not make a production finding disappear.
   - **Runtime.** `behind` is a pin whose newest release is older than its major line's newest security release (a `node:22.11-alpine` image a year of security releases back); its fix is a patch bump of the pin. `eol: true` is a major past end of life, a major upgrade. `range` (`engines`) is a floor, not a pin: report it, act only when nothing else pins the version. `floating` tags move on their own. A `behind` local node is the user's to update; say it, file nothing. When its major differs from the repos' pins, the target is the pinned major's newest security release, not the local line's.

3. **Confirm before filing.** Each finding's `installed` lists every installed copy (the top-level one first), because the helper cannot evaluate an advisory's range: check the range against each copy, report the ones it covers, and drop the finding only when none does. Also check that the package really is in the dependency tree (`npm ls <package>`, run in the npm entry's `path`, since a nested project's packages aren't in the root's tree). Drop what doesn't hold, and say why in the table.

4. **Report one table**, production first, then by severity:

   | Repo (and npm `path` when not `.`) | Package or pin | Severity | Scope | Fix | Reachable | Action |
   | --- | --- | --- | --- | --- | --- | --- |

   Under it, one line per check that didn't run (npm fallback, Dependabot unavailable, release index unreachable).

5. **File the follow-up**, one issue per confirmed actionable finding, in the repo it lives in. Search open issues first (`gh issue list --state open --search "<GHSA id or package>"`) and comment on a match instead of opening a duplicate. Add each issue to the project's board where it has one.
   - A **patch or minor** fix to a **production** dependency or a Node pin: the issue, then a normal PR that closes it (`npm update <package>` or `npm audit fix` without `--force`, run in the entry's `path`, or the pin bumped), through the repo's usual workflow.
   - A **major** upgrade: its own issue with the advisory, what breaks, and the reachability note; it is planned work, not a drive-by.
   - **Dev-only** patch or minor fixes: one issue per repo listing them, fixed in one PR when convenient.
   - **No fix** (`none` or `downgrade`): an issue only for production and reachable, saying what mitigates it until upstream ships; otherwise the table row is enough.
   Never run `npm audit fix --force`: it installs whatever npm picks, downgrades and majors included.

6. **Record the weekly sweep**: after an `--all` run, once the table is out, `node <this skill's folder>/audit.mjs --stamp`. The session-start nudge reads that date and stays quiet for a week. A single-repo run (on request, before a tag) does not stamp: it checked one repo, not all of them.

Before a release tag, run it on that repo alone (no stamp) and bring any production high or critical finding to the user before the tag is pushed.
