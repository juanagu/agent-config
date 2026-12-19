---
name: "repo-onboarding"
description: "Documents an existing (brownfield) repo once and sets the bar for its new code: maps the repo from its code, sorts what it finds into decisions to keep (ADRs written after the fact, reason sourced or marked not recorded), practices to contain (the project AGENTS.md says which code new code must not copy and what it does instead) and problems to fix (issues), opens the issue for a lint or architecture test with a baseline, and writes a short project AGENTS.md, docs/architecture.md with its diagrams and a DEVELOPMENT.md proven by a cold-start run, in one docs-only PR. Trigger before the first feature PR in a repo whose decisions and run recipe are written nowhere, or when the user asks to onboard or document an existing repo. Not for a new project (product-strategist, architect-engineer), one doc change (technical-writer) or a review."
---

# Repo onboarding

The standards write docs when something new happens: an ADR when a session decides, a `feature_readme.md` with a new feature. A repo that predates them has its decisions written nowhere, so an agent reads "there's no BFF" as a mistake to fix, and the next person spends an hour learning how to run it. And a repo that predates the standards usually breaks some of them, so an agent that matches the surrounding code copies those practices into new code. This skill writes down what the repo is, once, and draws the line between what new code keeps and what it stops copying. It changes no code: it documents, and turns the rest into issues.

Run it from the main session: step 4 is where the user answers, and steps 5 and 6 dispatch agents. In a poc it runs only when the user asks (no ADRs, no structure lint and no cold start there, `AGENTS.md`, Modes), or when the poc is graduating.

## Steps

1. **Take stock of what exists**, on the repo's base (the default branch, or the branch the user names where `AGENTS.md`, Workflow, says to ask) as the remote has it (`git fetch`, then `git ls-tree -r --name-only origin/<base>` and `git show origin/<base>:<path>`), not on whatever branch the main checkout has: README, `docs/`, ADRs under any name (`docs/adr/`, `docs/decisions/`), `AGENTS.md` and `CLAUDE.md`, `feature_readme.md` files, `.github/workflows/`, Dockerfiles and deploy config. Keep the repo's own layout and language where it has one. An `AGENTS.md` that starts `# Engineering standards` is the copy `install.mjs --project` writes, not a project file, and the next `install.mjs --project --force` would overwrite anything added to it: stop here and tell the user the installer has to keep project pointers before this repo can be onboarded. List the open PRs into the base (`gh pr list --base <base> --state open`). If one reshapes the repo (deploy target, structure, tests), stop here and tell the user the onboarding waits for its merge, so the docs don't describe code about to change; a smaller one is just named in step 4. Note what only the user can answer (whether a wiki or another repo holds docs for it) for step 4; don't stop to ask now, except for the base branch: the default branch unless the user named another.

2. **Branch.** A worktree off the base on `docs/onboarding`, as the Workflow section of `AGENTS.md` says. If the branch exists from an interrupted run (no merged PR from it), pick it up the way that section recovers a missing worktree instead of starting over; when it already has an active PR, that PR is the onboarding's own (step 1 doesn't count it), and step 8 pushes to it instead of opening another. If a PR from it was already merged, the repo is onboarded: stop and tell the user, since keeping those docs current is `technical-writer`'s job, not a second onboarding. Everything below reads that worktree, so every `file:line` matches what the PR targets.

3. **Map the repo from its code**, into an inventory in the scratchpad where every fact carries a `file:line`:
   - stack and versions (lockfile, `pyproject.toml` or `requirements.txt`, `pubspec.yaml`, Gradle or Swift package files), and which architecture skill covers it;
   - entry points and the features or modules behind them;
   - everything it calls or is called by: databases, queues, other services, third-party APIs, and who calls it;
   - configuration and secrets (env vars, `.env.example`, a secrets manager) by name and `file:line`, never the value: a secret found in the code is cited, not quoted, in the inventory, the message to the user and every doc; and how it deploys (CI workflows, Dockerfiles, hosting config, Function App settings);
   - how it runs and tests locally, as far as the code shows.

   Use CodeGraph where the repo has `.codegraph/`. For TypeScript, Python, Java, Go or Rust, archify's Code Analysis (`node <archify-dir>/bin/archify.mjs code-analysis prepare <worktree> --out <scratchpad>/analysis --language <ts|py|java|go|rust>`) adds a module and dependency map with cycles, complexity and leaks, each with its source; Dart, Kotlin, Swift and the rest are read directly. Its result covers only the language you pass: in a repo that is mostly Kotlin it analyzes the TypeScript and doesn't say it skipped the Kotlin, so count the files by extension first. Check each finding against the source before it goes in the inventory: a cycle between modules can come from how it groups folders, not from the files. Load the stack's architecture skill before judging structure.

4. **Sort what you found, and get the reasons.** Compare the inventory with `AGENTS.md` (default stack, Code principles, Structure rules, Testing) and the stack's architecture skill, and put each finding an agent working here would notice in one of three groups:
   - **Keep**: a deliberate choice that departs from what the standards would pick for new work and still holds (a sync call where a queue is the default, a client calling several services directly with no BFF, hand-written queries where the stack's skill puts a repository). It gets an ADR, so nobody reopens it.
   - **Contain**: a practice new code must not copy (business logic in handlers, no tests, layers importing outward, a file of 900 lines). Existing code stays as it is; new and rewritten code follows the standard, which already says how, so it needs no ADR: it gets a row in the project `AGENTS.md`'s list for new code (what not to copy, where it is, what to do instead), and an issue where the fix is a real refactor.
   - **Fix**: a risk that shouldn't wait for the next feature (a secret in the repo, which gets rotated, since removing it leaves it in git history; an anonymous endpoint, a broken build, a write that leaves data half done). An issue, raised in this step's message; one that an open PR already removes is named with that PR instead.

   None of the three: the existing stack itself (`AGENTS.md`, Default stack: match what the project already uses, a database or framework other than the default included; new code in that repo stays on its stack and follows the standards' practices), and library choices the standards don't speak to. For Keep and Contain, look for the reason in `git log`, PR descriptions, issues and the wiki. Then send the user one message: each finding with its evidence, the group you propose and the reason you found or "no reason found", plus the questions noted in step 1. The user moves entries between groups, supplies reasons, or drops them. A reason nobody knows is written as "not recorded", never guessed. Once the user answers, open the issues for the Fix entries and the Contain refactors they kept (`gh issue create`), and no others until step 7's checks issue; an issue cites a secret by name and `file:line`, never its value.

5. **Write the docs.** Dispatch `technical-writer` with the worktree's absolute path, the inventory, the approved list and the layout and language from step 1. It writes:
   - **ADRs**, one per Keep entry, numbered after any that exist, plus the index. Status `Accepted (recorded after the fact, <date>)` or the repo's equivalent; context, decision and consequences as the code shows them today; alternatives only when the history names them.
   - **`docs/architecture.md`**: the system's shape (components, what it talks to, where its data lives, where it runs), the diagrams below, links to the ADRs, and its `code:` list (`AGENTS.md`, Knowledge). An index, a page or two.
   - **The diagrams**, drawn with archify from the inventory, each element citing its `file:line`, and embedded as PNGs (`technical-writer`, Diagrams). One that doesn't apply is left out, not drawn thin:

     | Diagram | When | Answers |
     | --- | --- | --- |
     | `architecture` | always | what the system is made of, what it talks to, where its data lives |
     | `sequence` | the main flow crosses services, queues or a third party | what happens, in order, when the main thing a user or caller does runs |
     | `erd` | the repo owns a database | which tables or containers it owns and how they relate |
     | `lifecycle` | a record moves through states | which states exist and what moves it from one to the next |

     The `architecture` one goes in `docs/architecture.md`; the others there too, or in the feature doc they explain when the repo has one.
   - **The project pointers**, about a dozen lines, in the project `AGENTS.md`. Each line one fact: what the repo is; its stack and which architecture skill to load before touching it; where the plan, architecture, decisions, feature map (when the repo has one) and run recipe live; the issue board; each service's trust boundary (who calls it and what input can reach it) with the ADR that sets it; the repo's own conventions (docs language, base branch where it isn't the default); then "for new code": each Contain entry (what not to copy, where it is, what to do instead, its issue if any) and each Keep entry with its ADR. It restates no standard. Beside a new `AGENTS.md`, a `CLAUDE.md` holding `@AGENTS.md`; an existing `CLAUDE.md` only gains that line when it lacks it.
   - **`DEVELOPMENT.md`**: prerequisites, env vars (by name, from `.env.example`), local emulators or services, the run and test commands, and the gotchas the inventory found. The README keeps its quickstart and links here.

   `feature_readme.md` files and the feature map are not written here: `feature-map-backfill` does that in its own PR, which step 8's report offers the user, and this step's inventory is its starting point. The docs check that reads the `code:` lists and the diagrams' sources is added there too.

6. **Cold-start check** (`AGENTS.md`, Knowledge) on the worktree: a fresh read-only agent with only the worktree path and a plausible next ticket returns an orientation, the run recipe as the docs give it, a plan, and gaps that each name what it looked for and where. Run the recipe yourself where the machine allows it, but never while the app would reach a shared database or service, whether a Fix entry or the repo's config points it there: a local run would write there. Fix the gaps that would stall someone; drop the ones that only lengthen the docs.

7. **Hold new code to the line.** Open one issue for the repo to adopt the boundary and size checks its stack uses (`AGENTS.md`, Structure rules, "Enforced by lint or a test once a repo opts in"), with today's offenders as a baseline that may only shrink, unless the repo already runs those checks or that issue is open. A rule an agent only reads is followed loosely; a check that fails on a new violation is not.

8. **Open the PR** with `open-pr`. Fix and Contain issues, and the checks issue, are listed in the PR description; none of them is fixed in this PR. Where the repo has no feature map, the report to the user offers `feature-map-backfill` next.

## Done when

- Every Keep entry has an ADR whose reason is sourced or marked "not recorded", and every Contain entry is in the project pointers' list for new code.
- The Fix entries, the Contain refactors and the checks adoption are issues opened after the user's answer, and no secret value appears in any doc.
- The project pointers, `docs/architecture.md` and `DEVELOPMENT.md` exist (or their equivalents in the repo's layout), and each points at the others instead of repeating them.
- The cold-start agent could state how to run the repo and where a next change goes, and its stalling gaps are fixed.
- Every diagram cites code that the branch has, and its JSON, SVG and PNG are committed together.
- The PR changes docs only.
