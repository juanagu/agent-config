# ADR 0008: A generated feature map

Date: 2026-12-08. Status: accepted.

## Context

Every feature folder has a `feature_readme.md`, `docs/features/` explains a feature to its users across repos, and `docs/architecture.md` gives the system's shape. None of them says where a feature's code lives. In a large repo or solution an agent greps for it, and a feature split across layers or apps has a folder in each, with its readme in only one of them. CodeGraph finds symbols, but only in a repo someone indexed, and only once the agent knows which symbols to ask for.

## Decision

- A repo with feature folders keeps `docs/feature-map.md`: one row per `feature_readme.md`, with the readme's purpose line and the folders elsewhere in the same project that carry the feature's name. A project is the nearest folder holding a `package.json`, `pubspec.yaml`, `pyproject.toml`, Gradle settings, `Package.swift`, `go.mod` or a `.sln`/`.slnx`, or the repo root. Names match across conventions (`account-deletion`, `account_deletion`, `AccountDeletion`).
- A feature with no folder of its own, its code layered by type (`controllers/`, `services/`, `models/`), keeps its readme in its project's `docs/feature-readmes/<feature>/` (an app's folder in a monorepo, so two apps' features of one name stay apart) and lists its files under `code:` in the readme's frontmatter, a block list of paths from the repo's top level; any readme may. Any other YAML form of `code:` fails, rather than mapping the feature to no code. The map lists them, and the script fails, generating or checking, when a listed path isn't tracked, so a rename can't leave a row pointing nowhere.
- `templates/feature-map.mjs`, copied to `scripts/` in each repo, generates it from the tracked files, so a folder still in progress doesn't enter the map until it is added. Nobody edits the map by hand.
- `--check` reads the last commit, which is what a push sends, so a map regenerated but never committed fails. The pre-push template runs it before it skips a push that CI ignores, because a readme edit alone changes the map; the CI template's fast tier runs it too.
- Agents read the map before they search for a feature (`AGENTS.md`, Feature folders; CodeGraph comes after it).
- A repo adopts it in its own PR, never as a side effect of a feature PR. The `feature-map-backfill` skill does it for an existing repo: it maps the features from their entry points, confirms the list with the user, writes the missing readmes, and adds the script and its checks.

## Alternatives

- **A hand-written map with a check.** Its rows could say more, but each description repeats its readme and needs upkeep, so it goes stale.
- **Waiting for each feature's next PR to add its readme.** It costs no tokens up front, but a legacy repo's map stays empty for months, and a repo layered by type has no folder to put a readme in at all.
- **Feature folders only.** Skip the repos layered by type until their code moves into feature folders. Cheaper, but the repos that most need a map get none.
- **A rule only:** start from `git ls-files '*feature_readme.md'`. This costs nothing to keep up, but nothing lists the features at a glance or catches a stale index.

## Consequences

- An existing repo gets its readmes from the `feature-map-backfill` skill, in its own PR: it maps the features from their entry points, confirms the list with the user and writes the missing readmes. That costs tokens once.
- A readme's `code:` list is kept by hand, like the readme. The script catches a listed path that disappears, not new code that should have been added to the list.
- Without a `code:` list, the folders the map lists come from folder names only.
- A readme's purpose line is the map's description, so it has to make sense on its own.
