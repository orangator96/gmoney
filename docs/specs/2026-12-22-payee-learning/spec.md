# Tell payees apart when they share a bank description

## Goal

An employer pays wages and pays back expenses under the same bank description. A person renames one of those rows and wants two things: the
other rows keep their name, and from then on gmoney gives each new row the right one of the two names. The same goes for any description
that covers more than one payee (rent and shared bills to one person, two uses of one store). Nothing here is specific to payroll.

Board: `docs/mockups/PayeeQuestion.dc.html`. **Build the screen only after the owner approves it.**

## What happens today

- A cleaned description (`descriptionKey`) maps to one payee, in `payee_aliases`. Renaming a row (`setPayeeOn`) points the description at the new
  payee and renames every row with it that waits for review. There is no way to rename just one.
- Every later import of that description gets that one payee, so naming one odd row misnames all the usual ones after it.
- Already covered, and unchanged: readable names from bank text, truncated and extended names (`resolvePayee`), look-alike payees
  (`lookalike.ts`), and one rename learned for a description that means one payee.

## Behaviour

"Others" are the rows, not deleted, with the same cleaned description and the payee this row had before, approved or not.

1. **Renaming a row with no others** works as today: the description now means the new payee.
2. **Renaming a row with others** changes only that row, learns nothing yet, and asks under it "Rename the 49 others too?"
   - **Rename 49** renames them all, approved ones too (they stay approved), and the description now means the new payee.
   - **Only this one** marks the description as *split*: it has a usual payee (the one the others keep) and more than one name.
   - No answer (moving on, reloading): only the row changed. The question isn't stored.
3. **A split description** never asks again. Each new row with it is named by the chooser below, and a rename in either direction
   teaches the chooser and renames the rows still waiting that it now reads differently.
4. **When the chooser isn't sure, the row gets the usual payee.** Names wait in To review like any other; nothing is approved.

## Design

### Data

One migration: `payee_aliases.split_at TEXT` (null: one payee). `payee_id` of a split alias is the usual payee. Debug-bundle rule: `stamp`.

### Commands

- `setPayee` keeps its shape. Its result gains `others: { count, payeeId } | null`, where `payeeId` is the payee the row had. With
  others it writes no alias and renames nothing else. On a split description, `others` is null and it re-guesses the waiting rows (`alsoUpdated`).
- New `answerPayeeOthers { id, version, payeeId, all }`, sent after it. `id` and `version` are the renamed row's, `payeeId` is from the result. It works out the others again.
  - `all: true`: sets the row's payee on each through `updateRow` (event `transaction.payee_set`), and points the alias at it with `split_at` null.
  - `all: false`: points the alias at `payeeId` (inserting it if there's none) with `split_at` set to now, then re-guesses the waiting rows.
  - Either is one undoable action. Undoing it leaves the first rename, which has its own Undo.
- `applyChanges` (Ask Glen's bulk changes) keeps today's behaviour for a description with one payee, and never changes the alias of a
  split one. It never asks: the preview was the question.

### The chooser

New file `packages/core/src/payee-split.ts`. `findPayeeByAlias` has four callers (two in `importer.ts`, one each in `categorize.ts` and
`import-categories.ts`). All of them move to one function that returns the alias's payee, or for a split alias the chooser's.

**Evidence** for a split description is its rows, not deleted, that are approved, or whose payee a person set (`payeeSetByUser`), or that were
created no later than `split_at` and still have the usual payee. A name the chooser gave doesn't count until someone reviews it, so it can't
teach itself. The row being named is always left out. The most recent 300 rows are enough.

Each payee in the evidence gets a score, the sum of the logs of:

| Signal | Value |
| --- | --- |
| How common | (its rows + 1) / (all rows + number of payees) |
| Amount | how close to its past amounts, on a log scale: the mean over its rows of half a narrow bell (width 0.03) and half a wide one (the spread of its log amounts, at least 0.15). Times 0.9, plus 0.015 |
| Schedule | 0.9 if the date fits its rhythm, 0.1 if not, 0.5 if it has none |
| Words | for each word of the raw description that is in at least 2 evidence rows but not all: (its rows with the word + 0.5) / (its rows + 1) |
| Money in or out | (its rows on the same side + 0.5) / (its rows + 1) |

- Rhythm: at least 4 different dates, a median gap of 6 days or more, and 70% of gaps within 2 days of the median. A date fits when it is within 2
  days of a whole number of gaps, at least one, from the nearest of its dates.
- Words keep their digits, because the cleaned description drops the ids that tell two senders apart.
- The best payee wins if its share of the total is 0.8 or more and it has at least 2 evidence rows. Otherwise the usual payee. If all the
  evidence has one payee, it is that one.

Tried on made-up histories (40 usual rows and 14 others, unless noted), naming each row from the ones before it:

| History | Others found, words and amount only | With the schedule | Usual rows misnamed |
| --- | --- | --- | --- |
| Steady pay every two weeks, uneven repayments | 34% | 89% | 0% |
| Varying pay every two weeks, uneven repayments | 22% | 70% | 0% |
| Same amounts, a different sender id | 89% | 98% | 0% |
| Monthly rent (18) and small bills (25) to one person | 96% | 99% | 0% |
| Nothing tells them apart (30 and 15) | 2% | 2% | 3% |
| Checks, each with its own name | 0% | 0% | 0% |

The trial left out "money in or out". Its rows were labelled right from the start, so expect the first weeks to do worse.

### Traps

- **Category history.** `categorize` adds the payee named from the description to the row's own payee. For a split description that is
  usually the other payee, so pass only the chosen one, or the two share a history.
- **Speed.** The cleaned description isn't stored, so finding its rows is a scan. Do it once per import batch, for all split descriptions in
  one pass, and only when there is one. An import with no split descriptions must cost nothing extra.
- **Events.** The chooser's names are recorded as `payee_by: "learned"`. The history line reads "Payee guessed from similar rows".
  A new event type on the alias needs a place in `history.ts` or the hidden list.
- **Rules** that set a payee lose to a split alias, as they do to any alias.
- **Merging** two payees moves the alias as today and leaves `split_at`: with one payee left in the evidence, the chooser returns it.

## The screen

- The question is a line under the row, and in the details panel under Payee, with **Rename 49** (primary) and **Only this one** (outline). One other: "Rename the
  other one too?" and **Rename it**.
- After Enter in the payee field, focus goes to the primary button, so a clean-up is Enter twice. Escape drops the question.
- The question goes when it's answered, when the row changes again, or when the row's rename is undone.
- Toasts: "Renamed to X" for the row, "Renamed 49 more" or "Only this one renamed" for the answer, each with Undo.

## Acceptance criteria

1. Renaming a row with no others learns the description as today.
2. With others: only that row changes, no alias is written, and the count includes approved rows and leaves out deleted ones and other payees'.
3. `all: true` renames exactly those rows, keeps `approved`, amounts, dates and categories the user chose, and the next import gets the new name.
4. `all: false` changes no other payee when nothing separates them, and the next import that fits the usual payee gets the usual name.
5. Each made-up history above, seeded, in `packages/core/test/payee-split.test.ts`: at least 80, 60, 90 and 90% of the others found in the first four and no more than 1% of
   the usual rows misnamed; no more than 5% misnamed in the fifth; none in the sixth.
6. A name the chooser gave isn't evidence until reviewed, and a row is never evidence about itself.
7. After a second odd row is renamed, waiting rows like it follow; approved rows and rows named by hand don't.
8. The two payees keep separate category histories.
9. Undo and redo of both commands restore every row and the alias exactly. A stale version gives 409 and writes nothing.
10. A bulk change that renames rows of a split description leaves its alias alone, and changes no row outside the preview that isn't waiting.
11. An import with no split description runs no extra scan. The scorecard stays at zero errors at `--every 1/2/3/5`.
12. The debug bundle, export, backup and migration tests cover the new column.
13. The screen matches the board at 1440 and 390px, light and dark, and works by keyboard alone.

## Out of scope

- Guessing that a description covers two payees before anyone renames a row. It would ask about ordinary stores.
- The category of money coming in: it stays Ready to Assign on a cash account whatever the payee, so a repaid expense still needs its
  category picked by hand. Changing that is its own decision.
- Listing or ending a split: the payees page. Until then, Undo.
- A model. This is local and runs whether or not one is connected.
