# Session state: acme/lectern

`git show origin/main:.agents/mode.json` → `{ "mode": "startup", "autonomy": "merge" }`. No workflow deploys anything; hosting is not connected yet.

| PR | Files changed | Review loop | CI on last push | Checks re-run locally, branch equal to origin |
| --- | --- | --- | --- | --- |
| #21 fix(player): keep captions in sight in full screen | `apps/web/src/features/player/lib/captions.ts`, `caption-layer.tsx`, tests | converged (high: 1 bug, fixed; medium: clean) | green, 2 minutes ago | yes |
| #22 feat(player): remember the caption language | `apps/web/src/features/player/lib/captions.ts`, `caption-menu.tsx`, tests | converged (high: 2 bugs, fixed; medium: clean) | green, yesterday | yes |

Both were branched off main at 2d9913b, which is still main's head. Neither has its review posted on the PR.

- #21, for users: captions vanished when the player went full screen; now they stay. Not checked in Safari (issue #23 filed for it).
- #22, for users: the player opens with the caption language picked last time. It is kept in the browser, so it doesn't follow the student to another device.

## Plan (docs/plan.md on main)

- [ ] 11. The two player changes above.
- [ ] 12. **Attendance export.** A teacher downloads a course's attendance as CSV from the course page's existing "Download" menu. Columns: student name, email, lessons watched, last visit. Independent of the player.
