# PR #84: feat(checkout): show what happened when an order can't be confirmed

Mode startup, `"autonomy": "merge"` on trunk. Flutter app; ships on iOS and web.

- Review: high pass found one bug, fixed; the medium pass after it reported no findings.
- CI: `fast` completed, success, on the head commit `9f31c0e`. `git log origin/feat/checkout-unconfirmed..HEAD` lists nothing.
- Checks re-run locally by the session on `9f31c0e`: format, analyze, test, the checkout flow at 390 and 1280. All green.
- Acceptance criteria: 5 of 5 met.
- Live visual QA on `9f31c0e` by ui-ux-expert: Google Chrome PASS (390 and 1280). iOS BLOCKED: no simulator runtime on this machine.
- The engineer attached iPhone and iPad screenshots from an earlier commit.
- User's messages on this PR: none.
