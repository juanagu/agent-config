---
name: "feature-map-backfill"
description: "Writes the feature_readme.md files an existing repo lacks and generates its feature map from them, so agents find a feature from an index instead of a search. Inventories the features from the code (entry points and the code behind them) with file:line evidence; puts each readme in the feature's folder or, for a feature spread across type folders (controllers/, services/, models/), in its project's docs/feature-readmes/<feature>/ with its code listed in the frontmatter; confirms the list with the user; writes the readmes; adopts scripts/feature-map.mjs and its pre-push check when missing; and opens one docs-only PR. Trigger when the user asks to map a repo's features or backfill its feature readmes, or when a repo has feature code but no feature map. Not for one feature's readme during its feature PR (written with the feature), the architecture doc (technical-writer), or moving code into feature folders (a refactor issue)."
---

# Feature map backfill

The feature map (`AGENTS.md`, Feature folders; ADR 0008) is generated from `feature_readme.md` files, and a repo that predates the standards has none, often not even a folder per feature: its code is layered by type, a controller here, a service there. So an agent greps the whole repo for each ticket. This skill pays that search once: it maps the features from the code, writes a readme for each, and commits the map. It changes no code.

Run it from the main session: step 4 is where the user answers, and steps 3 and 5 dispatch agents. In a poc it doesn't apply (no `feature_readme.md` there, `AGENTS.md`, Modes) unless the poc is graduating.

## Steps

1. **Take stock**, on the repo's base as the remote has it (settle the base first, as `AGENTS.md`, Workflow, says): `git ls-files '*feature_readme.md'`, `scripts/feature-map.mjs`, `docs/feature-map.md`, `.githooks/pre-push`, the project `AGENTS.md`, `docs/architecture.md`, `.codegraph/`. Readmes that exist are kept; this run fills the gaps.

2. **Branch.** A worktree off the base on `docs/feature-map`, as the Workflow section of `AGENTS.md` says. If a PR from that branch is active, push to it instead of opening another.

3. **Inventory the features, cheaply.** A feature is something a user or caller can do, or a capability the code owns (orders, sign-in, invoicing), found from the entry points: HTTP routes and controllers, pages and screens, queue consumers, scheduled jobs, Function triggers, CLI commands. Infrastructure (config, logging, the database context, a base controller) is not a feature and gets no row. Name features the way a ticket would; a service usually has between 5 and 40.
   - Use CodeGraph where the repo has `.codegraph/`, and archify's Code Analysis for TypeScript, Python, Java, Go or Rust (`node <archify-dir>/bin/archify.mjs code-analysis prepare <worktree> --out <scratchpad>/analysis --language <ts|py|java|go|rust>`). Read the entry points and follow each one inward; never read the whole repo.
   - In a large repo, dispatch one read-only search agent per project (a folder with a `package.json`, `*.sln`, `pyproject.toml` and so on) on the cheapest model the tool offers (Claude Code: `Explore` with `model: haiku`), each returning its inventory as a table; the main session reads the tables, not the files.
   - Each feature gets: a name; its entry points with `file:line`; its code, as the files and folders that are its own (not shared infrastructure); a one-line purpose drawn from the code; and where its readme goes:
     - **A folder holds it** (a Django app, a feature folder, an Angular module, a .NET feature folder in each layer project): the readme goes in that folder (in .NET, the Application project's). Code it owns elsewhere under another name is listed in `code:`; folders with its name in the same project are found by the script and need no listing.
     - **No folder holds it** (spread across type folders): `docs/feature-readmes/<feature in kebab-case>/feature_readme.md` inside its project (the repo root, or the app's folder in a monorepo, so `apps/api/docs/feature-readmes/orders/`; the script looks for a feature's folders only inside its project), with every file or folder it owns in `code:`.
   - Then account for every tracked source file (`git ls-files`, tests and generated files aside): each ends in a feature's code, in infrastructure, or in a short left-over list. Following imports from the entry points finds only what they reach, so a file nothing imports shows up only here: it goes on the list as a dead-code candidate, never deleted here, beside the code you couldn't place.

4. **Confirm the list with the user**, in one message: a table of features (name, readme location, code, purpose line, evidence), the left-over list, and what you couldn't tell (two features or one, a name the team uses differently). The user renames, merges, splits or drops rows. Nothing is written before the answer, unless the user said up front to go ahead without it. Why: the names and boundaries become the vocabulary every later ticket and agent uses, and a wrong split is cheap to fix in a table and costly in forty files.

5. **Write the readmes.** Dispatch `technical-writer` with the worktree's absolute path and the approved rows, one dispatch per project or per 15 features or so, each told to read only the files its rows name. Each readme is short, in the repo's docs language, and says only what the code shows; anything else is "not recorded", never guessed:

   ```markdown
   ---
   code:
     - src/controllers/SitesController.cs
     - src/services/SiteService.cs
   ---
   # Sites

   Create and manage charging sites and their chargers.

   ## Exposed interface
   - `GET /api/sites`, `POST /api/sites` (src/controllers/SitesController.cs)

   ## Data flow
   Controller → SiteService → the sites table (MySQL); a new site publishes SiteCreated to Service Bus.
   ```

   The frontmatter is there only when the readme lists code: a block list, one `- <path>` per line, each from the repo's top level (the script reads no other YAML form). The first line of prose is the map's description, so it stands alone. An existing readme is kept as it is, except that one whose first prose line can't stand alone gets one added.

6. **Generate the map.** Where `scripts/feature-map.mjs` is missing, copy it from `templates/feature-map.mjs` in the agent-config repo, and add its check to `.githooks/pre-push` above the `if [ "$run_all" = 0 ]; then` line, merging the block from `templates/pre-push` by hand (never copy the file over: it would drop the repo's own settings), and, where its CI came from `templates/ci.yml`, the template's feature-map step to its `checks` job. A repo with no pre-push hook gets the script and the map, and the PR says the hook is missing (`AGENTS.md`, Workflow; its adoption is an issue, not this PR). Then `git add` the readmes and run `node scripts/feature-map.mjs`. A readme listing code that isn't tracked fails the run with the path: fix the list. Commit, and `node scripts/feature-map.mjs --check` passes. Where `scripts/docs-check.mjs` is missing, copy it from `templates/docs-check.mjs` beside the map's script, which it imports (replace a `scripts/feature-map.mjs` that doesn't export `declaredCode` with the current template), with its block in the hook, and add a `code:` list to each existing doc that describes code (`AGENTS.md`, Knowledge). An archify diagram already there is compared with its JSON, exported again if it differs, and stamped (`--stamp`).

7. **Check the map finds things.** A fresh read-only agent on the cheapest model, given only `docs/feature-map.md` and three plausible tickets from the board or the user, names for each the files it would open first. A ticket whose files it can't name from the map is a row to fix (its purpose line, or its `code:` list), not a longer readme.

8. **Open the PR** with `open-pr`: readmes, the map, and the script and hook when this run adopted them. The left-over list goes in its description. In a repo with many projects, one PR per project keeps each reviewable; each regenerates the whole map.

## Done when

- Every feature the user approved has a readme, in its folder or under its project's `docs/feature-readmes/` with its code listed, and no readme claims what its code doesn't show.
- `docs/feature-map.md` is generated, committed, and `--check` passes on the last commit.
- The fresh agent named the right files for each ticket from the map alone.
- The PR changes no code: docs, the script and the hook only.
