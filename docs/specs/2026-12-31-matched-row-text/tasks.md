# Tasks: which text a matched row keeps, and copies nobody was asked about

Two pull requests, in this order. Built by Sonnet, reviewed by Opus. Stop and ask if a step seems to need a migration, a
new command, a changed threshold in `MATCH`, or a change to what an existing test expects.

## Pull request 1: the text that stands

- [ ] Write the failing tests from the spec's first list, with made-up shops and banks.
- [ ] `payee.ts`: add `namesNobody`.
- [ ] `bank-text.ts`: `exportOf`, `TEXT_EXTRA_WORDS` and `takesText`, rules in the spec's order, with the table test.
- [ ] `importer.ts`: `applyBankUpdate` asks `takesText` before patching `bank_description`; pass the record's earlier text from
      `refreshRecord` and stage D. A re-read always takes.
- [ ] `importer.ts`: derive payee and category again only when the text was taken and the row isn't touched, approved or from history.
- [ ] `merge.ts`: the same rule for `bank_description` in `mergeRows`; compare the records before they are relinked.
- [ ] `import-undo.ts`: a surviving row whose text no standing bank record says takes a standing record's, and its payee follows if it was named from the old text.
- [ ] Docs: `packages/core/design/matching.md` (the rule; "Why it's built this way": the first good text stands because the newest file isn't
      the best one; "Decided against": newest wins, longest wins, a list of banks), `design/payees.md` (when a payee is derived again,
      approved rows, the store-card limit), `design/import-undo.md` (the text after an undo).
- [ ] `BACKLOG.md`: an entry for putting back text on stored rows, pointing at the spec; it waits for the owner's yes.
- [ ] Checks: `pnpm typecheck`, `pnpm test:affected`, `COMBINATIONS_SEEDS=200 pnpm test packages/core/test/combinations.test.ts`.

## Pull request 2: matching between exports

- [ ] Write the failing tests from the spec's second list, starting with its table.
- [ ] `importer.ts`: `ctx.layout`, and `exportOf` in the five places the spec names. Stages A and B stay on `source`.
- [ ] `importer.ts`: `askUnclear` after the row loop; stage E notes cross-source rows instead of asking.
- [ ] `importer.ts`: cross-source matches with a bank's or file's row need a like description. If an existing test expects otherwise, stop and report it.
- [ ] `packages/corpus`: `Scenario.files` and `one-card-three-files`.
- [ ] `packages/eval`: replay `files`, and the `truthMap` fallback; add the scenario to what `corpus-score.test.ts` runs.
- [ ] `packages/fileimport/test/service.test.ts`: two layouts for one account, through preview and commit.
- [ ] Docs: `packages/core/design/matching.md` (what an export is, when it asks, why questions wait for the whole account; "Decided against": merging on one
      shared word, a stored source per layout), `packages/core/CLAUDE.md` (trap: "does this source have it" means the export),
      `packages/fileimport/CLAUDE.md` (`raw.layout` is used by matching), `packages/eval/CLAUDE.md` and
      `packages/corpus/CLAUDE.md` (`files`), and `README.md` if its import section describes duplicates.
- [ ] Checks: as in pull request 1.

## Before each merge (the reviewer)

- [ ] The full `pnpm test`, and `pnpm eval` at `--every 1`, `2`, `3` and `5`, all at zero errors. Compare the `dupSuggest` column with `main`.
- [ ] No real payees, banks, amounts or quoted words in code, tests, commits or the pull request.
