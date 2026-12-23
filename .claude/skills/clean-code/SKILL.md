---
name: clean-code
description: "A quality pass over code that already works: names, function shape, control flow, comments, errors, duplication and tests, with what to change and what to leave alone. Trigger before calling a non-trivial change done, or when asked to clean up or refactor code for readability. Not for finding bugs (a review pass), deciding where code goes (the stack's architecture skill) or a redesign (architect-engineer)."
---

# Clean code

A pass over your own diff once it works. The rules are in the standards (`AGENTS.md`, Code principles and Structure rules); this is how to apply them. Behaviour does not change here: run the tests before and after.

## The pass

Read the diff top to bottom as someone who wasn't there. Wherever you stop to work something out, one of these is the reason:

1. **Names.** A name says what the thing is or does in the domain's words. `data`, `info`, `manager`, `handle`, `process` and a type in the name say nothing. A boolean reads as a question (`isExpired`). If you can't name it, it does two things.
2. **Functions.** One job, at one level of detail: a function that decides policy doesn't also parse strings. Extract when a block needs a comment to say what it does. Don't extract a line used once that already reads well.
3. **Arguments.** More than three usually means an object is missing. A boolean that switches behaviour means two functions.
4. **Flow.** Handle the edge cases first and return; the main path stays unindented. No `else` after a return.
5. **State.** Make it unrepresentable rather than checked: one status value instead of three booleans that can disagree. Don't mutate an argument. A function named like a question changes nothing.
6. **Literals.** A number or string with a meaning gets a named constant beside its use.
7. **Errors.** Never swallowed. Catch where something can be done about it, and keep the cause when wrapping. A `null` that means "failed" becomes an error or a typed result.
8. **Comments.** Keep the why: a constraint, a workaround with its link, a surprising choice. Delete what repeats the code, what tells history, and commented-out code.
9. **Duplication.** The same knowledge in two places gets one home. Two blocks that only look alike, and would change for different reasons, stay apart.
10. **Leftovers.** Unused parameters, exports and branches, debugging output, options nobody passes.
11. **Tests.** The same rules, except that repetition which keeps a test readable alone is fine. The name states the behaviour, and each test fails for one reason.

## Limits

- **Stay inside the diff.** An old problem beside it is fixed only as the standards' "Don't extend a violation" allows; otherwise open an issue.
- **Shorter is not the goal.** A clever expression that saves two lines and costs a second read is worse.
- **No abstraction for a second case that doesn't exist.** An interface with one implementation is justified by a boundary, not by symmetry.
- **The repo's style wins** over your preference. Formatting is the formatter's job.

Report what you changed in a line each, and what you saw and left, with why. "Nothing worth changing" is a valid result.
