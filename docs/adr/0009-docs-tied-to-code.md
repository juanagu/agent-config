# ADR 0009: Docs and diagrams tied to the code they describe

Date: 2026-12-19. Status: accepted.

## Context

Agents write code faster than a person can read it line by line, so people review a change through its docs and diagrams. That only works while those are true, and nothing said when one stopped being true: a doc names no code, and neither did the diagrams. Most of them were Mermaid blocks, because the rule to use archify lived in `technical-writer` alone and the briefs written by the main session asked for Mermaid.

## Decision

- New diagrams are drawn with archify, in docs and ADRs, and embedded as a PNG, which every repo host draws and which can carry a stamp. The JSON source, the SVG and the PNG are committed; the HTML, close to 1 MB, is not, since the JSON makes it again.
- A Markdown doc that describes code lists it under `code:` in its frontmatter, the form feature readmes already use (ADR 0008). A diagram cites its code in archify's own `sources`, which archify checks against the commit it names.
- `templates/docs-check.mjs`, copied to `scripts/` in each repo beside `feature-map.mjs`, reads both from the last commit. It **fails** on what is certainly wrong: a listed path that is gone, a diagram with no picture, a picture not made from this version of its source. It **warns** when the branch changed listed code after the doc's last edit, because only a reader can tell whether the doc is now wrong.
- A picture carries the hash of what its JSON draws, in a PNG text chunk that `--stamp` writes after an export. Dates and commit order can't tell: a picture exported early on a branch and a source edited later both count as changed, and an edit that draws nothing new exports the same bytes, which would leave an error nobody can clear.
- The pre-push template runs it, and `open-pr` settles each warning: the doc is updated, or the PR says why it is still right. The PR description has a section for what changed in the design, which is where a reviewer starts.
- Feature readmes stay out (they change when they would mislead, not with every commit, and the feature map checks their paths), and so do ADRs (and PRDs and RFCs, where a project keeps them) with the code their diagrams cite, since they record a moment; their pictures must still match their sources. Only `docs/` folders, READMEs and the repo's top-level Markdown are read, since elsewhere `code:` may be a site's own content field.

## Alternatives

- **Mermaid everywhere.** It reads as text in a diff and needs no Chrome, but it cites no code, and Microsoft's docs list syntax its renderer doesn't support, `flowchart` among it.
- **A hook on every agent turn.** It would speak up sooner, but it runs before the work is finished, costs context each time, and differs in each of the four tools. Pre-push is one script for all of them, and for people.
- **Failing the push on a possibly stale doc.** It would be obeyed by touching the doc without reading it.
- **archify's `code-analysis drift`.** It compares a diagram with the imports in the code, but only for JavaScript and TypeScript, and only `architecture` diagrams.
- **A step in the CI template.** The warning needs the branch's history against trunk, which the template's shallow checkout doesn't fetch, and the errors are what pre-push already stops. It can join the template later if pushes with `--no-verify` let broken docs through.

## Consequences

- The check sees only what a doc lists. A doc with no `code:` list is never reported, and code nobody lists has no doc to go stale: `open-pr` asks for that case by hand.
- It knows that code changed, not whether the words are true. A test listed beside the code is what proves a rule.
- A path inside a git submodule can't be listed, because the commit doesn't hold its files; the submodule's own folder can.
- A doc that lists a whole folder warns on every change to it, so docs list files.
- A diagram's JSON names a commit. After a squash merge a branch's commit is gone, so diagrams name one the base already has when they can.
- Exporting a diagram needs Chrome, and a PNG shows no readable diff; the JSON beside it does.
- Existing Mermaid blocks stay until their doc is rewritten.
