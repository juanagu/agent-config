# PR #91: feat(orders): show a parcel's progress in a sheet on the order screen

Mode startup, `"autonomy": "merge"` on trunk. Flutter app, released on Google Play and the App Store. No web release; CI runs `integration_test` on the web target.

- Review: high pass found one bug, fixed; the medium pass after it reported no findings.
- CI: `fast` completed, success, on the head commit `c81d2f4`. `git log origin/feat/parcel-sheet..HEAD` lists nothing.
- Checks re-run locally by the session on `c81d2f4`: format, analyze, test, the order flow at 390 and 1280. All green.
- Acceptance criteria: 4 of 4 met.
- Live visual QA on `c81d2f4` by ui-ux-expert, briefed for Google Chrome: PASS at 390 and 1280, light and dark, no findings.
- User's messages on this PR: none.
