---
name: web-design-guidelines
description: "Reviews web UI code against a checklist of interface rules: semantics, keyboard and focus, contrast and target size, forms, states, layout, motion, copy, and loading. Reports findings as file:line. Trigger when checking web UI source against the rules. When the user asks to audit or review how a page works or looks (accessibility, keyboard focus, visual), dispatch the ui-ux-expert agent instead: it runs the page and loads this itself. Not for choosing a visual direction (frontend-design), deciding placement or flow (designer), or native apps."
---

# Web design guidelines

Read the files you were given (or the diff's UI files), check them against the list, and report. Look at the running page too when you can: contrast, focus order and overflow are only guesses from source. Fix nothing unless asked.

## Semantics

- Something that acts is a `<button>`; something that navigates is a link with an `href`. No click handler on a `div`.
- One `h1`, headings in order, landmarks (`main`, `nav`, `header`), and a skip link where a header repeats.
- An icon-only control has an accessible name. A decorative icon is `aria-hidden`; a meaningful image has `alt` that says what it means here.
- ARIA only where no native element does it, and then the whole pattern: role, state and keyboard.
- Text that changes without a page load (a toast, a result count, an error) is in a live region.

## Keyboard and focus

- Everything the mouse can do, the keyboard can, in the order it is read. No positive `tabindex`.
- Focus is visible on every control. `outline: none` without a replacement is a finding.
- A dialog takes focus, keeps it, closes on Escape and gives it back. What is behind it is inert.
- Sticky headers don't cover the focused element or an anchor's target.

## Contrast, size and touch

- Text 4.5:1, large text 3:1, control borders and icons that carry meaning 3:1, in every theme and state. Placeholder text counts.
- Colour is never the only signal.
- A target is at least 24 by 24 px, and 44 where a thumb uses it. Its whole visible area reacts.
- Zoom isn't disabled. At 200% nothing is cut. Inputs are 16 px or more on a phone, or iOS zooms the page.

## Forms

- Every field has a visible label tied to it; a placeholder is not one.
- The right `type`, `inputmode` and `autocomplete`. Paste is never blocked, passwords and codes included.
- An error sits beside its field, says how to fix it, is tied with `aria-describedby`, and focus goes to the first one. What the user typed survives.
- Enter submits. While pending, the button shows it and a second submit does nothing. It isn't disabled before the user tries.
- Leaving with unsaved work warns; deleting asks or can be undone.

## States and content

- Loading, empty, error and partial states exist. An empty state says what to do next; an error offers a way out.
- Long names, long words, zero, one and thousands of items don't break it. `min-width: 0` where a flex child must truncate.
- Dates, numbers and money go through `Intl` in the page's locale. Numbers in columns use tabular figures. `lang` is set.
- Filters, tabs and pages are in the URL. Back does what the user expects.

## Layout, motion and loading

- No horizontal scroll at 390, except inside something meant to scroll. Safe areas respected where the page reaches the edge.
- Motion animates `transform` and `opacity`, never `transition: all`, can be interrupted, and stops under `prefers-reduced-motion`.
- Images have dimensions, so nothing jumps. What is above the fold isn't lazy; what is below is.
- Fonts don't hide the text while they load. Very long lists are virtualised.
- Dark mode sets `color-scheme`, so native controls follow.

## Report

Group by file, worst first, one line each:

```
src/features/checkout/pay-form.tsx:42  the card field has no label, only a placeholder; add a visible <label>
```

Say what breaks and for whom when it isn't obvious. Mark what you couldn't check from source as unchecked, never as passing. A file with nothing to report gets "no findings". Skip matters of taste.
