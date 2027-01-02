# Rename a shopping list (draft, not approved)

Web app, English only, light theme only. Mobile-first; 390 is the base. The list page exists; this adds renaming. The artboard, `rename-list.html`, is published beside this spec with every state below at 390, 768 and 1280; it matches the text and was checked against it.

**Where it lives.** On the list's own page, beside its title: it acts on this list, and that is where someone notices the name is wrong. Considered and rejected: Settings (not about the account) and the overview's row menu (the page already opens from there in one tap).

## Interaction

- An `Edit` button follows the title. Its accessible name is "Edit list name". It is 44 × 44.
- Activating it replaces the title with a text field holding the current name, all selected and focused, with a visible label "List name", and two buttons: **Save** (primary) and **Cancel**.
- Enter saves. Escape and Cancel restore the title. After either, focus returns to `Edit`.
- Leaving for another page of the app with an unsaved change asks "Discard the new name?" with "Keep editing" (focused first; Escape does the same) and "Discard". Keeping returns focus to the field. Closing or reloading the tab gets the browser's own prompt.

## States

| State | What the user sees |
| --- | --- |
| Default | Title, `Edit`. A long name wraps, to 60 characters, never truncated. |
| Hover, focus, active | `Edit` underlines on hover; focus is a 2 px `focus` ring, 2 px off the control, on every control. |
| Saving | Save reads "Saving…" and is `aria-busy`; a second submit does nothing; the field is read-only, and Cancel and Escape wait for the result. A save ends after 10 seconds at most. Under 300 ms nothing changes. |
| Saved | The title shows the new name, and a polite live region says "List renamed". |
| Empty | "Give the list a name." under the field, tied to it, focus in the field. Shown on Save, not while typing. |
| Over 60 characters | The field takes them all; Save shows "Use 60 characters or fewer. You have 74." the same way. |
| Name taken | Allowed. Two lists may share a name; each shows its date on the overview. |
| Failed or offline | "The name wasn't saved. Your change is still here." under the field, announced, with Save enabled. What was typed stays. |
| No answer in 10 seconds | "We couldn't confirm the new name was saved. Save again to be sure." the same way. Saving sets a name, so repeating it is safe. Cancel from here reloads the title from the server. |
| Renamed by someone else meanwhile | The last save wins; the page shows the server's name on its next load. Agreed with the user on the ticket. |
| No permission (viewer) | No `Edit`. |

## Layout

- **390**: field full width, Save then Cancel in one row under it, in reading and focus order. With the keyboard open both stay above it: the form is at the top of the page.
- **768 and 1280**: field 480 wide, the buttons on its right, same order.
- **At 200% text and at 320 px**: the buttons stack, full width, Save first. Nothing is cut.

## Values

- Text `ink` on `surface` 15.8:1. Error `danger` on `surface` 6.5:1, with an icon and text, not colour alone. Field border `ink-muted` 6.7:1. Save: `surface` on `ink` 15.8:1. Focus ring `focus` on `surface` 5.6:1.
- Field text 16 px. Controls 44 high, 12 apart.
- The swap doesn't animate.
