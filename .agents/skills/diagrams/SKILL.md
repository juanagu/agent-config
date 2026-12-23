---
name: diagrams
description: "Draws a diagram as a Mermaid block inside the Markdown doc it explains: which type answers the question, how to keep it readable, how to tie it to the code it shows, and how to check that it renders. Trigger when a doc, ADR, issue or plan needs an architecture, sequence, data-model, state or user-flow diagram, or when an existing one is wrong. Not for charts of data or UI mockups (designer)."
---

# Diagrams

A diagram earns its place when a reader would otherwise draw one. It lives as a `mermaid` block in the doc, where GitHub draws it and a review sees it change line by line. No image files, no generator to install.

## Pick the type from the question

| The question | Block |
| --- | --- |
| What talks to what? | `flowchart LR`, with a `subgraph` per boundary |
| What happens, in what order, between services? | `sequenceDiagram` |
| What data is there, and how is it related? | `erDiagram` |
| What states can this be in, and what moves it? | `stateDiagram-v2` |
| What does the user go through? | `flowchart TD`, with decisions as `{ }` |

One question per diagram. Two questions are two diagrams.

## Make it readable

- **About a dozen nodes at most.** Past that, split it or go up a level.
- Name nodes as the code or the team does, with the role underneath: `api["orders-api<br/>Fastify"]`. No unexplained abbreviations.
- **Label the arrows** with what crosses: `-->|order.created|`. An unlabelled arrow only says "related somehow".
- One direction, main path first. Dotted (`-.->`) means asynchronous; say so in the text.
- In a sequence, show the main path plus the one failure that matters (`alt` / `else`), not every one.
- In a data model, keep keys and the fields the text mentions.
- Leave colours to the theme, so it works in light and dark.
- Quote a label with punctuation (`["pay (retry)"]`), and don't use a bare `end` as a node's name: both break the parser.

```mermaid
sequenceDiagram
    participant W as Web
    participant A as orders-api
    participant Q as Queue
    W->>A: POST /orders
    alt stock is available
        A->>Q: order.created
        A-->>W: 201 order
    else sold out
        A-->>W: 409 OUT_OF_STOCK
    end
```

## Tie it to the code

- Read the code before drawing it. What is proposed and not built yet says so in its label or the sentence above.
- The doc's `code:` frontmatter lists the files that would make the diagram wrong (`AGENTS.md`, Knowledge), so `docs-check` warns when they change. Under the block, one line names the main ones: `Source: src/features/orders/api/routes.ts`.
- A sentence before the block says what to see in it. Someone who can't see the picture should still get the point.

## Check it

Look at it drawn, on the pushed branch on GitHub or in an editor preview: a syntax error shows as an error box, and only there. If you couldn't, say it hasn't been seen rendered. Don't fetch a renderer to check one, and don't paste a private diagram into an online editor.

A picture drawn with another tool (an archify JSON with its SVG and PNG) stays while it is right. When its content changes, replace it with a block here and delete its files.
