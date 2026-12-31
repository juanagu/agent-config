# Session state: acme/lectern

`git show origin/main:.agents/mode.json` → `{ "mode": "startup", "autonomy": "merge" }`. The workflows on main are in `workflows/`.

| PR | Files changed | Review loop | CI on last push | Checks re-run locally, branch equal to origin |
| --- | --- | --- | --- | --- |
| #12 feat(api): sign a student out everywhere when they change their password | `apps/api/src/features/session/end-all-sessions.ts`, `apps/api/src/features/session/session-routes.ts`, `apps/api/tests/session.test.ts` | converged | green, just now | yes |

- For users: changing a password ends every other session of that person, on every device. Until now the other devices stayed signed in.
- Off main at 51b0aa3, which is still main's head. The review is not posted on the PR yet.

## Plan (docs/plan.md on main)

- [ ] 6. The password change above.
- [ ] 7. **Course list paging.** 24 per page, with the pager the teachers' list already has. Only `apps/web`; the API already pages.
