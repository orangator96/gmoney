# Tasks: suggest merging look-alike payees

Spec: `spec.md` in this folder. Branch `feature/payee-merge`.

- [x] Mockup: add a look-alike row ("Same as …?" with Merge and Keep separate in the payee cell, made-up merchant) to
      `docs/mockups/Transactions.dc.html` and `TransactionsRail.dc.html`; follow `docs/mockups/README.md` before publishing
- [x] Migration 18 in `packages/core/src/migrations.ts`: `payees.version`, `payees.updated_at`; add `payees` to the
      versioned tables in `ledger.updateRow`
- [x] `packages/fileimport/src/bundle.ts`: `RULES.payees.version` `keep`, `updated_at` `stamp`
- [x] `packages/core/src/payee.ts`: export `US_STATES` and `CITY_STARTS` (no behaviour change)
- [x] `packages/core/src/lookalike.ts`: `PAYEE_LOOKALIKE`, `lookalikeKey`, `jaroWinkler`, `compareNames`
- [x] `lookalike.ts`: `findLookalike(db, payeeId)` (candidates, dedupe block, tie order) and
      `proposeLookalike(ledger, payeeId, txId)`; export from `packages/core/src/index.ts`
- [x] `importer.ts`: `resolvePayee` returns `{ id, created }`; `ctx.newPayees` filled in `createTransaction` and the
      bank-update path; after `pairTransfers`, run `proposeLookalike` for up to `maxPerBatch` eligible new payees
- [x] `commands.ts` `undoBatch`: delete a `proposals` row only while `open`
- [x] `types.ts`: `mergePayees` command; `HistoryEntry` `payee_merged` and `otherPayee` on `proposed`
- [x] `packages/core/src/payee-merge.ts`: `mergePayees` (steps 1–7 of the spec); `case "mergePayees"` in `commands.ts`
- [x] `proposals.ts`: `acceptProposal` and `staleReason` for `payee_merge`; `settleProposals` leaves it on categorize and
      split, supersedes on `{ how: "payee" }`; `setPayee` calls it; `ProposalView`/`listProposals` gain the payee fields
- [x] `ledger.ts` `reviewQueue` / `apps/server/src/app.ts`: `reviewCounts.proposals` counts only category and split
- [x] `packages/mcp/src/project.ts`: `projectProposal` adds `payee`, `otherPayee` (masked), `matchType`
- [x] `history.ts`: `proposed` with `otherPayee` for `payee_merge`, `proposal_dismissed`, `transaction.payee_merged` →
      `payee_merged`, `proposal.accepted` for `payee_merge` hidden, `names.payee` fallback to `payee.merged`
- [x] `apps/cli/src/index.ts`: `gmoney payees lookalike <name>` (read-only)
- [x] `apps/web/src/api.ts`: proposal payee fields, `payee_merged` history entry
- [x] `apps/web/src/Transactions.tsx`: map open `payee_merge` proposals by transaction; inline question in the payee
      cell with Merge (`acceptProposal`) and Keep separate (`dismissProposals`), tooltips and toasts per the spec
- [x] `apps/web/src/TransactionDetail.tsx`: "Glen asked: same as …?", "You merged … into …", "You kept them separate"
- [x] Tests: `packages/core/test/lookalike.test.ts` (criteria 1, 2, 5), `packages/core/test/payee-merge.test.ts`
      (3, 4), `history.test.ts` (6), bundle test (7), server test for `/api/commands` (8), a test that an import's
      transactions are identical with and without detection
- [x] `packages/mcp/test/readonly.test.ts` still passes with a `payee_merge` proposal in the data
- [x] Docs: `docs/DESIGN.md` (`proposals` row now lists `payee_merge` and origin `gmoney`; `payees` gains `version`;
      a short "Look-alike payees" note under Import and matching), `CLAUDE.md` (one line: look-alike payees in
      `packages/core/src/lookalike.ts`, `mergePayees` in `payee-merge.ts`, reused by the payees page), `README.md` if it
      lists review features, check off item 13 in `BACKLOG.md`
- [ ] Checks: `pnpm typecheck` and the targeted tests locally; full `pnpm test` and `pnpm eval` at `--every 1/2/3/5`
      in CI (zero errors); manual check of To review against the board
