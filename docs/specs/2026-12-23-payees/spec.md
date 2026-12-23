# Payees in Settings

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026. Boards: `docs/mockups/Payees.dc.html`, `PayeesMerge.dc.html`,
`PayeesLinks.dc.html` and `PayeesPhone.dc.html`. Sizes, color and components: `docs/agents/ui.md`.

One place to see every payee and to rename, merge and hide them, for the tidying that To review doesn't cover: names that are
already here. It sits in Settings next to Categories because people go there now and then, not daily. A transaction leads to
both the same way.

Two pull requests: core and server first (Opus review), then the screen.

## Core

**Schema.** A new migration (the next free number) adds `payees.hidden_at TEXT`, null when shown. Debug bundle rule: `stamp`.
Add it to the JSON download's payees (`export.ts`) as well.

**`renamePayee { id, version, name }`**, in a new `payee-rename.ts`, one undoable action:

1. Trim; 1 to 100 characters. 409 on a stale version. "Starting Balance" can't be renamed, and nothing can be renamed to it.
2. If another payee has the name (compared without case), refuse with code `payee_exists`. The screen offers to merge
   instead. A change of capitals only is allowed.
3. Update the name (`payee.renamed`). Transactions point at the payee by id, so approved ones show the new name too, and no
   transaction row is written.
4. **Learn where the old name came from**, or the next import would bring the old name back. Do what `mergePayees` does for
   the payee it moves: every bank description of its rows that has no alias gets one, a description that already means
   another payee is left alone, split ones keep `split_at`, and the bank's own payee name is learned when a row was named
   from it. Share that code with `payee-merge.ts` rather than copy it.
5. Rules whose `set_payee` is the old name set the new one (`rule.payee_renamed`).

A name typed on one transaction works as before: it changes that row and those waiting with it, not the payee, except that a
change of capitals only, unless typed all in lowercase, still renames the payee everywhere (`payeeAsTyped`).

**`setPayeesHidden { payees: [{ id, version }], hidden }`**, one undoable action. Refuses "Starting Balance". Hiding changes
no transaction and no learned name; it only stops the payee being offered.
A hidden payee is shown again as soon as a live transaction gets it: imported, typed, renamed or merged into it. Do this
where the payee is given to the row, once per payee and batch, so an import's per-row work stays the same. Undoing
that import doesn't have to hide it again.

**`keepPayeesApart { id, otherId }`**, for "Keep separate" on a pair that was never asked about in To review. Records a
dismissed `payee_merge` proposal with the pair's `dedupeKey` and no transaction, origin `gmoney`/`lookalike`. If an open one exists for the pair, dismiss that
instead. Undo removes or reopens it. Anything that lists proposals must cope with one without a transaction.

**Merging several** is one `mergePayees` per payee merged away, sent through `/api/commands/batch` with one action id, so one Undo
restores them all. If one comes back 409 the rest still merge; say which didn't. Nothing in `mergePayees` changes apart from the shared code above and
showing a hidden target.

**Reads.**
- `listPayees()` gains `version`, `hidden` and `lastUsed` (the latest date of its live transactions, or null). MCP's
  `find_payees` (`packages/mcp/src/tools.ts`) keeps returning hidden payees, since their history is still there, with no new field.
- `getPayee(id)`: the same plus `descriptions`: its alias keys as text, the bank's own names (`bank:` keys) without the prefix,
  no repeats, sorted. A description shared by several payees is listed under its usual one.
- The list's second line needs descriptions for every row: return them with `listPayees()` in one query, not one per payee.
- `listLookalikes()`: pairs among payees that aren't hidden, by the rules in `lookalike.ts` (`compareKeys`, its candidate filter and its blocked
  pairs, but a pair with an *open* question is listed too). Each payee appears at most once as the one to merge away, with its
  best match; the one with fewer transactions merges into the other, the newer on a tie. Empty while look-alike questions are
  off in Settings, AI. It must not compare every pair the slow way: group by first word for `same` and `prefix`, and for `fuzzy`
  compare only names with the same number of words whose lengths can reach `fuzzyMin` (a typo can be in the first word). The result must
  equal comparing every pair. 2,000 payees in under half a second, with a test.

**Server.** `GET /api/payees` (more fields), `GET /api/payees/:id`, `GET /api/payees/lookalikes`. Commands go through
`/api/commands` and need the right to edit.

## The screen

`apps/web/src/payees/`, shown by a new section `payees` after `categories` (`route.ts`, `settings/sections.ts`, `SettingsPage.tsx`).

- **Width.** This section uses the page's full width, not Settings' 880px, because its details dock beside the list as
  in Transactions. The strip of sections takes full width on every section, so it stays on one line at 1440px.
- **Tabs** All, Look-alikes and Hidden, each with its count. A tab with nothing in it stays, with a short empty text.
- **Table**: name, with its bank descriptions under it only when they say more than the name (compared without case);
  number of transactions; last used. By name, A to Z. Search covers names and descriptions. Filters: payee, a range of
  transactions, last used by date. Search, filters, row height, shortcuts and windowed rows are the register's own parts (`src/table/`).
- **Details**: the name is the field, saved on Enter or on leaving it, Escape puts it back. Then the bank descriptions and
  a link with the number of transactions, which opens Transactions, All, with the payee filter already set (passed in the app's state, not in the address). Merge and Hide (Show on a hidden one).
- **Merge**, from checked rows or from details, is one dialog: the chosen payees with their counts, the most used one picked as the
  name to keep, and a field that adds another payee. The button waits until there are two.
- **Renaming to a name that exists** asks "Merge into Green Grocer?". Cancel puts the old name back.
- **Look-alikes**: the question on its own line, with Merge and Keep separate, as in To review.
- Toasts: "Merged into Pine Market", "Renamed to Pine Market", "Hid 3 payees", "Kept separate". All with Undo.
- View-only people see the list and details without checkboxes, buttons or an editable name.
- Loading, error and "nothing matches" look as they do in Store orders.
- **Phone**: list rows of 64px, details and merging fill the screen with their actions at the bottom. No checkboxes there: merge from details.

## From a transaction

- The category picker ends with **Manage categories**, above its key hints. It opens Settings, Categories.
- Changing a payee, in the row and in details, opens the same kind of list: a field with the current name selected, the payees that
  match (up to 6, as in the add row), and **Manage payees** at the end, which opens Settings, Payees. Today it's a bare text field.
  Before anything is typed the list shows only the link.
- Move the suggestions of `PayeeBox` (`AddRow.tsx`) to a shared part used in all three places. The add row keeps its "last time" category
  and its "New payee" line. In a row and in details each suggestion is only the name, as on the board, with no "New payee" line.
  Enter saves what is typed unless a suggestion was arrowed to.
- Hidden payees aren't suggested. Typing one's exact name uses it, and the add row then doesn't call it new.
- **Where the links land.** On the row's current payee or category. The settings address takes an optional id: `/settings/payees/<id>` and `/settings/categories/<id>`
  (`route.ts`), so Back and reload work. Payees scrolls to the payee and opens its details, on the Hidden tab if it's hidden. Categories scrolls to the category, opens its
  parents and highlights it. A row with no category, a split row, a row with no payee, or an id that's gone opens the plain section.
- Neither link shows where the picker isn't editing a row (the bulk bar, the add row), nor in the split editor, where
  leaving would drop the unsaved split, nor to view-only people. A half-typed name is dropped.
- The Back button returns to the same list and place.

## Left out

- **The payee's usual category**, here or in its details. Categories are guessed from the payee's recent transactions where people
  already work, so there's nothing to set here.
- **Editing learned descriptions.** Renaming a transaction already corrects one.
- **Deleting a payee.** Hide covers it, and history keeps its name.
- **A sidebar place.** It's visited too rarely.

## Tests

1. Rename: approved and waiting rows show the new name; a later import with the same description, and one named from the bank's
   own payee, get the new name and create no payee; a rule follows; a shared description keeps meaning what it did; undo restores all of it.
2. Rename refusals: stale version, a taken name in other capitals (`payee_exists`), empty, "Starting Balance" either way. Capitals only works.
3. Hide: not one transaction changes; an import, a typed name and a merge into it each show it again; undo.
4. Look-alikes: the same pairs as comparing all with `compareNames`, a typo in the only word included; each kind of match, direction, a pair kept apart stays gone and undo brings it back, off in Settings, the 2,000-payee time.
5. Merging three through the batch is one undo.
6. The scorecard stays at zero errors at `--every 1/2/3/5`, and the import's speed doesn't change.
7. Export, backup and the debug bundle cover `hidden_at`.
8. Screen: rename, the name that exists, merge from checks and from details, hide, look-alikes, view only; both Manage links
   land on the right one; Enter on a typed payee in a row saves what was typed.
