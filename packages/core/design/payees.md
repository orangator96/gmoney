# core: payees

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- Look-alike payees (`packages/core/src/lookalike.ts`, `docs/specs/2026-12-17-payee-merge/`): when an import creates a
   payee from a bank description, it is compared with the payees the user already has, locally and without a model. Names
   are reduced to a key (no "The", store numbers, places or company endings); equal keys, a name that extends another
   by a filler word or two, or the same number of words spelled almost alike (Jaro-Winkler) make a `payee_merge`
   proposal, shown as "Same as Starbucks?" under the payee in To review. Merge (`mergePayees` in `payee-merge.ts`, one
   undoable action) moves rows, aliases and rules to the existing payee and learns the bank descriptions; Keep separate
   blocks the pair for good. Only new payees are asked about. For the ones already there, the payees page lists the
   pairs when it's opened (`listLookalikes`, worked out on each read, nothing stored) and merges with the same command;
   keeping a pair apart there records it as a dismissed question (`docs/specs/2026-12-23-payees/`).

- One description can cover two payees (wages and repaid expenses from one employer). Changing back a row that a rename
   moved, or one that arrived under the new name, marks the description split: it keeps a usual payee, and a local chooser
   (no model) names each new row from the amount, the schedule, the raw words and the direction of money, only when it is
   sure, and learns only from names a person set or approved (`packages/core/src/payee-split.ts`,
   `docs/specs/2026-12-22-payee-learning/`). Nothing is approved.
- A new row's payee comes from the bank's own payee field (SimpleFIN's) when that says more than the description, which
   for some banks is only a terminal number and a town. Each row is judged by what it holds, with no list of banks. A
   person's rename of the description and a rule win. A rename also teaches the bank's payee (a `bank:` key in
   `payee_aliases`), so other descriptions follow. Cash from an ATM is one payee, "ATM Withdrawal", however it is said
   (payee, memo, OFX's TRNTYPE or the description); money in, fees and rebates don't count. ATM rows still waiting are
   renamed after the next import, outside its batch (so undoing that import can't strip the category from a row approved
   since). Other rows stored earlier keep their names: a bad name on thousands of rows would be hard to reverse, so that
   waits for a count on real data. A CSV's extra columns aren't read, only its description.
   A name read from a description stops where a spelled-out ACH entry's labels begin.

- A description that is only a bank's name (some banks and files say no more than that) covers bills, card
   payments and transfers alike. It counts as one when the whole cleaned description is an account's institution, or
   stands as whole words in an account's name; no list of banks. A rename learned for it reaches only a row like the ones
   a person named or approved: the scorer weighs the payees of those rows against "something else", and names the row
   when one has 80%. Any other row keeps the plain bank name. This takes the place of the split-description chooser for
   these, which would give an unlike row the usual payee. A plain name that the person renamed or merged away on the payees page takes the new name. An account
   named for a store makes that store's name count too, so a rename of it reaches only rows like those.

## The scorer

`score.ts` answers both "which payee" and "which category". Each known answer is scored on how common it is, amount,
schedule, words, direction and account, and gets its share of the total. Its additions to the plain chooser:

| Part | Effect |
|---|---|
| Account and direction | One clue: the share of an answer's rows that match on both. Strong evidence, not a filter. |
| Repeating amounts | An answer whose amounts repeat is held to near amounts; one whose amounts vary isn't. Learned from its rows. |
| Newer rows count more (categories) | Each older row counts 0.63 times the one after it, so a real change of category takes over. |
| "Something else" (bank names) | Competes with the known payees, so an unlike row keeps the plain bank name. |

Four rules keep an answer with one or two rows from winning on no evidence. When nothing is sure, the usual category or
payee is used.

1. Direction and account are one clue, not two: on a card nearly every row is money out, so counted apart they say the
   same thing twice.
2. "Something else" has density 0.33, which a bank's name seen once needs beside rule 1.
3. An answer gets no more credit for a clue than one that has more rows and at least as much support for it (`clue`).
   Few rows say little against anything, so the one with the fewest would otherwise win on whatever is new to all: a
   second card, a first refund, a far amount. Direction and account, and words, go by the share of rows that match;
   amount goes by the nearest row; for schedule, one row alone is no support. Amount and schedule are levelled for
   categories only: among payees, an uneven amount or date is just what tells repaid expenses from steady pay.
   "Something else" isn't levelled, so an account not seen before still counts against every learned payee.
4. For categories, 0.1 is added to every answer's weight, so of two single rows the newer isn't sure on its own.

The settings were picked by guessing each row of made-up two-year histories from the reviewed rows before it, not on
real data. `test/payee-split.test.ts` pins the chooser's results; a change to a setting has to be compared the same way.

Costs, accepted: a bank's name with few reviewed rows is slower to take a learned name. An odd purchase's amount can
read as a pattern. Moving a steady bill to another category takes about one more correction. Money in, or another
account, of exactly a known amount can get a bank-name payee once it has two rows. A score is harder to explain than
"within 10%".

Why the bank-name check stays: a bank's name with amounts of 90 and 520 looks to the numbers exactly like a store with
40 and 230, so the name has to say which it is.

## Rules and traps

**Payees the bank states** (`bankPayeeName` in `payee.ts`, `bankPayee` in `categorize.ts`)
- Order: the description's rename (`payee_aliases`), a rule's payee, a rename of the bank's payee, ATM withdrawal, the
  source's `payee`, then the name read from the description. A split description still wins.
- A source's payee is used only when it says more than the description: not missing, generic words, a code, cut off
  mid-word, or a payment service when the description names someone else. Judged per row; never list banks.
- A rename of a row named this way also writes a `bank:<NAME>` alias (no description key has small letters). Changing a
  follower back to the bank's name teaches only its description. Merging the payee away learns it, unless a rename
  already did. A bulk change never teaches one (`teachBank`), and `putBack` restores only the changed description.
- The bank payee's own category history comes first, then the description-named payee's (`merchantHistory`).
- Rows stored earlier keep their names, apart from ATM withdrawals: a re-guess uses the bank's payee only on a row that
  arrived under it (`followsBank`). Don't widen that without the count on real data.
- `nameAtmWithdrawals` runs after every import, in its own action outside the batch, so undoing an import leaves the
  names. Rows a person named or typed in are never renamed.

**A description that names a bank** (`PayeeLookup` in `payee-split.ts`)
- `find` answers with the scorer's payee when it is sure (`bankNamed`), marked `split`, so a row's history is its own
  payee's. `heldBack` says that something was learned but not for this row: name it from the description itself, never
  by `resolvePayee`'s prefix match.
- A re-guess takes a learned name back off a waiting row the scorer no longer gives it (`payeeWasLearned` in `undo.ts`). A payee a
  person typed, merged or brought from another app stays. The server's refresh at each start does this for rows named
  by an earlier version.
- A rename of the bank's own payee (`bank:` alias) is neither learned nor followed when the stated name is a bank's:
  it would reach every amount. `renamedSince` follows a whole payee renamed or merged instead.
- Undo of a rename doesn't refuse a row whose name a later refresh already took back (`nameTakenBack` in `undo.ts`); the
  category the rename's action replaced goes back with it, so a reopened suggestion still fits the row.
- Other split descriptions use the chooser (`pickPayee`): no "something else", and the usual payee when it isn't sure.

**Payees for a description** (`payee-split.ts`, `payee-back.ts`, `docs/specs/2026-12-22-payee-learning`)
- `payee_aliases` maps a cleaned description to a payee. `split_at` set means the description covers several: `payee_id` is the
  usual one and the chooser names each row. Look a description up only through `PayeeLookup`, one per batch or re-guess run.
- The chooser learns only from names a person set or approved (and older rows that still have the usual payee), never from its own.
  A row a person named, here or in imported history, keeps its payee, and on a split description only that one payee's
  category history is used.
- A description splits when a person changes back a row that a rename moved, or one that arrived under the learned name. It is
  part of that `setPayee`, so one Undo takes it back. A bulk change never splits.
- Every write to an alias records `split_at`, even when null: that is how undo refuses to reverse a rename made before a split.
  `reguessPayees` (the refresh after a category pick) never renames on a split description.
- The test's histories are the spec's table. Change the chooser's arithmetic only with that table in hand.

**The payees page** (`payee-rename.ts`, `payee-hidden.ts`, `payee-list.ts`, `docs/specs/2026-12-23-payees`)
- `renamePayee` writes no transaction row (they point at the payee by id). It learns where the old name came from the way
  `mergePayees` does (`payee-learn.ts`, shared), or the next import would bring the old name back. A taken name is refused
  with `payee_exists`.
- A hidden payee (`payees.hidden_at`) is shown again by `insertRow`/`updateRow` when a live transaction gets it, so no
  caller has to remember to. It is checked once per payee and database transaction. Undo puts back what was there, and
  undoing an import skips payees, so it doesn't hide it again. Hiding changes no transaction and no learned name.
- `listPayees` includes hidden ones, marked; whoever offers payees leaves them out (assistants' `find_payees` doesn't).
  `descriptions` are the learned aliases only, so a payee nothing was learned for has none.
- `listLookalikes` must answer what comparing every pair with `compareNames` would (a test does that), so a change to the
  matching rules has to be followed in its grouping and in `canBeFuzzy`'s bound.
- `keepPayeesApart` records a dismissed `payee_merge` proposal with no transaction.

## Decided against

| Idea | Why not |
|---|---|
| Asking "Rename the others too?" after a payee rename | Names wait in To review anyway. Changing one row back covers the odd case (`docs/specs/2026-12-22-payee-learning/`). |
| An "Only this one" button in the rename toast | One more thing on screen for a rare case; changing a row back says the same and also teaches the difference. |
| Payees in the sidebar, or a payee's usual category on the payees page | People tidy payees now and then, so they sit in Settings beside Categories, and a transaction leads to both the same way. Categories are guessed from the payee's recent transactions, so there is nothing to set there (`docs/specs/2026-12-23-payees/`). |
| Treating any one-word description renamed to a longer name as a bank's | A store renamed to its full name has amounts that vary, and the rename would stop reaching them. |
| Wider amount spreads for answers with few rows | It only partly stopped one row winning at a far amount. |
| Smoothing direction and account toward how often any row matches | With no match at all, the answer with the fewest rows still comes out ahead. |
| Counting how much amounts repeat across categories | It only partly stopped one row winning at a far amount. |
| A rule the user writes to tell two such payees apart | Amounts and dates vary too much to write down, and gmoney can learn them from the names already given. |
