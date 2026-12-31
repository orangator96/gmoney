# Which text a matched row keeps, and copies nobody was asked about

Two pull requests on one idea: **who is speaking**. Built by Sonnet, reviewed by Opus (matching). Found by reading the
code; the cases below haven't been run, so each starts as a failing test.

## Goal

A second file or connection that matches a row no longer replaces good bank text, or the payee read from it, with worse text.
Files of the same card in different layouts match each other as any two sources do, and a copy that can't be matched for
sure is asked about at import instead of left without a word.

## What happens today

**Text.** `applyBankUpdate` (`importer.ts`) copies the incoming description onto the row whoever sends it, and renames the
payee on any row without `user_touched`, approved ones included. Accepting a duplicate (`mergeRows`, `merge.ts`)
copies it too. "NORTHWIND" shares all its words with "NORTHWIND FUNDS TRANSFER DB", and a padded text shares all of a short
one's, so both score above `autoScore` and then replace the better text.

**Missed copies.** Every CSV of an account has the source `file:csv:<account>`, whatever its columns. So:

1. `findCandidates` skips a transaction that already has a record of this source. After CSV layout A joined a row, a row of
   layout B can never match it, even with similar wording.
2. `restatedRows`, the only other check within a source, reads records with `external_id IS NULL`. If A has a reference
   column, its records have ids and are left out.
3. `askAcrossSources` skips a new row of the same day ("had its chance to match directly"), and wants a like description.

The row comes in as new with no question. Two smaller faults in stage E: two new rows can both ask about the same
transaction, leaving its twin unasked (and merging both would lose a purchase); and a question stays open when a later
row of the same file then matches that transaction for sure.

Failing case (one account, all 2026-03-05, -12.00):

| Import | Id | Description | Today | Wanted |
| --- | --- | --- | --- | --- |
| `file:ofx` | `f1` | `LNTRN NDL 0042 RIVERTON WY` | created | created |
| `file:csv`, layout `a` | `r1` | `LNTRN NDL 0042 RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121` | joins | joins, text kept |
| `file:csv`, layout `b` | none | `Lantern Noodle House` | second row, no question | second row, one question |

## The design

**An export** is a source plus, for a CSV, its column layout (`raw.layout`, already stored on each record). Feeds and OFX have
no layout, so for them it is just the source. `exportOf(source, raw)` answers it. No migration.

### Part 1: which text stands (pull request 1)

`takesText` decides, in this order. "Held" is the row's `bank_description`, "said" is the incoming text.

1. **Its own words: take.** A record of the same export on this transaction said the held text (in `refreshRecord`,
   the record's description before this update). Covers pending to posted, a feed restating its row, new ids and a corrected column
   mapping. A re-read has no bypass: it updates the rows that show the file's own text and leaves better text alone.
2. **Nobody's words: take.** Held is empty, or no standing bank record says it (typed by hand, imported history).
3. **Said is weaker: keep.** Said names nobody, or held reads like a transfer (`readsLikeTransfer`) and said doesn't.
4. **Held names nobody: take.**
5. **Held is cut off: take.** Said starts with held, continues in the middle of its last word, and adds at most three words after that word.
6. **Held is padded: take.** Held starts with all of said's words and adds more than three.
7. **Otherwise keep.** The first good text stands.

*Names nobody*: only generic words (`GENERIC_PAYEE`; a check number counts as saying something, and so does wording that reads
like a transfer), or only a bank's name as `namesBank` already judges it. Rules 5 and 6 compare upper-cased text split on spaces, not the
description key. Three words is one constant, `TEXT_EXTRA_WORDS`: enough for "City ST" and a store number.

Only the text is decided here. Date, amount, pending and clearing update as now, and `transfer_like` follows the
text that stands.

**The payee and category are derived again only when the text was taken**, and only on a row that isn't
`user_touched`, isn't approved and has no history record. Approved is new: an approval covers the payee, as `merge.ts` already says.

**Merging.** `mergeRows` with `takeFacts` uses the same rule for `bank_description`, comparing the dropped row's records with
the kept row's. The kept row's payee already stands there.

**Undoing an import.** A row that survives may now show text only the undone import said. In `undoImport`, a reported row whose
text no standing bank record says takes that of its newest standing posted bank record, else its newest standing one. If
its payee was the one named from the old text, on a row not touched or approved, it is named from the new.

### Part 2: matching between exports (pull request 2)

1. **Another layout is another source for matching.** The importer compares `exportOf` where it now compares `source` to ask "does this
   source already have this row": `findCandidates`, `otherSourceRows`, `takenFit`, `deletedRow` and `restatedRows`.
   Finding a row again by id or fingerprint (stages A and B), stored sources, profiles and undo keep using `source`.
   `restatedRows` keeps to records of the same layout: another layout restates nothing.
2. **Unclear is asked, not merged.** A cross-source match with a transaction a bank or file reported is made without asking only when the
   descriptions are alike (`sim >= 0.5`, what "similar description" already means). Today one shared word, such as a
   town, is enough on the same day. Hand-typed, pending and history-only rows keep their rules.
3. **Questions wait until the account is read.** Stage E notes a new row whose best candidate is `cross-source`;
   `askUnclear` runs right after the row loop, before `restatedRows`. It leaves out transactions the batch has matched since,
   takes same amount and at most `windowCrossSource` days, best score first, and pairs through `suggestPairs`, so each
   row and each transaction is in one question at most. Purchase-day questions (`ask`) and pending candidates stay immediate,
   since `cleanupPending` needs those.

A third equal purchase in a file, beside two already here, finds nobody left to ask about and comes in plainly.

## Affected files

**Pull request 1**
- `packages/core/src/bank-text.ts` (new): `exportOf`, `takesText`, `TEXT_EXTRA_WORDS`. Internal, not exported from `index.ts`.
- `packages/core/src/payee.ts`: `namesNobody(description)`, beside `GENERIC_PAYEE`.
- `packages/core/src/importer.ts`: `applyBankUpdate` takes an optional earlier text, passed by `refreshRecord` and by stage D's own row.
- `packages/core/src/merge.ts`, `packages/core/src/import-undo.ts`.
- Tests: `packages/core/test/bank-text.test.ts` (new), `merge.test.ts`, `import-undo.test.ts`.

**Pull request 2** (after 1, which brings `exportOf`)
- `packages/core/src/importer.ts`: `ctx.layout`, set per account from its rows (per record in `reapplyRecords`), and `askUnclear`.
- `packages/core/test/exports.test.ts` (new); `packages/fileimport/test/service.test.ts`, with two small made-up CSV layouts.
- `packages/corpus/src/types.ts`: `Scenario.files?: { availableFrom, accountId, format: "ofx" | "csv", layout?, ids, rows: { truthId, description }[] }[]`;
  `edge-cases.ts`: scenario `one-card-three-files`.
- `packages/eval/src/replay.ts` imports `files` when due, dated `postDate`, with `raw: { truth, layout }`; `score.ts`: `truthMap` falls
  back to `raw.truth` when an id isn't one of the feed's. Neither loosens a score.

## Schema and API changes

None: no migration, column, command, route or event type. Preview counts keep their shape; `possibleDuplicates` includes the new questions.

## Is the replaced text still there, and can old rows be put back?

**Kept:** each source has its own `imported_records` row, so matching or merging never touches another source's text. Two limits: a
source restating its own row updates its record (the earlier text is in that event's `undo.before`), and a CSV row found again by
fingerprint from another layout updates that record too.

**Possible, but not in this change.** Applying `takesText` to a row's standing bank records, oldest first, gives the text it should
have. That would be a read that lists rows with text and payee before and after, and a command that applies the
rows the person ticked with their versions (409 on a stale one), as one action with one Undo. Payees would change only on rows not
touched, approved or from history. It needs a mockup and the owner's yes, and the rule should land first. Nothing here changes stored rows, on start or at a deploy.

## Edge cases

| Case | Handled |
| --- | --- |
| Worse file first, feed later | Rules 4 to 6 let the better text in; otherwise the first stands. |
| Pending feed row, a file posts it | It posts; the text stays unless rules 4 to 6 say otherwise. The feed's own posting then takes (rule 1). |
| A feed restates its row after a file's text won | Kept: held isn't the feed's words. Its record has the news. |
| Reconciled row | As now: a new date or amount is a conflict, and its proposed text follows the rule. |
| Store card account named after the store | The store's name counts as a bank's name, so padded text can replace it. Known limit, as in `payees.md`. |
| Two identical purchases, both in both files | Each joins its own row; no question. |
| One file has a purchase the other lacks, same day and amount, unlike wording | One question; Keep both answers it for good. |
| A bank adds a column to its export | A new layout; rows are found by fingerprint, or match as across sources. |
| Many unlike rows | At most one question per new row, none for rows found again. The preview shows the count before importing. |
| Copies already stored | Not asked again. Reconcile's look-alike list (`findDuplicates`) has them. |

## Acceptance criteria

Pull request 1, in `bank-text.test.ts` unless named:
- [ ] A table test covers each rule of `takesText`, both ways, including the three-word limit and "CHECK 1204".
- [ ] A feed's text and payee survive a CSV saying only the bank's name, and one with a padded text; both records keep their own.
- [ ] With the same files in the other order, the row ends with the better text.
- [ ] Pending to posted (same id and new id), a feed restating a posted row, and "LANTERN NOODLE HO" to "LANTERN NOODLE HOUSE" still update text and payee.
- [ ] An approved row keeps payee and category when its text changes.
- [ ] Re-reading a file with a corrected column updates the rows that show that file's text.
- [ ] Accepting a duplicate follows the rule (`merge.test.ts`); undoing the import whose text stood leaves the other's (`import-undo.test.ts`).

Pull request 2, in `exports.test.ts` unless named:
- [ ] The table above gives two rows and one question; also with layout `b` before `a`, and with ids in neither or both.
- [ ] Two layouts with like wording give one row each; importing either again creates and asks nothing.
- [ ] Two same-day, same-amount rows against two unlike ones give two questions on four different rows; a third new row gets none.
- [ ] No question is left on a transaction a later row of the file matched.
- [ ] Two identical purchases in each of three files stay two rows, no question.
- [ ] Same day and amount with only the town in common: asked, not merged.
- [ ] The preview of the second layout counts the question (`service.test.ts`).
- [ ] `one-card-three-files` (a feed, then OFX, padded and short CSVs of the same rows, with two identical purchases and wording alike enough
      to match) is clean in `pnpm eval` and `corpus-score.test.ts`. Unlike wording stays in `exports.test.ts`: the scorecard counts an
      unanswered copy as an error.

Both:
- [ ] `pnpm eval --every 1`, `2`, `3` and `5` at zero errors, no new wrong questions in `dupSuggest`, and `COMBINATIONS_SEEDS=200` finds
      nothing `main` doesn't.
- [ ] `import-speed.test.ts` passes.

## Out of scope

- Putting back text on stored rows (above), and merging copies already stored.
- Choosing CSV columns; "Extended details" already loses to a plain description in `csv.ts`.
- A list of banks, or a wider date window (decided against in `matching.md`).
- Merging unlike descriptions without asking, however many rows of the file line up.
