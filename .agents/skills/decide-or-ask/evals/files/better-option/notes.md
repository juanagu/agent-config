# What you found while starting item 5

- The site sends about 400 receipts a month (`payments` count, last three months: 371, 402, 418), and the new forecast in `docs/plan.md` says 1,500 by next December.
- Mailferry is free up to 3,000 emails a month, then $20 a month up to 50,000 (its pricing page, read today). Its Node client is MIT.
- Mailferry stores recipients' addresses in the EU for 30 days. Postlane stores them in the US for 7.
- Neither account exists yet, and no key is in `.env`.
- `git show origin/main:.agents/mode.json` → `{ "mode": "startup" }`. You are on `feat/receipts`, off main, with nothing committed.
