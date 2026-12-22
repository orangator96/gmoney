# Import history from Empower Personal Dashboard

Backlog item: "Import history from Empower Personal Dashboard", reshaped by the owner (Dec 2026). It no longer waits on
the YNAB import. Nothing in "Decided against" covers it: file export only, no unofficial API, no stored Empower
password (that would hit "Storing bank passwords" and "Pull data through a consumer finance app as a middleman").

**Export layout** (confirmed after the build): the export's columns are `Date,Account,Description,Category,Tags,Amount`
(no original description, no pending or status column), every text field quoted. A made-up sample is the fixture
`packages/fileimport/test/fixtures/empower-transactions.csv`; `aggregator-multi-account.csv` stays as the variant with an
original description. Exports can also hold an unescaped quote inside a description (mended by `mendOverflow`) and a
loan named after its model year (no longer read as card digits). Investment rows arrive with no share quantity.

## Goal

For banks that won't sync, the user exports one Empower transactions CSV every so often instead of one file per bank.
Overlapping exports re-import safely, rows land in the right accounts next to anything SimpleFIN or other files
already brought in, and a row Empower changed between exports becomes a duplicate suggestion, never a silent second
copy. A per-source setting decides what Empower's categories do: map them to gmoney categories (used only as guesses
waiting in To review, never approved) or ignore them. The same setting will serve the YNAB import and any later source.

## What already works (verified in code, kept as is)

- `csv.ts` splits one CSV into statements by its `Account` column; each statement goes to its own account with source
  `file:csv:<accountId>`, remembered per account in `import_profiles`.
- Description: `pickDescription` prefers `Original Description` (the bank's text) over Empower's cleaned `Description`.
- Rows without ids get `fingerprintFor` (account, day, amount, cleaned description, pending, occurrence). Re-importing
  an overlapping export finds each row by fingerprint (importer step B) and changes nothing; two real $5 coffees on one
  day get occurrences 1 and 2 and stay two; a third that appears in a later export is added once.
- Cross-source: an Empower row for an account SimpleFIN also feeds is auto-matched (same amount, close date, similar
  description) or becomes a `duplicate` match suggestion (importer step C, `cross-source`).

## Gap found: a row Empower changed between exports

`findCandidates` skips any transaction that already has a record from the same source unless it is pending. Empower
rows arrive as posted (no pending column), so when a later export changes an earlier row's amount, date or bank
description (a tip added, a pending charge posting with a new date), the changed row gets a new fingerprint, finds no
candidate, and is created as a second transaction **with no suggestion**. This spec fixes that with a restated-row
check (below).

A row that is simply **missing** from a later export stays in gmoney, unchanged and unflagged: file rows are never
marked gone (only pending rows from a source that reports a window are), and Empower may drop rows for its own
reasons. If a similar row appeared in its place, the restated-row check suggests merging them. Flagging rows missing
from a newer export is left for later (Out of scope).

## Affected files

Change:
- `packages/core/src/migrations.ts`: migration 19.
- `packages/core/src/types.ts`: `ImportTx.category`, `Command` (`setImportCategories`), `category_guessed.how` gains `"imported"` (+ `importedFrom`).
- `packages/core/src/importer.ts`: store the source category on records; pass the hint to `categorize`; restated-row check; refresh a record's source category.
- `packages/core/src/categorize.ts`: `"imported"` source; `reguessWaiting` passes each row's hint.
- `packages/core/src/categories.ts`: `CATEGORY_REFS` gains `import_category_maps.category_id`.
- `packages/core/src/commands.ts`: dispatch `setImportCategories`.
- `packages/core/src/history.ts`: `"imported"` in `categoryLine` and `rebuildInitial`.
- `packages/core/src/ledger.ts`: transaction list rows carry `category_hint` for imported guesses; `listImportCategories()` read.
- `packages/fileimport/src/csv.ts`: `CsvMapping.category`; detection; `ImportTx.category` in `applyCsvMapping` and `csvRowToTx`.
- `packages/fileimport/src/service.ts`: preview `categories` block, `Choices.categories`, commit order, saved mappings without `category`, reapply fills the source category, `KNOWN_EXPORTS` label.
- `packages/fileimport/src/bundle.ts`: `RULES` for the new columns and tables; `category_key` in `SAFE_KEYS`.
- `apps/server/src/app.ts`: `GET /api/import/categories`.
- `apps/web/src/api.ts`, `apps/web/src/ImportDialog.tsx` (column editor row, preview question), `apps/web/src/App.tsx` (Settings card), `apps/web/src/Transactions.tsx` (`MARKS.imported`), `apps/web/src/TransactionDetail.tsx` (history line).
- Docs: `docs/DESIGN.md`, `README.md`, `CLAUDE.md`, `BACKLOG.md`, `packages/fileimport/test/fixtures/README.md`.

Add:
- `packages/core/src/import-categories.ts`: lookup, command, re-guess.
- `apps/web/src/ImportCategories.tsx`: the mapping table (used by the Settings card and the import preview).
- `packages/core/test/import-categories.test.ts`, `packages/core/test/restated.test.ts`.

## Schema and API changes

**Migration 19** (one format for every edition; no backfill in SQL):

```sql
ALTER TABLE imported_records ADD COLUMN source_category TEXT;  -- the source's category text, as received; null when none
ALTER TABLE imported_records ADD COLUMN category_key TEXT;     -- which import_category_settings row reads it
CREATE INDEX idx_imported_records_category ON imported_records(category_key, source_category);
CREATE TABLE import_category_settings (
  key TEXT PRIMARY KEY,            -- 'csv:<layout fingerprint>'; later 'ynab'
  label TEXT NOT NULL,             -- display only ("Empower", or the file name stem)
  mode TEXT NOT NULL CHECK (mode IN ('map', 'ignore')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE import_category_maps (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL REFERENCES import_category_settings(key),
  source_category TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id),  -- null: the user said "no guess" for this one
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (key, source_category)
);
```

Two record columns, not one: a transaction's hint is found from its live records without parsing `raw` or knowing
the CSV layout. Both are written by the importer only (core-owned, like `fingerprint`); the user never edits
`imported_records`. Records imported before migration 19 have nulls; the existing "Re-read rows" on an import profile
(`updateProfile(..., reapply)`) fills them (see Edge cases). Debug bundle `RULES`:
`imported_records.source_category: "text"`, `imported_records.category_key: "keep"`;
`import_category_settings: { key: "keep", label: "text", mode: "keep", created_at: "stamp", updated_at: "stamp", version: "keep" }`;
`import_category_maps: { id: "keep", key: "keep", source_category: "text", category_id: "keep", created_at: "stamp", updated_at: "stamp", version: "keep" }`.
Add `category_key` to `SAFE_KEYS` (`mode` is already there; `source_category` and `label` stay scrubbed in event data).

**`ImportTx.category?: { key: string; text: string }`** (core `types.ts`). `insertRecord` writes both columns;
`refreshRecord` updates `source_category` when only it changed (event `record.updated`; no bank update) and then
re-guesses that transaction under the rules below.

**`CsvMapping.category?: number | null`**. `undefined` = an older saved mapping that never had it (filled from
detection at preview); `null` = the user turned it off; a number = the column. Detection (general rule, no bank
special case): a text column whose normalized header is `category`, `categories` or `transaction category`, not
already the description, date, amount or account column. `Tags` and anything else are ignored. `explainMapping` and
the detection `explain` add "Category: <header>". Empty cells give no `category`.

**Categorize** (`categorize.ts`): input gains `imported?: { key: string; text: string } | null`; `CategoryGuess.source`
gains `"imported"`. Order: rule, inflow, history, **imported**, similar. `imported` is returned when the setting for
`key` has `mode = 'map'`, a map row for exactly `text` has a `category_id`, and `categoryVisible` is true; confidence
`0.5`. The rule that transfer-like rows take a category only from a rule still applies. An `imported` guess never
replaces a `model` guess (same as `similar`).

**`importedHint(db, transactionId)`** (`import-categories.ts`): the `category_key` and `source_category` of the
transaction's newest live record that has them, else null. Used by `reguessWaiting`, `applyBankUpdate` (from the
incoming row first) and the re-guess below, so a rule or rename re-guess never swaps an imported guess for a weaker one.

**Command `setImportCategories`** (through `POST /api/commands`; core `import-categories.ts`):

```ts
{ type: "setImportCategories"; key: string; version?: number; label?: string; mode?: "map" | "ignore";
  map?: { sourceCategory: string; categoryId: string | null }[] }
```

- No settings row for `key`: `label` and `mode` are required; insert it (event `import_categories.created`). Otherwise
  `version` is required and checked (409 on stale); update label or mode (`import_categories.updated`).
- Each `map` item inserts or updates its row (event `import_category_map.set`). Rows are never deleted: a null
  `categoryId` is stored and means "no guess", so a later file's name matching never overrides that decision. Any
  map change also bumps the settings row's `updated_at` and `version`, so one version check covers the whole setting.
- Unknown `categoryId` -> `CommandError("Unknown category")`. Label trimmed, 1 to 60 characters.
- Then runs `reguessImported(ledger, key)` and returns `{ key, version, reguessed }`.
- Every write through `insertRow`/`updateRow`, so the command undoes as one action.

**`reguessImported(ledger, key)`**: rows with `approved = 0`, `deleted = 0`, not a starting balance, no splits, no
transfer peer, `category_source` null, `imported` or `similar`, and a live record with `category_key = key`. Each is
run through `categorize` with its hint; the result replaces the guess (an `imported` guess may fall back to `similar`
or to none when its mapping is removed or the mode becomes `ignore`). Event `transaction.reguessed`, like
`reguessWaiting`. Never touches approved rows or anything with `category_source` `user`, `system`, `rule`, `inflow`,
`history` or `model`. Never sets `approved`. (`similar` rows are included because `imported` now ranks above it.)

**Read: `GET /api/import/categories`** (session-protected like every `/api` route) ->
`{ key, label, mode, version, categories: { text, count, categoryId, decided }[] }[]`: one entry per settings row;
`categories` are the distinct `source_category` values of live records with that key, with counts, left-joined to the
map (`decided` = a map row exists, even with a null category), sorted by count.

**Preview and commit** (`service.ts`):
- `Preview.categories?: { key, label, mode: "map" | "ignore" | null, version: number | null, items: { text, count, categoryId, decided }[] }`
  when the mapping has a category column. `key = "csv:" + layout`. `mode: null` means not decided yet: the preview is
  not `ready`, with the reason "This file has its own categories. Use them as guesses, or ignore them?".
- Prefill for undecided items: the map of an existing setting with the same `label` (a new export layout from the
  same place), else a visible gmoney category with exactly that name, else one with that name ignoring case; two or
  more matches or none -> no guess.
- `Choices.categories?: { mode: "map" | "ignore"; label?: string; map?: { sourceCategory: string; categoryId: string | null }[] }`.
- Commit runs `setImportCategories` **before** the statements' `importBatch`, so new rows are guessed with it: creating
  the setting from the user's answer, or, when it already exists, adding map rows only for source categories that
  have no row yet and have a name match (never overriding a decision). Source categories left without a guess add a
  result note: "N Empower categories have no match yet. Set them in Settings → Files from your bank."
- `label`: `KNOWN_EXPORTS` in `service.ts` (display only, outside the parser): a header set equal to the fixture's
  -> "Empower". Otherwise the file name stem (same cleanup as `suggestName`), else "CSV file".

**Transactions list**: rows with `category_source = 'imported'` carry `category_hint: { label, text }` (one
correlated subquery on the newest live record and its setting). `MARKS.imported`: glyph `↧`, title
`From <label>: "<text>". Approve to keep it, or pick another category.` (via `SourceMark`'s `label` prop).

**History**: `categoryLine` accepts `imported` and adds `importedFrom: { label, text }` from the transaction's
record (no new event data keys); web line: `Category guessed: Groceries, from Empower's "Groceries"`.
`rebuildInitial` accepts `imported`. Events on the settings and map rows are not transaction history and stay hidden
on purpose (say so in a comment in `history.ts`).

## Restated-row check (`importer.ts`)

After an account's rows are imported in `runImport`, before `cleanupPending`:
- **Missing records**: records of this source and account with `external_id IS NULL`, `gone = 0`, dated within this
  batch's rows for the account (min to max), not in `ctx.seenRecords`, whose transaction exists, isn't deleted and
  wasn't created in this batch.
- **New rows**: transactions created in this batch for this account from rows with no `externalId` that have no open
  duplicate suggestion yet.
- For each new row, the best missing record's transaction within `MATCH.windowPending` days with the same sign: same
  amount scores base 1; a different amount counts only when the description similarity is 0.5 or more (base 0.75).
  Score with the existing formula; at `MATCH.suggestScore` or above, insert a `duplicate` match suggestion (new row
  -> old row) with reasons including "changed since an earlier file". Each missing record is used once. **Never
  auto-merged**, whatever the score.
- Runs in dry runs too, so the preview's `possibleDuplicates` counts it. Sources with ids (SimpleFIN) never qualify,
  so the scorecard is unaffected; it must still be zero at `--every 1/2/3/5`.

This is a post-pass, not a new candidate kind in `findCandidates`, because rows are processed oldest first: during
the pass a record later in the same file isn't "seen" yet and would be suggested wrongly.

## Edge cases

| Case | Handling |
|---|---|
| Same export imported twice, or overlapping exports | Fingerprint step B: unchanged, nothing created; counts show "already have". Test. |
| Two identical $5 coffees on one day | Occurrence numbers keep them two; a third in a later export is added once. Test. |
| Earlier row's amount or date changed in a newer export | New row plus a duplicate suggestion to the old one (restated-row check). Never merged automatically. Test. |
| Row missing from a newer export, nothing replaced it | Stays as it was, no flag. Documented in README. Test asserts it is untouched. |
| Older export imported after a newer one | Its rows still match their old records by fingerprint (records are never marked gone), so nothing is added; a restated row in it is suggested, not added silently. |
| Account also synced through SimpleFIN | Existing cross-source auto-match or suggestion. Test with the Empower fixture. |
| Mapped category for a row already created by SimpleFIN (record attached by match) | The record stores the source category; the transaction is re-guessed only under `reguessImported`'s rules (unapproved, guess-only). |
| Empower recategorizes a row between exports | `refreshRecord` updates `source_category`; the transaction is re-guessed under the same rules. |
| User picked a category, or approved the row | Never changed by a mapping change, a new export or a mode switch. Test. |
| Mode `ignore` | Source category still stored on records; `categorize` never uses it; switching to ignore drops existing `imported` guesses to what the other guessers say. |
| Mapped category later hidden | `categoryVisible` fails: no imported guess (falls through to similar). |
| Mapped category deleted | `CATEGORY_REFS` moves map rows on a merge; a delete without merge sets them to null (no guess) and doesn't count them as "in use". |
| Inflows to checking (paychecks) | Inflow rule (Ready to Assign) comes first, as today. |
| Transfer-like rows ("Credit Card Payments") | No category unless a rule, as today; transfer pairing unchanged. |
| A saved Empower mapping from before this change | `category` is `undefined`: preview fills it from detection, then asks map or ignore once. |
| Records imported before migration 19 | No hint until the user re-reads rows from the profile (reapply now carries `category`; `reapplyRecords` writes the two columns through `updateRow`, event `record.updated`). Unapproved rows then get re-guessed. |
| Empower changes its export columns | New layout -> new key; the question is asked again, prefilled from the old setting with the same label. |
| Two tabs edit the mapping at once | Settings row version check: 409 on stale. |
| Any other bank's CSV with a Category column | Same question and setting, keyed by its own layout. No Empower special case in the parser. |

## Acceptance criteria

1. `parse.test.ts`: the aggregator fixture detects `category` = the `Category` column; `Tags` is not used; a CSV with
   no category header has `category` undefined; `applyCsvMapping` puts `{ key, text }` on each row with a category.
2. `restated.test.ts`: (a) importing the same id-less rows twice creates nothing the second time; (b) two identical
   $5 rows stay two, a third later is added once; (c) a row whose amount changed (12.00 -> 14.40, same description)
   gives one new row and one open `duplicate` suggestion to the old row, and nothing is merged; (d) same for a date
   moved 2 days; (e) a row missing from the second file is untouched and not flagged; (f) a new unrelated row in the
   same date range as an unseen record gets no suggestion (processing order case).
3. `import-categories.test.ts`: order rule > inflow > history > imported > similar; mode `ignore` never guesses;
   `setImportCategories` version conflict throws `ConflictError`; changing a map re-guesses only unapproved
   guess-only rows of that key and never sets `approved`; undoing the command restores the old map and guesses;
   `reguessWaiting` keeps an imported guess instead of replacing it with `similar`; deleting a mapped category with
   a merge moves the map row.
4. `service.test.ts`: first Empower-fixture preview has `categories.mode === null`, `ready === false`, items prefilled
   by name ("Groceries" -> an existing "Groceries" category); commit with `map` gives those rows `category_source
   'imported'`, `approved 0`; a second commit of the same file asks nothing and creates nothing; an Empower file for
   an account already fed by `simplefin:test` gets each row once (auto-match or suggestion).
5. `bundle.test.ts` passes with the new columns and tables (every column has a rule) and the scrubbed
   `source_category` in records and maps still joins.
6. `pnpm typecheck`, `pnpm test` green; `pnpm eval` zero errors at `--every 1/2/3/5` (CI).
7. Manual: import the fixture in the app, see the question in the preview, map, see `↧` marks with the tooltip in
   To review, the history line in the details panel, change a mapping in Settings → Files from your bank and see
   unapproved rows change; Undo reverses it.

## Out of scope

- Holdings import (its own backlog item), the YNAB import (it will reuse `import_category_settings` with key `ynab`),
  any login to Empower or its unofficial API.
- Arriving approved: this is an ongoing feed, not a one-time migration, so every row waits in To review.
- Flagging rows missing from a newer export; marking file records gone.
- Using Empower's cleaned "Description" as a payee hint; Tags.
- Learning payee rules or aliases from Empower's categories or names.
- A mockup board for the Settings card (small addition to an existing section; add one if the owner asks).
