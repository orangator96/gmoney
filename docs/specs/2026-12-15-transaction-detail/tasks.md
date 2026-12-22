# Tasks: transaction detail

Spec: `spec.md` in this folder. No migration. Keep `pnpm eval` at zero errors: this adds event data and doesn't change
matching.

## Core

- [x] `categorize.ts`: add `ruleId` to `CategoryGuess` (set when a rule matches, `null` otherwise).
- [x] `types.ts`: `ImportOptions.label?: string`; the `TransactionDetail`, `DetailRecord` and `HistoryEntry` types from
      the spec.
- [x] `importer.ts`: `batch.started` data gains `file_name` when `label` is given. `transaction.imported` data gains
      `description`, `pending`, `payee_id`, `payee_by`, `category_id`, `category_source`, `category_confidence` and
      `rule_id`. Re-derives in `applyBankUpdate` add `payee_by` and `rule_id` through `updateRow`'s `extra`. Matching
      decisions stay as they are.
- [x] `categorize.ts` `reguessWaiting`: pass `payee_by` and `rule_id` as `extra` on `transaction.reguessed`.
- [x] `commands.ts` `setMemo`: check the version first (a stale one throws `ConflictError`), then trim; empty becomes
      `null`; over 500 characters throws `CommandError("Keep memos to 500 characters")`; an unchanged value returns
      the row without an event. `split`: pass `extra: { parts }` on `transaction.split`.
- [x] `history.ts`: `sourceLabel(ledger, source, batchId?)`, which never touches `credentials`. `buildHistory(ledger,
      txId)`, which reads events for the row and its current records through `idx_events_entity`, adds `batch.undone`
      for the batches they belong to, maps them by the spec's table, folds `pending-replaced` + `posted`, rebuilds
      initial values for older `transaction.imported` (skipped when a batch that touched the row was undone), and caps
      the result at 500 entries.
- [x] `ledger.ts`: `transactionDetail(id)` returns `{ transaction, mergedInto, records, history }`, or `undefined`.
      `mergedInto` comes from the row's `transaction.merged` event. Export it from `index.ts`.
- [x] `fileimport/src/service.ts`: pass `label: s.fileName` on commit (not on the dry runs).
- [x] `fileimport/src/bundle.ts`: add `payee_by` to `SAFE_KEYS`.

## Server

- [x] `app.ts`: `GET /transactions/:id/detail`, registered next to `/transactions/:id`. Returns 404
      `{ error: "not found" }` when there's no row.

## Web

- [x] `api.ts`: types and `api.transactionDetail(id)`.
- [x] `Transactions.tsx`: `detailOpen` state. A row click only sets the cursor (never opens the panel); a details button
      at the end of each row (faint until hover or cursor) opens it. D toggles it, and Escape closes the panel before clearing the selection.
      Export the category picker for reuse.
- [x] `TransactionDetail.tsx`: header, "Yours" (payee, category and memo edit in place through `run` with `version`;
      status with Approve), "As downloaded" (primary record, "Also in" lines, "Show everything the bank sent"), the
      manual and starting-balance notes, History sentences for every `HistoryEntry` kind, the two actions, and the
      "no longer here" state. Refetch on cursor `id` or `version` change, and drop late replies.
- [x] `styles.css`: a 480px column at 1280px and up, an overlay between 640 and 1279px, full width under 640px. Brand
      colors and the mockup's cream "As downloaded" box.

## Tests

- [x] `packages/core/test/detail.test.ts`: acceptance criteria 1–8.
- [x] `apps/server/test/transactions.test.ts`: criteria 9–11 (the SimpleFIN mock through `opts.fetch`; assert neither
      the access URL nor the stored credentials string appears in the body).
- [x] `packages/fileimport/test/bundle.test.ts`: a bundle of a database with the new event keys builds, and
      `payee_by` is kept (criterion 13).

## Docs

- [x] `README.md`: one line on the details panel and the D key in the Transactions shortcuts.
- [x] `CLAUDE.md`: mention the details panel (the D key or the row's details button, `GET /api/transactions/:id/detail`, history derived from
      events in `packages/core/src/history.ts`, so new event types should get a mapping or stay hidden on purpose).
- [x] `docs/DESIGN.md`: under field ownership and the event log, a short note that history in the UI comes only from
      recorded events, and the new event data keys (`payee_by`, `rule_id`, `file_name`, initial values on
      `transaction.imported`).
- [ ] `BACKLOG.md`: tick the item.

## Checks

- [x] `pnpm typecheck`
- [x] Targeted tests: `pnpm vitest run packages/core/test/detail.test.ts apps/server/test/transactions.test.ts
      packages/fileimport/test/bundle.test.ts`
- [ ] Manual web checks 14–18 with `pnpm mock` and `pnpm dev`.
- [ ] CI: full `pnpm test`, and `pnpm eval` at `--every 1/2/3/5` with zero errors (read through the check runs).
