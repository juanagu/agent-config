---
name: "merge-gate"
description: "The review loop and the merge gate: when a branch's review has converged, which findings get fixed in the PR and which go to a follow-up issue, when to stop and bring the user the list, when to push review fixes to an open PR, and the three conditions for merging (converged review, green CI on the last push, your own re-run of the checks). Trigger before running review passes on a branch or PR, before pushing fixes to an open PR, when deciding whether another review round is needed, and before merging any PR in a project that grants the agent merge rights. Not for opening a PR (open-pr), answering reviewer comments (resolve-pr-comments) or writing a review (code-review)."
---

# Merge gate

Merging is the user's call unless the project grants the agent merge autonomy (`"autonomy": "merge"` in `.agents/mode.json` on trunk; `AGENTS.md`, Modes) or its standards grant merge rights. Where they do, this is the gate. A poc has no gate: work lands on trunk (`AGENTS.md`, Modes). In enterprise mode a merge also needs a human's approval on the PR, whatever the agent was granted. It exists because a PR merged on a hunch ("CI is probably fine", "one more pass would find nothing") is how a broken main reaches a demo.

## The review loop is bounded

- **A main path** is one a documented user flow, a smoke spec or a published contract exercises; in a repo with none of those (the agent-config repo, a hook, a library) it is the behaviour the tests and the PR description claim. Everything else is a rare path.
- **A docs PR whose ADR decides auth, data exposure, external input or LLM safety runs the same loop**, with `security-engineer` as the reviewer (a design review: failure scenarios, not wording); its main paths are the flows the ADR governs. An ADR is where the costliest mistakes are made and, without this, the one change with no reviewer.
- **Treat a finding as unverified** unless it carries a `CONFIRMED` verdict, and verify it before acting on it. Verifying covers the premise as well as the code: the caller, input or deployment the failure scenario assumes must be one the project's architecture doc and ADRs allow. A scenario they exclude (a client the system doesn't have, a server a gateway keeps out) is not a main path: it goes to the user as a design question when it matters, never to a fix agent as a bug. Why: a reviewer sees the code, not who calls it, and a finding relayed as fact gets built.
- **A verified bug on a main path is fixed in the PR.** A new edge case on a rare path, or a finding that only re-litigates a judgment call an earlier pass settled, goes to a tracked follow-up issue instead of another round.
- **Converged** means every main-path correctness bug a high pass found is fixed (rare-path ones are in follow-up issues, as above), and a medium pass then reports no verified correctness bugs on the main paths, and every acceptance criterion this PR covers is met or deferred to a named issue. Behaviour nobody asked for doesn't block once the PR's description lists it. High passes always find nitpicks, so they never converge on their own and are never the last pass before a merge.
- **Once the PR is open, push when the loop has converged again, not after each round.** Every push to an open PR re-runs its whole fast tier, and Actions minutes are budgeted. Run each pass on the worktree by its absolute path (on Claude Code `/code-review <level> <absolute worktree path>`), the form that diffs the local branch against a fetched `origin/main`: with no target, a pass may diff against the branch's upstream and see only the unpushed commits, and a PR URL makes the reviewer fetch the PR somewhere, which has been a served checkout. It needs commits, not pushes. Run the pre-push checks (`sh .githooks/pre-push` with no arguments; a hook copied before `templates/pre-push` learned that form either waits on stdin forever or, with stdin closed, exits 0 having run nothing, with no `pre-push: npm run` lines in its output; so first merge the template's manual-run block into it by hand, never copy the file over, which would drop the repo's own settings and, in a Python repo, its checks) and the touched e2e specs locally between rounds instead. Fixes for a human reviewer's comments go up the same way, in one push for the batch (`resolve-pr-comments`). Before the session ends, push what is committed if pushing is already granted (the standards' Workflow), or tell the user which commits are unpushed.
- **Each round's fixes go to a fresh agent**, never to an agent from an earlier round (the standards, "Context is the cost, not time"). A pass that hands back incomplete, before it covered the diff, doesn't count toward convergence: run it again on what it didn't cover.
- **After two medium rounds that still find new main-path bugs, stop** and bring the user the remaining list with a recommendation: merge behind a flag, simplify, or keep going.

## Merge only after all three

1. **The review loop has converged**, as above.
2. **The PR's CI (the fast tier) has finished green on its last push**, if the repo has CI and the push triggered a run. No run counts as green only when every changed file is one the workflow's `paths` filter excludes; a workflow file that fails to parse also produces no run, and that is red. A pending run means keep waiting, because a wait that times out is never a reason to merge.
3. **You've re-run the checks yourself**, the e2e specs the change touches included, on a local branch equal to `origin/<branch>` (`git log origin/<branch>..HEAD` lists nothing): a merge takes the remote head, so an unpushed fix would be left out. Where the repo vendors another service's contract, fetch the producer clone (`git -C <producer clone> fetch`), then re-run `contracts:check` right before merging: main may have moved since the last push, and drift on main blocks deploys. Order of producer and consumer changes: "Contracts aren't refactors" in the standards.

Then squash-merge and delete the branch.

## With merge autonomy

The session-start hook says when the project grants it. Then the agent runs this whole skill and merges without asking:

- **The two-round stop gives way.** Keep fixing the main-path bugs each medium round finds, with a fresh agent per round, until the loop converges; rare-path findings go to issues as always. Stop and bring the user the list only when a main-path bug survives two fix attempts (the standards' hand-back rule), or when a finding is a design question on a main path. A design question on a rare path goes to an issue for the user and doesn't hold the merge.
- **Post the review before merging**, as the approval GitHub won't let the agent give a PR its own account opened: `gh pr review <n> --comment --body-file <file>`, naming the passes run and their levels, what they found and what was fixed, the issues filed for the rest, the acceptance criteria met, and the checks re-run.
- **A PR that touches `.agents/mode.json` is the user's to merge**, whatever else it changes: it can lower the mode or widen the grant this section runs on.
- **Never bypass protection.** No `gh pr merge --admin`. If the branch rules need an approval or a check the agent can't supply, the merge is the user's: say what is missing.
- **In enterprise mode, stop at the merge** and ask for the human approval the mode requires.
- **Report each merge** in the session's report, with the PR, the review comment and the issues filed, so the user can still reverse it.
