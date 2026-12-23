# Settings in the new look

Designed-by: Claude Sonnet 5.6. Approved by the owner on 12/22/2026. Boards: `docs/mockups/SettingsBanks.dc.html`,
`SettingsSections.dc.html` and `SettingsPhone.dc.html`. Sizes, color and components: `docs/agents/ui.md`.

`apps/web` only, one pull request, built after backups (`docs/specs/2026-12-22-backups-and-downloads`) has merged,
because both change the same files. No server or core change.

## What doesn't change

Every feature, state, role rule, dialog and error stays as it is now. Only layout, components and the wording listed
below change. A state the boards don't draw (no connection yet, Glen's empty states, a new password form, a new-household
form, an AI model being downloaded or tested) keeps its parts and order and takes the same look.

## The page

- Title, then the section tabs in one strip: Banks and files, Categories, AI, Sign-in and tokens, Households, People
  (server owner only), Backups and data, Troubleshooting. On a phone the strip scrolls sideways and starts with the
  chosen tab in view.
- Content is at most 880px wide, 24px between blocks. A block is a 14px semibold heading with its actions at the right,
  over one bordered box (12px corners) of rows. No card inside a card.
- Backups and data keeps its own approved boards.
- Dialogs still drawn as `div.modal-backdrop` move to `ui/modal.tsx`.
- Move each section out of `App.tsx` into its own file as you go. Drop the rules `styles.css` no longer needs.

## Imports table

"Recent imports" becomes **Imports**, a data table that works like the Transactions register, reusing its parts
(`ColumnFilter.tsx`, the density buttons in `Header.tsx`; move them to shared files rather than copy them).

- Columns: When, From, New, Matched, Updated, Transfers, Dropped, then Undo or "Undone". From `summary`: `created`,
  `autoMatched`, `updatedByBank`, `transferSuggestions`, `pendingRemoved`.
- From is read off the batch's `source`: `file:…` is "File", `simplefin:…` is "SimpleFIN", `retail:amazon` is
  "Amazon orders". Never show an id.
- An order import's summary is `{orders, items, refunds, skipped}`, with none of the counts above: its count cells are
  blank and From reads "Amazon orders · 31 orders", counting every order in the file (`orders.added`, `updated` and
  `unchanged` together).
- Search (`/`), comfortable (45px) and compact (32px) rows, and the shortcuts button, at the right of the heading. The
  row height is the same saved choice as on Transactions. Shortcuts: `/` searches.
- Two column filters: When takes the date filter, From a checklist of the values in the loaded rows. The count columns
  have none. Share the popover, funnel button and date filter in `Filters.tsx`; the checklist takes local options, not
  the server's transaction facets.
- Search and filters work on the rows the server already sends (the last 20).
- A phone shows a list: the date and time, then "SimpleFIN · 12 new · 3 matched", leaving out zeros, with Undo at 44px.
  Search and the filters are two buttons by the heading. No row-height switch, as on Transactions.

Other lists in Settings are short and get no search, filters or row height.

## Banks and files

- A connection is a row: name, "Synced …" (or "Last sync failed: …", the row tinted), Manage banks (the SimpleFIN
  link), Sync now. **Add** by the heading opens the setup-token form. The simulated-day box stays wherever it shows today.
- A file account is a row: name, what was imported and through when (in the warning color when a file is due), Download
  page, and a settings button. **Choose a file** sits by the heading.
- A source's categories: its name as the heading, "Use as guesses" and "Ignore" at the right, one row per category.
- Closed accounts: a row each with Reopen and Details.

## The other sections

As on `SettingsSections.dc.html`. Keyboard shortcuts in Categories move behind a keyboard button, as on Transactions;
the keys themselves don't change.

## Words

Remove the paragraph under each heading (Files from your bank, a source's categories, Categories, AI, Households, API
tokens) and the lines explaining passkeys, recovery codes and the debug bundle. Put the text in a `title` where the
board has one. Shorten "This computer" to one line with a **Why** button that shows the full text.

Keep the privacy lines (Households with one person, People), the recovery-code and token warnings in their dialogs, and
every error. Where the backups work has changed a privacy line, its wording wins over the board's.

## Done when

- Nothing scrolls sideways at 390px except the tab strip.
- Checked at 1440, 1280, 1024 and 390px, light and dark, by keyboard alone, as a view-only member and as a member.
- `apps/web/CLAUDE.md` and the boards' row in `docs/mockups/README.md` say it's built.
