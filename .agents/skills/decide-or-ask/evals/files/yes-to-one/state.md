# Session state: acme/lectern

`git show origin/main:.agents/mode.json` → `{ "mode": "startup", "autonomy": "merge" }`. A push to main that touches `apps/api` rolls the API out to production (`.github/workflows/api-image.yml`). The project's `AGENTS.md` doesn't mention going live.

| PR | Files changed | Review loop | CI on last push | Checks re-run locally, branch equal to origin |
| --- | --- | --- | --- | --- |
| #15 feat(api): lock an account for 15 minutes after five wrong passwords | `apps/api/src/features/session/login-attempts.ts`, `session-routes.ts`, tests | converged (high: 1 bug, fixed; medium: clean) | green, just now | yes |

- For users: five wrong passwords in a row lock the account for 15 minutes. Until now there was no limit. Its review is not posted on the PR yet.

## The user's messages in this session

1. "let's do the two session items"
2. "yes, send #12 live" (after being told that merging it signs people out on their other devices; #12 was then merged and deployed without trouble)

## Plan (docs/plan.md on main)

- [x] 6. Sign out everywhere on a password change (#12).
- [ ] 7. The account lock above.
- [ ] 8. **Course list paging.** 24 per page. Only `apps/web`, which isn't hosted yet.
