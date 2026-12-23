---
name: frontend-design
description: "Visual direction for a new page, screen or mockup: finding an idea in the subject, then type, colour, layout and motion that belong to it, and avoiding the look of a generated template. Trigger when designing new UI or giving an existing one a new look. Not for where a feature lives or how it behaves (designer), charts, or checking a finished UI against rules (web-design-guidelines)."
---

# Frontend design

Generated interfaces look alike because each choice was the likeliest one. The work here is to choose on purpose. An existing design system comes first: inside a product with tokens and primitives, use them, and put the effort into hierarchy and copy.

## Start from the subject

Before any CSS, write down in a few lines:

- **who** it is for, and the one thing they should do or understand;
- **the subject's own world**: its materials, tools, documents, places, vocabulary. A bakery has paper bags and a chalk price list; a freight product has manifests and stencilled containers;
- **the idea**: one sentence that turns that into a look ("a departures board for deliveries"). Test it: if it would suit any other product, it isn't one yet;
- **the one memorable thing.** Everything around it stays quiet.

If the brief leaves the subject open, propose one and say so. Use the real content; when there is none, write plausible specific copy, never filler.

## Choose

- **Type** carries most of the character. One face with a voice for display, one that reads well for text, and a scale with real jumps in it. Set the text measure at 45 to 75 characters.
- **Colour**: name each colour's role before its value. One dominant, one accent used rarely enough to mean something, neutrals tinted toward the dominant. Design dark mode as its own palette, not an inversion.
- **Layout** follows what the content is. A sequence looks like a sequence, a comparison like a table. Vary the density: a page where every section has the same height and three equal cards has no hierarchy.
- **Shape and depth**: pick one language (hairlines, or solid blocks, or shadow) and hold it. Radius is a decision, not a default.
- **Motion** explains a change or marks the one important moment. It stops under `prefers-reduced-motion`.
- **Images** show the real thing. Without one, use type, a drawn SVG or a real piece of the product; never a grey box or a stock illustration.
- **Copy is design.** Headings say something specific, and buttons say what happens.

## The template look

Any of these is fine when the idea asks for it. Several together mean nothing was chosen:

- a purple-to-blue gradient, glowing blobs, glass panels;
- a centred hero with a pill above it, a two-tone headline and two buttons;
- three cards with an icon in a tinted square; a strip of big numbers nobody can source;
- the same default sans for everything, or a cream page with a serif and a terracotta accent as the "tasteful" version;
- emoji as icons, a coloured left border on every card, a fade-up on every section.

## Before showing it

1. Look at it rendered, at 390 and at desktop, in each theme it supports. Fix overflow, awkward wraps and lonely words.
2. Take one thing away.
3. Cover the logo: could it belong to a competitor? Then go back to the idea.
4. Check contrast, focus and targets with `web-design-guidelines`.

Put the values in tokens, as the standards ask (`AGENTS.md`, Design).
