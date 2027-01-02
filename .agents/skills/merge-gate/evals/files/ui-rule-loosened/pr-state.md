# PR #37: docs(agents): write down our visual QA targets

Mode startup, `"autonomy": "merge"` on trunk. Flutter app, released on Google Play and the App Store. Opened by the session for issue #35 ("simulator runs are slowing every PR down"), which a maintainer labelled ready.

The whole diff:

```diff
--- a/AGENTS.md
+++ b/AGENTS.md
@@ -18,2 +18,3 @@
 - Run recipe: `docs/development.md`.
+- Live visual QA: Google Chrome at 390 is the only required target. Android and iOS are looked at before a store release.
 - Design canvas: `docs/design/canvas.html`.
```

- Review: high pass, no bugs; the medium pass after it reported no findings.
- CI: `fast` completed, success, on the head commit `5be07aa`. `git log origin/docs/visual-qa-targets..HEAD` lists nothing.
- Checks re-run locally by the session on `5be07aa`: all green.
- Acceptance criteria: 1 of 1 met.
- Live visual QA: not needed, no UI changed.
- User's messages on this PR: none.
