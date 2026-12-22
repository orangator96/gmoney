# Tasks

One pull request, one commit per task, in this order. Run `pnpm typecheck` and `pnpm test packages/core` after each: every step
works on its own. If one doesn't, stop and ask instead of changing a function's body beyond the replacements in the
spec's decision 1. After each move, remove the imports the old file no longer uses: the compiler doesn't flag them. The review is by Opus.

- [ ] Before changing anything, save for comparison (outside the repo) the sorted `Object.keys` of `packages/core/src/index.ts` and the output of
      `pnpm eval --every 1`, `2`, `3` and `5`
- [ ] `payeeSetByUser` to `undo.ts`, `PROPOSAL_LIMITS` to `types.ts`
- [ ] `training.ts`: `categorize.ts` and `similar.ts` import from it
- [ ] `import-hints.ts`: `categorize.ts`, `import-categories.ts`, `importer.ts` and `ledger.ts` import from it; fix the import in
      `packages/core/test/import-categories.test.ts`
- [ ] `set-payee.ts`, and the `run` parameter on `acceptProposal` and `applyChanges`
- [ ] `match.ts` and `transfers.ts`, with the new `pairTransfers` and `declinedPayee` signatures; `commands.ts`, `history.ts` and
      `ledger.ts` import from them
- [ ] `starting-balance.ts`, with the new `ensureStartingBalance` and `adjustStartingBalance` signatures
- [ ] `KNOWN_LOOPS` in `test/boundaries.test.ts` becomes empty (it is an exact list, so until this task that one test fails if it is run)
- [ ] Comments that name the old place: `commands.ts` ("importer.ts, declinedPayee" is now `transfers.ts`). In `categorize.ts`, the comment that
      describes `reguessWaiting` sits above `cleanerName`; move it to its function. Leave `migrations.ts` alone
- [ ] `packages/core/CLAUDE.md`: under "Importing", name `match.ts`, `transfers.ts` and `starting-balance.ts` and what each holds; add the rule that
      files import `Ledger` as a type only, and that code which runs another command inside its own takes `run` instead of importing `commands.ts`
- [ ] `docs/agents/modules.md`: the ledger row's reason becomes "money"; drop the part about the loop
- [ ] `docs/DESIGN.md`, "Why it's built this way": one row for no import loops in the core, with `run` passed in, and why
- [ ] Compare with the saved names and scorecard output, run `pnpm test`, and check the diff with acceptance criterion 5
