# Transaction detail

Mockup: `docs/mockups/TransactionDetail.dc.html`. BACKLOG item: "Transaction detail: the user's version next to what
the bank sent, where it came from, and its history".

## Goal

Selecting a transaction opens a details panel. It shows the user's version (payee, category, memo, status), editable
in place. Next to it is exactly what each source downloaded (never changed by gmoney), including every field the bank
sent. Below that is a plain-language history built only from the event log. This is also the first place to edit a
memo, so the owner can try memos before a memo column is considered.

## Decisions

- **Opening.** A click on a row only moves the cursor, as today, so working in the table never pops anything open
  (Dec 2026). The panel opens with **D** ("details"), which is unused today (pressing D again closes it), or
  with a small details button (an "i" in a circle, `aria-label="Details"`) at the end of the cursor row and of a
  hovered row; the button is in the DOM on every row for keyboard and screen readers, shown faintly until hover or cursor. **Escape** closes the panel first,
  and the next Escape clears the selection as it does today. The close button also closes it. While the panel is
  open, J/K and the arrow keys move the cursor as usual and the panel follows the cursor row. A, C, S, X and Enter
  keep acting on the cursor row. The panel is an `<aside aria-label="Transaction details">`, not `role="dialog"`, so
  the global key handler doesn't ignore it (today it skips anything inside a dialog).
- **Layout.** At 1280px wide and up, the panel is a 480px column to the right of the table and the table narrows.
  Between 640 and 1279px it overlays the table from the right, 480px wide, with no scrim, so the list stays usable.
  Under 640px it covers the full width, and its header gets a back arrow in place of the ×. There is no separate
  page or route. Glen does not appear on this screen (it's a dense working view).
- **One endpoint.** `GET /api/transactions/:id/detail` returns the transaction, every imported record linked to it
  (all sources that matched it) and its history. The existing `GET /api/transactions/:id` is unchanged.
- **History is only what was recorded.** Core turns events into typed entries, and the web turns those into sentences.
  Event types not in the mapping below are left out. When an event lacks a detail (older events, see below), the
  line leaves that detail out rather than guess it.
- **Recording a bit more, from now on (no migration).** Today's `transaction.imported` event doesn't say how the payee
  was named or which rule fired. Neither does `transaction.reguessed` or the re-derive inside
  `transaction.bank_updated`. Imports also don't record the uploaded file's name. New events add these to their JSON
  `data`, as described under "Event data additions". Older events show the line without those details.
- **Editing in place** reuses the existing commands with the row's `version`: `setPayee`, `categorize` (through the
  existing category picker) and `setMemo`. A 409 does what the table already does: a toast, then a reload, and the
  panel refetches. Edits in the panel never approve a row. The status line has an "Approve" button for that.
- **Actions.** "Use the bank's description as payee" sends `setPayee` with the transaction's current
  `bank_description` exactly as it is (trimmed). It is hidden when there's no description or the payee already
  equals it. "Split" opens the existing inline `SplitEditor` under the row in the table (the same as S); it's hidden
  when S isn't allowed.
- **Transfers.** A linked transfer's Category line reads "Transfer · <other account>" and is read-only, matching how
  the table treats it (`categorize` refuses linked transfers).
- **Rows not downloaded:**
  - **Manual rows** (`manual = 1`, no records): instead of "As downloaded", a short note says "Added by you. Nothing
    was downloaded for this one." If an import later matched a manual row, its records show as usual.
  - **Starting balances** (`is_starting_balance = 1`): instead of "As downloaded", a note says "gmoney added this so
    your balance matched the bank's when the account was first imported." Payee and category are read-only, the memo
    is editable, and there are no actions. History shows the starting balance and each adjustment.

## Affected files

Change:
- `packages/core/src/categorize.ts`: `CategoryGuess` gains `ruleId: string | null` (the rule that matched, whether it
  set the payee, the category or both).
- `packages/core/src/importer.ts`: extra event data (below). `runImport` passes `ImportOptions.label` into the
  `batch.started` data.
- `packages/core/src/types.ts`: `ImportOptions.label?: string`; the `TransactionDetail`, `DetailRecord` and
  `HistoryEntry` types.
- `packages/core/src/commands.ts`: `setMemo` normalizes (see edge cases). `transaction.split` events gain
  `extra: { parts: n }`.
- `packages/core/src/ledger.ts`: `transactionDetail(id)`.
- `packages/core/src/index.ts`: exports.
- `packages/fileimport/src/service.ts`: `commit` passes `label: s.fileName` to `importBatch`.
- `packages/fileimport/src/bundle.ts`: add `payee_by` to `SAFE_KEYS`. No new columns, so `RULES` doesn't change.
  `file_name` and `description` inside event data are scrubbed as text by default; `rule_id` and `payee_id` match
  `ID_KEY`.
- `apps/server/src/app.ts`: the new route.
- `apps/web/src/api.ts`: `TransactionDetail`, `DetailRecord` and `HistoryEntry` types, and `api.transactionDetail(id)`.
- `apps/web/src/Transactions.tsx`: the panel's open state, row click, D and Escape, rendering the panel, exporting
  `CategoryPicker` (or the piece of `CategoryCell` the panel needs).
- `apps/web/src/styles.css`: panel layout and breakpoints in the brand colors.

Add:
- `packages/core/src/history.ts`: `buildHistory(ledger, txId): HistoryEntry[]` and `sourceLabel(ledger, source)`.
- `packages/core/test/detail.test.ts`
- `apps/web/src/TransactionDetail.tsx`
- Server tests in `apps/server/test/transactions.test.ts`.

## Schema and API changes

**No migration.** Event data additions (JSON inside `events.data`, only on events written from now on):

| Event | Added keys |
|---|---|
| `transaction.imported` | `description`, `pending`, `payee_id`, `payee_by` (`"rule"` \| `"alias"` \| `"name"`), `category_id`, `category_source`, `category_confidence`, `rule_id` |
| `transaction.reguessed`, `transaction.bank_updated` (when it re-derives payee or category) | `payee_by`, `rule_id` |
| `transaction.split` | `parts` |
| `batch.started` | `file_name` (file imports only) |

`payee_by` is `alias` when a learned rename named the payee, `rule` when a rule's payee did, and `name` otherwise.

**Route.** `GET /api/transactions/:id/detail` returns 200 with `TransactionDetail`, or 404 `{ error: "not found" }`:

```ts
interface TransactionDetail {
  transaction: TransactionView;            // as GET /transactions/:id
  mergedInto: string | null;               // set when this row was merged away (deleted)
  records: DetailRecord[];                 // imported_records WHERE transaction_id = id, by first_seen_at
  history: HistoryEntry[];                 // oldest first, by seq
}
interface DetailRecord {
  id: string; source: string; sourceLabel: string;   // "SimpleFIN · Summit Visa", "QFX file summit-dec.qfx", "CSV file"
  externalId: string | null; date: string; amount: number; description: string | null; pending: boolean; gone: boolean;
  matchKind: string | null; matchScore: number | null;
  importedAt: string;                      // first_seen_at
  lastSeenAt: string;
  raw: unknown | null;                     // JSON.parse(raw), shown as is
}
type HistoryEntry = { seq: number; at: string; by: "you" | "gmoney" } & (
  | { kind: "downloaded"; sourceLabel: string; pending?: boolean; description?: string; amount?: number }
  | { kind: "added_by_you" }
  | { kind: "starting_balance"; amount: number }
  | { kind: "starting_balance_adjusted"; delta: number; date: string }
  | { kind: "payee_named"; payee: string; how?: "rule" | "alias" | "name"; rulePattern?: string }
  | { kind: "category_guessed"; category: string; how: "rule" | "history"; rulePattern?: string }
  | { kind: "posted"; description?: string }  // pending -> posted
  | { kind: "bank_changed"; changes: { field: "date" | "amount" | "description" | "pending"; before: unknown; after: unknown }[] }
  | { kind: "bank_conflict"; changes: { field: string; after: unknown }[] }
  | { kind: "conflict_resolved"; tookBank: boolean }
  | { kind: "matched"; sourceLabel: string; how: "fingerprint" | "auto" }
  | { kind: "merged"; sourceLabel: string; how: "accepted" | "pending-replaced" }
  | { kind: "record_gone"; sourceLabel: string }
  | { kind: "pending_disappeared" }
  | { kind: "removed" } | { kind: "restored" }
  | { kind: "payee_set"; payee: string }
  | { kind: "categorized"; category: string | null }
  | { kind: "split"; parts?: number }
  | { kind: "memo_set"; memo: string | null }
  | { kind: "approved" }
  | { kind: "transfer_linked"; otherAccount: string | null }
  | { kind: "transfer_unlinked" }
  | { kind: "reconciled" }
  | { kind: "split_off" }                    // transaction.unmatched: this row was split off another
  | { kind: "import_undone" }                // batch.undone for a batch whose events appear above
);
```

**Which events are read.** Events whose `entity_id` is the transaction or one of its current records (using the
`idx_events_entity` index). After those, the `batch.undone` events of every batch they belong to are added.
`by` is "you" when `actor = 'user'` and "gmoney" otherwise.

**Mapping** (in `history.ts`; anything not listed is skipped: `transfer.suggested`, `transfer.awaiting`,
`transfer.state_reset`, `suggestion.*`, `record.refingerprinted`, `split.*`, plain `record.updated`):

| Event | Entry |
|---|---|
| `transaction.imported` | `downloaded` (the source comes from the event's batch), then `payee_named` and `category_guessed` when an initial payee or category exists |
| `transaction.added` | `added_by_you` |
| `transaction.starting_balance` / `_adjusted` | `starting_balance` / `starting_balance_adjusted` |
| `transaction.bank_updated` | `posted` when `pending` went 1→0, otherwise `bank_changed` (bank fields only); then `payee_named` and `category_guessed` if the patch re-derived them |
| `transaction.reguessed` | `payee_named` and/or `category_guessed` |
| `transaction.bank_conflict` / `conflict_resolved` | `bank_conflict` / `conflict_resolved` |
| `record.created` with `matchKind` other than `new` | `matched` |
| `record.relinked` that moved a record here (match_kind `accepted` or `pending-replaced`) | `merged` |
| `record.gone` | `record_gone` |
| `transaction.flagged` / `removed` / `restored` | `pending_disappeared` / `removed` / `restored` |
| `transaction.payee_set` / `categorized` / `split` / `memo_set` / `approved` / `reconciled` / `unmatched` | `payee_set` / `categorized` / `split` / `memo_set` / `approved` / `reconciled` / `split_off` |
| `transaction.transfer_set` / `transfer.unlinked` | `transfer_linked` / `transfer_unlinked` |
| `batch.undone` | `import_undone` |

In one batch, a `merged` entry with `pending-replaced` followed by a `posted` entry shows as just the `posted` entry.

**Initial values for older `transaction.imported` events** (no `description` in the data): rebuild them from the
current row by undoing the `undo.before` of that transaction's later `updateRow` events, newest first. That is
recorded data, not a guess. If any batch that touched the row has since been undone (`undoBatch` writes raw UPDATEs
without per-row events), skip the rebuild: the entry is a bare `downloaded` with only `sourceLabel`, and no
`payee_named` or `category_guessed` follows.

**Source labels.** For `simplefin:<id>`, the label is `"SimpleFIN · " + source_accounts.external_name`, falling back
to `data_sources.name`. For `file:<fmt>:<acct>`, it is `"<FMT> file"`, plus the batch's `file_name` when recorded.
Anything else shows the source string. The detail never reads `data_sources.credentials`.

**Web.** In `TransactionDetail.tsx`:
- Header: date · account, payee, amount (red outflow, green inflow, as in the mockup).
- "Yours": Payee (click to edit, Enter saves, Escape cancels), Category (the existing picker; Enter picks without
  approving here), Memo ("Add a memo" placeholder; a textarea that saves on blur or Enter, with Shift+Enter for a new
  line and Escape to cancel), Status ("Approved", or "To review" with an Approve button; plus "Pending" and
  "Reconciled" when true).
- "As downloaded · Never changed by gmoney": one block per record. The first block is the record of the source that
  created the row; failing that, the oldest. It shows the description in monospace, then Amount, Posted (or
  "Pending"), From and "Gone" when the bank stopped sending it. The other records are listed as "Also in
  <sourceLabel>, imported <date>". "Show everything the bank sent" expands every record: all its fields plus `raw`
  as an indented key/value list, never edited.
- "History": a short date (from the event `ts`) and the sentence.
- Actions at the bottom.

The panel fetches on open and whenever the cursor row's `id` or `version` changes. A newer response replaces an older
one, and a late reply for a row no longer under the cursor is dropped.

## Edge cases

- **Stale version.** The panel sends the `version` from its latest fetch. On 409 the shared `run` shows its toast and
  reloads; the panel refetches when the row's version changes. Unsaved memo text is put back in the field so it isn't
  lost.
- **Memo input.** `setMemo` trims; an empty memo becomes `null`. Over 500 characters is refused with a
  `CommandError` ("Keep memos to 500 characters"). Setting the same value again is a no-op that returns the row
  without writing an event or bumping the version.
- **The row disappears while open** (merged, removed by a sync, undone, or no longer in the filtered list). If the
  cursor moves to another row, the panel follows it. If the list is empty, the panel closes. A 404 or a deleted row
  shows "This transaction is no longer here", plus a "Show the one it was merged into" link when `mergedInto` is set
  and that row is loaded.
- **Many records** (pending, posted and a file): all are listed; "Also in" lines wrap. `raw` is shown as received,
  with nested objects indented and long values wrapping.
- **Secrets.** SimpleFIN `raw` is the transaction object only. The access URL lives in `data_sources.credentials`,
  which the detail query never selects. A test checks that the response body doesn't contain the stored access URL.
- **Records missing for an imported row** (an old undo deleted them): "As downloaded" says "The downloaded record
  for this row is no longer stored", and history still shows what events recorded.
- **Big histories.** Events are read per entity through the index. History is capped at 500 entries, oldest first,
  with "Older entries not shown" at the top when cut.
- **Rule since changed or gone.** `rulePattern` is read from today's `rules` row. When the row is missing, the line
  says "by a rule" without the pattern.
- **Payee or category names** in history are today's names for the recorded ids (`payees` and `categories`). A
  missing id leaves that entry out.
- **Starting balance and manual rows**: see Decisions. Payee editing on a starting balance is refused in the UI as in
  the table.
- **Keyboard inside the panel.** Typing in its fields doesn't trigger shortcuts (existing input check). Escape inside
  a field cancels that field only.
- **Matching and sync** behavior is unchanged: only event data is added. `pnpm eval` must stay at zero errors at
  `--every 1/2/3/5`.

## Acceptance criteria

Core (`packages/core/test/detail.test.ts`):
1. A pending row from a SimpleFIN-style source, later posted with a fuller description, then renamed by the user,
   categorized and approved, gives this history in order: `downloaded{pending:true, description}`, `payee_named`,
   `posted{description}`, `payee_set`, `categorized`, `approved`. The `by` values are right.
2. A row created when a rule hit has `payee_named{how:"rule", rulePattern}` and
   `category_guessed{how:"rule", rulePattern}`. A row guessed from history has `category_guessed{how:"history"}`.
3. The same row matched later by a file import (fingerprint or auto) gains a `matched` entry. `records` has two
   entries, and the file's `sourceLabel` includes the file name passed as `label`.
4. A pending row replaced by its posted row (`pending-replaced`) shows one `posted` entry, not a `merged` entry as
   well.
5. An older event without the new keys (written by hand in the test) still gives `downloaded` with the description
   rebuilt from undo data. With the batch undone, it gives a bare `downloaded` plus `import_undone`.
6. A manual row gives `[added_by_you]` and `records: []`. A starting balance gives `starting_balance` and then
   `starting_balance_adjusted` after an older posted row arrives.
7. `setMemo` trims, stores `null` for empty, refuses over 500 characters, and doesn't bump the version on an
   unchanged value. A stale version throws `ConflictError`.
8. Unknown or skipped event types produce no entries.

Server (`apps/server/test/transactions.test.ts`):
9. `GET /api/transactions/:id/detail` returns 200 with `transaction`, `records` and `history`, and 404 for an unknown
   id.
10. After connecting a SimpleFIN source through the mock (`opts.fetch`) and syncing, the detail body contains
    neither the access URL nor its encrypted form.
11. A `setMemo` with a stale version through `POST /api/commands` returns 409 with `current`.

Checks:
12. `pnpm typecheck` passes. `pnpm eval` stays at zero errors at `--every 1/2/3/5` (CI).
13. A debug bundle builds on a database with the new event data, and `payee_by` survives scrubbing (existing bundle
    test extended).

Manual (web, `pnpm dev` + `pnpm mock`):
14. Clicking a row moves the cursor and never opens the panel; the row's details button opens it. D toggles it, Escape closes it, J/K move and the panel follows,
    A approves the cursor row while the panel is open, and a click on the payee still renames inline without opening
    the panel.
15. Editing payee, category and memo in the panel updates the table row. A memo survives a reload. Editing in a
    second tab and then saving in the first shows the conflict toast and the latest values.
16. "Show everything the bank sent" lists the raw fields for a SimpleFIN row and for a QFX row. "Use the bank's
    description as payee" renames, and "Split" opens the split editor under the row.
17. Layout at 1440, 1024 and 390px wide matches the Decisions. Brand colors only, no Glen.
18. A starting balance and a manual row show their notes instead of "As downloaded".

## Out of scope

- A memo column in the table, and memo search (after the owner has tried memos here).
- A rules screen and links from history to a rule.
- Editing or undoing single history entries, and a per-field "use the bank's version" for date or amount (the bank
  owns those).
- A detail page or URL per transaction, and deep links.
- Split editing inside the panel (it reuses the inline editor).
- Rebuilding history for events lost to past raw-SQL undos.
- Unmatching a record from the panel (the `unmatch` command exists, but there's no UI for it yet).
