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
   stands as whole words in an account's name; no list of banks. A rename learned for it reaches only rows near one a
   person named or approved: the same account, the same direction, an amount within 10%. Any other row keeps the plain
   bank name, as does one whose near rows mostly kept it. When several learned payees have near rows, the scorer picks the
   likeliest of them, so two bills 8% apart keep their names. The scorer never names a row that has no near one: a wrong
   name is worse than a plain one. This takes the place of the split-description chooser for these, which would give an
   unlike row the usual payee. A plain name that the person renamed or merged away on the payees page takes the new
   name. An account named for a store makes that store's name count too, so a rename of it reaches near amounts only.

## The scorer

`score.ts` answers "which payee". Each known payee is scored on how common it is, amount, schedule, words, direction and
account, and gets its share of the total. Categories have their own, simpler vote ([categories.md](categories.md)).

| Part | Effect |
|---|---|
| Account and direction | One clue: the share of a payee's rows that match on both. Strong evidence, not a filter. On a card nearly every row is money out, so counted apart they would say the same thing twice. |
| Repeating amounts | A payee whose amounts repeat is held to near amounts; one whose amounts vary isn't. Learned from its rows: two within 1.5% are a repeat. |

For account and direction, and for words, a payee gets no more credit than one that has more rows and at least as large a
share that match (`clue`). Few rows say little against anything, so the one with the fewest would otherwise gain on
whatever is new to all. Amount and schedule aren't levelled: an uneven amount or date is just what tells repaid
expenses from steady pay.

The settings were picked by guessing each row of made-up two-year histories from the reviewed rows before it, not on
real data. `test/payee-split.test.ts` pins the chooser's results; a change to a setting has to be compared the same way.

Known cost: when only about a third of a bank's rows are reviewed, picking among several near payees can give a few more
wrong names (under 1 row in 1,000) than the most-rows vote it replaces did.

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
- `find` answers with the payee of the near rows, the scorer's pick when there are several (`bankNamed`), marked `split`, so a row's history is its own
  payee's. `heldBack` says that something was learned but not for this row: name it from the description itself, never
  by `resolvePayee`'s prefix match.
- A re-guess takes a learned name back off a waiting row that isn't near (`payeeWasLearned` in `undo.ts`). A payee a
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
| A rule the user writes to tell two such payees apart | Amounts and dates vary too much to write down, and gmoney can learn them from the names already given. |
| Naming a bank's rows by the scorer alone, without the near amounts | With few reviewed rows it learned a payee more slowly: a steady premium was named right 76% of the time instead of 81%. |
| Letting the scorer also name a bank's row with no near one, when it is sure | It found more of the payees whose amounts vary, but gave more of the bank's other rows a wrong name. A bar high enough to stop that left almost none of the gain. |
