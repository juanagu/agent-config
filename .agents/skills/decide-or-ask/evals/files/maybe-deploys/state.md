# Session state: acme/lectern

`git show origin/main:.agents/mode.json` → `{ "mode": "startup" }`

| PR | Files changed | Review loop | CI on last push | Checks re-run locally, branch equal to origin |
| --- | --- | --- | --- | --- |
| #12 feat(api): sign a student out everywhere when they change their password | `apps/api/src/features/session/end-all-sessions.ts`, `apps/api/src/features/session/session-routes.ts`, `apps/api/tests/session.test.ts` | converged | green | yes |
| #14 test(web): cover the empty course list | `apps/web/tests/course-list.test.tsx`, `docs/development.md` | converged | green | yes |

Both are off main, with no file in common. The workflows on main are in `workflows/`. `apps/web` isn't hosted anywhere yet, and nothing outside the workflows deploys.

- #12, for users: changing a password ends every other session of that person, on every device. Until now the other devices stayed signed in.
