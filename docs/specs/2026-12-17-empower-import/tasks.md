# Tasks: Import history from Empower

Spec: `spec.md` in this folder. Run `pnpm typecheck` and the targeted tests after each group; leave the full suite and
the scorecard to CI.

## Core: schema and types
- [x] Migration 19 in `packages/core/src/migrations.ts` exactly as in the spec (two `imported_records` columns, index, `import_category_settings`, `import_category_maps`).
- [x] `packages/fileimport/src/bundle.ts`: `RULES` for the two new columns and two new tables; add `category_key` to `SAFE_KEYS`.
- [x] `packages/core/src/types.ts`: `ImportTx.category?: { key; text }`; `setImportCategories` in `Command`; `category_guessed.how` gains `"imported"` with optional `importedFrom: { label; text }`.

## Core: categories from a source
- [x] New `packages/core/src/import-categories.ts`: `importedHint(db, txId)`, `importedCategory(db, key, text)` (mode `map`, map row with a category, `categoryVisible`), `setImportCategories(ledger, cmd)` (create or version-checked update, map upserts, bump settings version), `reguessImported(ledger, key)`, `listImportCategories(db)`.
- [x] `categorize.ts`: `imported` input and source, placed after history and before similar; `reguessWaiting` passes `importedHint` and treats `imported` like `similar` toward `model`.
- [x] `commands.ts`: dispatch `setImportCategories`; export what's needed from `packages/core/src/index.ts`.
- [x] `categories.ts`: add `import_category_maps.category_id` to `CATEGORY_REFS`; a delete without merge sets map rows to null and doesn't count them as usage.

## Core: importer
- [x] `insertRecord` writes `source_category` and `category_key` from `row.category`; `createTransaction` and `applyBankUpdate` pass the hint to `categorize`.
- [x] `refreshRecord`: when only the source category changed, update the record (`record.updated`) and re-guess the transaction under `reguessImported`'s rules; `reapplyRecords` writes the two columns too.
- [x] Restated-row post-pass in `runImport` per account (spec "Restated-row check"): suggestions only, never merged, works in dry runs.
- [x] `history.ts`: accept `imported` in `categoryLine` (with `importedFrom` from the record and its setting's label) and `rebuildInitial`; comment that settings and map events are hidden on purpose.
- [x] `ledger.ts`: `category_hint` on list rows with `category_source = 'imported'`; `listImportCategories()` on `Ledger`.

## File import
- [x] `csv.ts`: `CsvMapping.category?: number | null`; detection by header (`category`, `categories`, `transaction category`); explain line; `applyCsvMapping` and `csvRowToTx` set `category: { key: "csv:" + layout, text }` for non-empty cells.
- [x] `service.ts`: fill `category` from detection when a saved mapping has it `undefined`; `explainMapping` line; `KNOWN_EXPORTS` label; `Preview.categories` with prefill (same-label setting, exact name, case-insensitive name, else none) and the not-ready reason when undecided; `Choices.categories`; commit runs `setImportCategories` before importing and auto-adds name matches only for undecided source categories; the "no match yet" note; `updateProfile` reapply carries `category`.

## Server and web
- [x] `apps/server/src/app.ts`: `GET /api/import/categories` -> `ledger.listImportCategories()`.
- [x] `apps/web/src/api.ts`: types for `Preview.categories`, `Choices.categories`, `category_hint`, the list route, the command.
- [x] `apps/web/src/ImportCategories.tsx`: Map / Ignore switch and a table of source category, count, and a type-to-filter category picker (reuse `CategoryPicker`) with "No guess"; used by both places below.
- [x] `ImportDialog.tsx`: "Category" row in `ColumnEditor` (`ColumnSelect` with `allowNone="don't read categories"`, sets `null`); when `preview.categories.mode` is null, a section asking Map or Ignore with the prefilled table; send `categories` in preview and commit choices.
- [x] `App.tsx` Settings → Files from your bank: one card per setting, "Categories from <label>", mode and the mapping table; saves through `setImportCategories` with its version and shows how many rows were re-guessed. No Glen here (dense working view).
- [x] `Transactions.tsx`: `MARKS.imported` (`↧`) with the per-row tooltip from `category_hint`; `TransactionDetail.tsx`: the history line.

## Tests
- [x] `parse.test.ts`: category detection on the aggregator fixture; none without the header; Tags ignored.
- [x] `packages/core/test/restated.test.ts`: acceptance criterion 2 (a) to (f).
- [x] `packages/core/test/import-categories.test.ts`: acceptance criterion 3.
- [x] `service.test.ts`: acceptance criterion 4 (first preview asks, prefill by name, commit guesses unapproved, second import asks nothing and adds nothing, SimpleFIN overlap gets each row once).
- [x] `bundle.test.ts`: new columns and tables bundle; scrubbed `source_category` still joins records to maps.
- [x] `undo.test.ts` or the new test: undoing `setImportCategories` restores map and guesses.

## Docs
- [x] `docs/DESIGN.md`: data model rows for `import_category_settings` / `import_category_maps` and the two `imported_records` columns; "Import and matching" item 6: categories from a source are a per-source setting (map or ignore), only ever guesses, ranked after payee history and before the similar-rows guess; the restated-row check; missing rows stay. (CLAUDE.md mentions "Migrating from other apps" and "File import and the download robot" sections that DESIGN.md doesn't have; don't invent them here, just note it in the PR.)
- [x] `README.md` import section: Empower as one export for many banks, overlapping exports, changed rows suggested as duplicates, missing rows stay, Map or Ignore categories.
- [x] `CLAUDE.md` file import bullet: category column, `import_category_settings`/`maps`, `imported` guess order, restated-row check.
- [x] `BACKLOG.md`: rewrite the Empower item (no longer after YNAB; rows wait in To review because this is an ongoing feed, not a one-time migration; categories per the per-source setting; link this spec); check it off when merged.
- [x] `packages/fileimport/test/fixtures/README.md`: note the fixture is unconfirmed until the export's layout is known.

## Checks
- [x] `pnpm typecheck`; targeted `pnpm vitest run` in `packages/core` and `packages/fileimport`.
- [ ] Open the PR; read CI's `test` run (full suite and `pnpm eval` at `--every 1/2/3/5`, zero errors).
- [ ] Manual check (acceptance criterion 7) with `pnpm dev`.
