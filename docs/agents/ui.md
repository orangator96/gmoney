# UI guide

How a gmoney screen looks once it moves to Tailwind and shadcn/ui. Taken from the sidebar (built) and the approved Transactions
boards. How the two stylesheets live together is in `apps/web/CLAUDE.md`; wording, logo and Glen are in `docs/brand/README.md`.
If a screen needs something this page and its board don't answer, that's a design decision: ask for Opus.

The boards have plain inline styles. Copy their sizes and layout, never their hex colors: use the names below.

## Space and size

- Only six steps: `1 2 3 4 6 8` (4, 8, 12, 16, 24, 32px). 1 between a label and its field, 2 inside a control and between buttons, 3 or 4 inside a
  card, 4 between blocks of a page, 6 for the page's own padding (4 on a phone).
- Controls are 32px tall (`h-8`), 28px inside a table row, and at least 44px under a finger.
- A table row with two lines of text is 45px (4px above and below), a one-line compact row 32px, a list row on a phone 64px. Cells are padded
  8px sideways; the header is 36px.
- Corners: `rounded-md` (6px) for a field or small button in a row, `rounded-lg` (8px) for buttons, tabs and inner boxes, 12px for tables, cards and
  panels (add `--radius-2xl: 12px`), round for approve buttons and avatars.
- One border color (`border`). A card has a border and no shadow; only things that float (menus, the selection bar) have one.

## Text

| Size | Use |
| --- | --- |
| 20/28px bold | The page's title, and the name and amount at the top of a details panel. Add `--text-xl: 20px` with a 28px line |
| 14/20px | Everything else. Semibold for a payee waiting for review and for primary buttons, medium for one that's done |
| 12/16px | The bank's description, table headers and field labels (semibold), counts and keys. Nothing smaller, except the glyph inside a 16px `SourceMark` and the 11px letter of the 18px `BankMark` |

Inputs are 16px on a phone, or iOS zooms in. Dates are mm/dd/yyyy; dates and amounts use tabular figures. Headers are in sentence case.
Today's approved board (`TodayInvestments`) is larger on purpose: a 32px heading and 40px figures in Nunito (`font-display`), uppercase 13px
labels on its two top cards, 16px card titles, list rows of a 20px line with 5px above and below, and paragraphs at line height 1.35.

Leave out any line a person can do without: no explanation under a title, no label that repeats what a mark or a place already says. Details that
help once go in a `title`.

## Color

| Meaning | Name |
| --- | --- |
| Page, card, sidebar | `background`, `card`, `sidebar` |
| Text, second-rank text, quiet text | `foreground`, `secondary-foreground`, `muted-foreground` |
| The one main action, the chosen tab | `primary` with `primary-foreground` |
| Selected row, add row | `sidebar-accent` |
| Money out, money in, pending money | `destructive`, `success`, `muted-foreground` |
| Money out and money in as bars in a chart | `spend` (`--spend`), `success`: a red beside green can't be told apart by some people |
| The ring's slices, largest first, and "Other" | `slice-1` to `slice-6` (`--slice-1`…), `slice-other`, `slice-uncategorized` (also Uncategorized in the table and Money flow). Used for these only, with names beside them |
| Pending, a warning | `warning` on `--warn-soft` (add it as `warning-soft`) |
| Outline of a field or a guess | new `input`: `--field: #b9ae93`, dark `#6a6b60` |

Dark mode follows from the variables: never write a `dark:` class or a hex color in a component. Color is never the only sign: money out also has a minus.

## Which component

Add each to `src/ui/` when the first screen needs it, and use it from then on.

| Need | Use |
| --- | --- |
| The main action, one per area | `Button` `primary` |
| The action on Today's dark green card | `Button` `gold` |
| Another action | `Button` `outline` |
| A quiet action such as Cancel | `Button` `ghost` (a sidebar row is `nav`, the default) |
| A picture-only action | `Button` `icon`, always with `aria-label` and `title` |
| Two to four views of the same list | `Tabs`: a 32px bordered strip, the chosen one filled with `primary` |
| Text, date or amount | `Input`, `Textarea`, `Select` (the native one) |
| A count in the sidebar | `Badge` |
| A state in words (Closed, Used) | `StatusWord`: 12px semibold, 6px corners, outlined, or filled for a warning |
| Where the bank is with a row | `BankMark` (`transactions/ClearedMark.tsx`): a letter in an 18px circle, with its word where no "Bank" heading is |
| A boxed part of a page | `Card` |
| A keyboard key | `Kbd` |
| A label with its value | `Field`: an 88px label, then the value, both left-aligned. Stacked with the label on top in a phone form |
| A small floating panel | the browser's `popover` attribute |
| A dialog, or the sidebar on a phone | the browser's `<dialog>` with `showModal()`: focus, Escape and the backdrop come with it |

No Radix or Base UI: the browser covers what we need (see `apps/web/DESIGN.md`). jsdom may lack `showModal` and `showPopover`; stub them in the test setup.
Give a floating panel or `<dialog>` an explicit `role="dialog"` and an `aria-label`: the shortcut handler in Transactions looks for that attribute to stay out of the way.
The category picker and the column filters keep their own code and get this page's look.

## Patterns

- **A box means it's waiting for you.** Dashed is a guess, with the small round `SourceMark` before the name. A solid outline is empty and reads "Uncategorized", on every screen.
  A settled value is plain text that shows its outline on hover and keyboard focus. An approved row is settled: it has no box, even when it is empty. The same goes for approve: a ringed green check waits, a bare gray one is done.
- **A question gets its own line** under the row it's about, starting at the payee, followed by its answers: the main one `primary`, the other `outline`. When the line
  needs a decision (the bank changed something), the row and its line are both tinted `warning-soft`, so it can't be read as the next row's.
  Say what changed, not what to do about it: "Bank changed the amount from −$45.12 to −$46.00", then Approve.
- A list that opens to change a row's payee or category ends with a **Manage payees** or **Manage categories** link to its
  Settings section, on that row's value. Not where the list isn't changing a row (the bulk bar, the add row), nor in the split editors (leaving would drop the
  unsaved split), nor for view only.
- **Settings** is a column of blocks, at most 880px (Payees takes the full width, its details beside the list, and the strip
  of sections is full width on every section): a 14px semibold heading with its actions at the right over one bordered box of rows
  (`src/settings/Block.tsx`). No card inside a card, and no paragraph under a heading: that goes in its `title`.
- **Back** is one arrow in the top bar and the phone's bar, there whenever an earlier page of the app is behind this one.
  A screen doesn't draw its own "Back to" for that; a report's way up a level (`WayBack`) is a different thing.
- **Page header:** title and count at the left; search at the right. Tabs go below, with the list's own tools at the right end and, last,
  the list's main button (Add), so it sits next to what it adds to. A page with no list keeps its main button in the header.
- **A search box with text in it has a × that clears it** (`table/Search.tsx`), and a search never follows from one account's list
  to another's.
- **Data tables work like the Transactions register.** The same column filters, search (`/`), sort (the register's
  headings and chip are in `apps/web/src/transactions/sorting.tsx`), row height and shortcuts controls, in the same places. Comfortable and compact rows are switched by one component,
  the pair of icon buttons at the right above the table. Reuse the register's parts; don't copy them or draw another.
- **Rows line up.** Every row's cells are vertically centered, and a header sits exactly over its values, on the same side.
- **Phone:** a 56px bar with the menu, title and icon buttons; details and forms fill the screen with their actions in a bar at the bottom; nothing scrolls sideways
  except a tab strip. Beside **Back**, the bar's Undo shows only when there is something to undo, so the title has room.

## Motion

- A report glides from what it was to what it is in 400ms, slow at both ends, when its dates, accounts or category change or
  it opens. Mark what should move (`glide()` in `apps/web/src/reports/glide.ts`); don't add a CSS transition of your own to it.
- At rest every number is real, nothing waits for motion, and with `prefers-reduced-motion` nothing moves.
- While a report plays, bars fill from pale to solid and small light dots run along Money flow's streams
  (`tailwind.css`); the dots stay still and unseen with reduced motion.

## Before the pull request

Look at it with sample data (`docs/agents/running.md`) at 1440, 1280, 1024 and 390px, light and dark, and by keyboard alone. Compare it with its board side by side.
