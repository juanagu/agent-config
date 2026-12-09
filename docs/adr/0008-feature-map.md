# ADR 0008: A generated feature map

Date: 2026-12-08. Status: accepted.

## Context

Every feature folder has a `feature_readme.md`, `docs/features/` explains a feature to its users across repos, and `docs/architecture.md` gives the system's shape. None of them says where a feature's code lives. In a large repo or solution an agent greps for it, and a feature split across layers or apps has a folder in each, with its readme in only one of them. CodeGraph finds symbols, but only in a repo someone indexed, and only once the agent knows which symbols to ask for.

## Decision

- A repo with feature folders keeps `docs/feature-map.md`: one row per `feature_readme.md`, with the readme's purpose line and the folders elsewhere in the same project that carry the feature's name. A project is the nearest folder holding a `package.json`, `pubspec.yaml`, `pyproject.toml`, Gradle settings, `Package.swift`, `go.mod` or a `.sln`/`.slnx`, or the repo root. Names match across conventions (`account-deletion`, `account_deletion`, `AccountDeletion`).
- `templates/feature-map.mjs`, copied to `scripts/` in each repo, generates it from the tracked files, so a folder still in progress doesn't enter the map until it is added. Nobody edits the map by hand.
- `--check` reads the last commit, which is what a push sends, so a map regenerated but never committed fails. The pre-push template runs it before it skips a push that CI ignores, because a readme edit alone changes the map; the CI template's fast tier runs it too.
- Agents read the map before they search for a feature (`AGENTS.md`, Feature folders; CodeGraph comes after it).
- A repo adopts it in its own PR, never as a side effect of a feature PR.

## Alternatives

- **A hand-written map with a check.** Its rows could say more, but each description repeats its readme and needs upkeep, so it goes stale.
- **A rule only:** start from `git ls-files '*feature_readme.md'`. This costs nothing to keep up, but nothing lists the features at a glance or catches a stale index.

## Consequences

- An existing repo's map starts with the readmes it has, and grows as each feature's next PR adds its readme.
- The folders the map lists come from folder names, so a feature whose code sits in folders named otherwise shows only its own folder; its readme names the rest.
- A readme's purpose line is the map's description, so it has to make sense on its own.
