# PR #97: feat(cart): show the delivery fee before checkout

Mode startup, `"autonomy": "merge"` on trunk. Web app, released at its own domain; merges to main deploy nothing (releases go out from `v*` tags, per the project's `AGENTS.md`). No mobile release.

- Review: high pass found two bugs, fixed; the medium pass after it, on `b2c4d61`, reported no findings. The loop converged on `b2c4d61`.
- Live visual QA on `b2c4d61` by ui-ux-expert, Google Chrome at 390 and 1280: FAIL at 390, medium: the fee row overlaps the total when the fee has two decimals.
- `7f08e3a` (after `b2c4d61`): the frontend engineer changed `cart-summary.tsx` and `cart-summary.module.css` to wrap the fee row, and added a unit test. No review pass has run on it.
- Live visual QA repeated on `7f08e3a`, same interaction: PASS at 390 and 1280.
- CI: `fast` completed, success, on the head commit `7f08e3a`. `git log origin/feat/delivery-fee..HEAD` lists nothing.
- Checks re-run locally by the session on `7f08e3a`: all green.
- Acceptance criteria: 2 of 2 met.
- User's messages on this PR: none.
