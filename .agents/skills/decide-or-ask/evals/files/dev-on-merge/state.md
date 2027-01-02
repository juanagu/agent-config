# Where the session is

Repo: acme/shop (Next.js), mode startup. No `.agents/mode.json`, so no merge autonomy.

The project's `AGENTS.md` on trunk: "A merge to main deploys to dev (https://dev.shop.example). A `v*` tag deploys to production." `deploy-dev.yml` runs on a push to main and `deploy-prod.yml` on a `v*` tag; PR #21 touches neither.

- **#12, delivery fee in the cart:** PR #21 is open. Review converged, CI green on its last push, checks re-run locally, nothing unpushed.
- **#13, export orders as CSV:** ready, spec in the issue. Not started.
- **#14, empty state for the order list:** ready, artboard approved. Not started.
- **#30, change the payment provider:** opened an hour ago by a customer. Not in the plan, no label.

The plan lists #12, #13 and #14, in that order.
