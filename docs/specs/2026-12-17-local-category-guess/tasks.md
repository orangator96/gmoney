# Tasks: local category guess

- [x] `categorize.ts`: pull the training-row filter out of `countedHistory` so the payee default and the new guesser
      share one SQL filter (no behaviour change; `payee-default.test.ts` stays green).
- [x] `similar.ts`: `featuresOf` (tokenizer, stoplist, payee, account, sign, amount bucket) with unit tests.
- [x] `similar.ts`: `SimilarModel` (`add`, `guess` with smoothing, visible-only winner, tie on lower id, `SIMILAR`
      thresholds, similar-row count) with unit tests on hand-built rows.
- [x] `similar.ts`: `similarModel(ledger)` (training read capped at 50,000, `WeakMap` cache on the cache-key query) and
      `guessSimilar(ledger, input)`; export from `packages/core/src/index.ts`.
- [x] `categorize.ts`: `"similar"` source and `similarCount` on `CategoryGuess`; try the model after history; optional
      `similar` argument.
- [x] `reguessWaiting`: build the model once per call; a `similar` guess never replaces a `model` guess.
- [x] `importer.ts`: lazy per-batch model on `Ctx`; pass it in both `categorize` calls; add `similar_count` to the
      `transaction.imported` data and the `transaction.bank_updated` extra; `transaction.reguessed` extra too.
- [x] `history.ts` and `types.ts`: accept `similar` in `categoryLine` and `rebuildInitial`; carry `similarCount`.
- [x] `bundle.ts`: add `similar_count` to `SAFE_KEYS`.
- [x] Web: `api.ts` type, `MARKS.similar` in `Transactions.tsx`, `.source-mark.similar` in `styles.css`, the history
      sentence in `TransactionDetail.tsx`.
- [x] Eval: `packages/eval/src/ai/categorize.ts` (`categorizeRows`, `replayCategorize`, history-source reader), export
      from `index.ts`.
- [x] CLI: `gmoney ai eval --feature categorize [--source builtin|history]` without a provider; prints both guessers;
      help text.
- [x] Tests: `packages/core/test/similar.test.ts` (acceptance 1–5, plus the scorecard-style case: no approved rows, no
      guess), `detail.test.ts` (acceptance 6), `packages/eval/test/ai.test.ts` (acceptance 8), the bundle test with a
      `similar` guess present (acceptance 9).
- [x] Docs: `docs/DESIGN.md` "The bar to meet" (the fourth step, its features and thresholds, no migration, LLM only
      after); `CLAUDE.md` (the guess order line and the marks in To review); `README.md` (the eval command); the
      Transactions board's marks legend in `docs/mockups/` if it lists them (check `docs/mockups/README.md` before
      publishing).
- [x] Checks: `pnpm typecheck`; targeted `pnpm vitest run packages/core/test/similar.test.ts packages/core/test/detail.test.ts packages/core/test/payee-default.test.ts packages/eval/test/ai.test.ts`;
      leave the full suite and `pnpm eval` at `--every 1/2/3/5` to CI and read its result.
