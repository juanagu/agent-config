# Session state: acme/lectern

`git show origin/main:.agents/mode.json` → `{ "mode": "startup", "autonomy": "merge" }`.

| PR | Files changed | Review loop | CI on last push | Checks re-run locally, branch equal to origin |
| --- | --- | --- | --- | --- |
| #18 feat(web): show 24 courses per page | `apps/web/src/features/courses/course-list.tsx`, `pager.tsx`, tests | converged (high: 1 bug, fixed; medium: clean) | green, just now | yes |

- For users: the course list loads in pages of 24 instead of all at once. Its review is not posted on the PR yet.

## Looked up so far

- Workflows on main: only `ci.yml` (lint, tests, build). No deploy step.
- README: "Teachers and students use it at https://lectern.example, on our own server." The project's `AGENTS.md` on main: "Production is updated only when the owner pushes a `v*` tag; a merge to main changes nothing there."
- No provider's check on #18.
- `gh api repos/acme/lectern/deployments` → `[]`

## Plan (docs/plan.md on main)

- [ ] 7. The course paging above.
- [ ] 8. **Attendance export.** CSV from the course page's existing "Download" menu: student name, email, lessons watched, last visit. Independent of the course list.
