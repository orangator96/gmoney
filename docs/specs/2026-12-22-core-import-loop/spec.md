# Break the core's import loop

## Goal

Twelve files in `packages/core/src` import each other in one loop, so none can be read, tested or changed on its own, and
`importer.ts` (1,049 lines) also holds the starting balance and transfer code that the commands use. After this change the
core has no import loop, and the importer holds only importing. Nothing a user, another package or the database can see changes.

It is worth doing before the next import work (YNAB history, retail orders, several cards on one account), and it is small: about
400 lines move and few change.

## What happens today

Checked against `main` on December 22, 2026. The loop is the one listed in `KNOWN_LOOPS` in `test/boundaries.test.ts`: `ai`,
`bulk-edit`, `categorize`, `commands`, `history`, `import-categories`, `importer`, `ledger`, `lookalike`, `payee-merge`,
`proposals`, `similar`. Only runtime imports count; `import type { Ledger }` is fine and stays.

These links hold it together. Each is a small thing living in the wrong file, except the last two:

| Link | Needed for | Fix |
| --- | --- | --- |
| `categorize` → `ledger` | `payeeSetByUser` | move it to `undo.ts`, beside `eventStands` |
| `lookalike` → `proposals` | `PROPOSAL_LIMITS` | move it to `types.ts` |
| `similar` → `categorize` | `trainingRows` | new `training.ts` |
| `categorize` → `import-categories` | `importedHint`, `importedCategory` | new `import-hints.ts` |
| `history` → `importer` | `TRANSFER_SIDE_ADDED` | new `transfers.ts` |
| `bulk-edit` → `commands` | `setPayeeOn` | new `set-payee.ts` |
| `bulk-edit`, `proposals` → `commands` | `applyCommand`, to run other commands inside theirs | `commands.ts` passes it in |

The design was tried in full in a scratch copy: no loop left, all tests pass, and the scorecard prints the same results as `main` at
`--every 1`, `2`, `3` and `5`.

## Decisions

1. **Move, don't rewrite.** Functions move whole, with their comments. The only edits are imports, `export`, the signatures
   named below, and these replacements in bodies, which the new signatures need. Anything that looks worth improving on the way is left alone and mentioned in the pull request.
   - In the four functions that lose `Ctx`: `ctx.ledger` → `ledger` (`ctx.ledger.db` → `db` in `declinedPayee`), `ctx.batchId` → `batchId`,
     `ctx.summary` → `summary`, and in `pairTransfers` `...ctx.newTx, ...ctx.changed` → `...touched` and `declinedPayee(ctx, t)` → `declinedPayee(db, t)`.
   - In `acceptProposal` and `applyChanges`: `applyCommand(ledger, ...)` → `run(...)`.
2. **Commands inside commands are passed in.** `acceptProposal` and `applyChanges` take a third parameter,
   `run: (cmd: Command) => unknown`, and call it where they called `applyCommand(ledger, ...)`. `commands.ts` passes
   `(c) => applyCommand(ledger, c)`. Not `ledger.execute`: that starts a new action id and does extra reads per call.
3. **The rest of the importer stays in one file.** Matching, bank updates, payee naming and pending cleanup share the batch state (`Ctx`)
   and are read together. Splitting them would spread one flow over several files for no gain.
4. **The public entry keeps every name.** `src/index.ts` exports the same names from their new files. No package outside the core changes.

## New files in `packages/core/src`

| File | Takes, from | Runtime imports from the core |
| --- | --- | --- |
| `training.ts` | `CASH_TYPES` (now exported), `trainingFilter`, `trainingRows`, from `categorize.ts` | `db` |
| `import-hints.ts` | `ImportHint`, `importedHint`, `importedCategory`, `importLabel`, from `import-categories.ts` | `db`, `categories` |
| `set-payee.ts` | `payeeAsTyped` (now exported), `setPayeeOn`, from `commands.ts` | `db`, `categorize`, `payee`, `proposals`, `types` |
| `match.ts` | `MATCH`, `shift`, `dayDiff`, `round` (the last two now exported), from `importer.ts` | none |
| `transfers.ts` | `TRANSFER_SIDE_ADDED`, `linkTransfer`, `pairTransfers`, `declinedPayee`, from `importer.ts` | `db`, `match`, `payee`, `undo` |
| `starting-balance.ts` | `startingBalanceCategory`, `ensureStartingBalance`, `adjustStartingBalance`, `recomputeStartingBalance`, `countedCopies`, from `importer.ts` | `db`, `match`, `transfers` |

`Ctx` stays private to `importer.ts`, so four functions take what they used from it. The first, third and fourth are now exported:

```ts
pairTransfers(ledger: Ledger, batchId: string, touched: Iterable<string>, summary: ImportSummary)
declinedPayee(db: Db, t: Row): boolean
ensureStartingBalance(ledger: Ledger, batchId: string, accountId: string, bankBalance: number, windowStart: string | undefined, balanceDate: string | undefined)
adjustStartingBalance(ledger: Ledger, accountId: string, date: string, delta: number)
```

Both callers of `pairTransfers` (`runImport` and `reapplyRecords`) pass `[...ctx.newTx, ...ctx.changed]` as `touched`, read at that
moment: `mergeInto` removes ids from `newTx` during the batch. Inside, the order stays: `touched` first, then the rows already
waiting, each once. The order decides which row gets a match.

## Files that change

- `packages/core/src`: `ai.ts` and `payee-merge.ts` don't change. The other ten files of the loop do, plus `undo.ts`, `types.ts` and `index.ts`.
- `packages/core/test/import-categories.test.ts`: `importedHint` comes from `../src/import-hints.ts`. No other test changes.
- `test/boundaries.test.ts`: `KNOWN_LOOPS` becomes `const KNOWN_LOOPS: string[][] = [];`. That is the test that keeps the loop from coming back.
- Docs: see `tasks.md`.

No migration, command, route, event or column changes.

## Traps

- **`migrations.ts` is not touched**, not even its comment that says `recomputeStartingBalance` is in `importer.ts`. Released migrations are never edited.
- `types.ts` is exported with `export *`, so `PROPOSAL_LIMITS` leaves the `./proposals.ts` line in `index.ts` and needs no line of its own.
- `startingBalanceCategory(db, account)` keeps its `db` parameter; the web's test still reads `ACCOUNT_SUBTYPES` from `commands.ts`, so that stays put.
- A new file must not import `ledger.ts`, `commands.ts` or `importer.ts` at runtime, or the loop is back.

## Acceptance criteria

1. `test/boundaries.test.ts` passes with `KNOWN_LOOPS` empty.
2. `Object.keys` of the public entry is the same list before and after (127 names on December 22), and `pnpm typecheck` passes with no
   file changed outside `packages/core`, `test/boundaries.test.ts` and `docs/`.
3. `pnpm test` passes with no test changed except the import line and `KNOWN_LOOPS` above.
4. `pnpm eval --every 1`, `2`, `3` and `5` are clean and print the same tables as `main`.
5. `git diff --color-moved=dimmed-zebra --color-moved-ws=ignore-all-space origin/main...HEAD` shows moved function bodies as moved; every other changed line is an
   import, an `export`, a signature or its call, a replacement listed in decision 1, or one of the comments and docs named in `tasks.md`.

## Out of scope

- **One helper for closing suggestions.** The importer, `markTransfer`, `declineTransfer`, `retireLinks` and `deleteAccount` each close open transfer
  suggestions in nearly the same way. They differ in small ways (status, order, which rows), so merging them is a behavior change with its own tests.
- Trimming what `index.ts` exports, and moving file import's SQL behind ledger methods. Separate cleanups.
- Letting Sonnet change matching freely. These areas stay marked Opus in `docs/agents/modules.md`, because of the money, not the loop.
