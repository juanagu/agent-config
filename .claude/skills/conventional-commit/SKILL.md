---
name: conventional-commit
description: "Writes a commit message in the Conventional Commits form from the staged diff: type, optional scope, imperative summary, a body that says why, breaking changes and issue references. Trigger whenever work is being committed, or when a PR title needs the same form. Not for writing a PR description (open-pr) or a changelog (technical-writer)."
---

# Conventional commit

1. **Read what will be committed**: `git status`, then `git diff --cached` (`git diff` when nothing is staged yet). The message comes from the diff, not from memory of the session.
2. **Stage by name.** Add the files that belong to this change; never `git add -A` over files you did not look at. Leave out `.env` files, keys and build output.
3. **One change per commit.** Two unrelated changes are two commits. If the summary needs an "and", check whether it is really one.
4. **Write the message**, commit, and let the hooks run. When one fails, fix what it reports; never skip it.

## The form

```
<type>(<scope>): <summary>

<body: why, and what a reader can't see in the diff>

<footer: BREAKING CHANGE: ..., Closes #123>
```

| Type | For |
| --- | --- |
| `feat` | something a user or caller can do now and could not before |
| `fix` | a bug: behaviour that was wrong is right |
| `perf` | same behaviour, faster or lighter |
| `refactor` | same behaviour, different structure |
| `test` | tests only |
| `docs` | documentation only |
| `build`, `ci` | build system and dependencies; pipelines |
| `chore` | upkeep that fits none of the above |
| `revert` | undoes a commit, named by its hash in the body |

- **The type is what changed for the user of the code**, not which files moved: a bug fixed by restructuring is a `fix`.
- **Scope** is the feature or package, in the words the repo's log already uses (`git log --oneline -20`). Leave it out rather than invent one.
- **Summary**: imperative ("add", not "added"), lower case, no full stop, 72 characters at most with the prefix. It says what the change does, not "update files" or "address comments".
- **Body** only when the why isn't obvious. Wrap near 72.
- **Breaking change**: `!` before the colon, and a `BREAKING CHANGE:` footer saying what a caller must do.
- Match the language the repo's log is written in, and any convention its own docs set over this one.

A message with a body or special characters goes in through a quoted heredoc (`git commit -F - <<'MSG'`), so the shell expands nothing in it.
