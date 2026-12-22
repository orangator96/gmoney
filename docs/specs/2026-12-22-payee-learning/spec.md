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

"Others" are the rows, not deleted, approved or not, with the same cleaned description and a payee other than the new name. When they carry several
names, the question is about the most common one (ties: the lower payee id). Comparing with the new name, not the old one, matters: after an unanswered X to Y,
correcting Y to Z still has to ask about the X rows.

1. **Renaming a row with no others** works as today: the description now means the new payee. A rename that keeps the payee (only its capitals change) asks nothing
   and learns nothing.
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

- `setPayee` keeps its shape. Its result gains `others: { count, payeeId } | null`, where `payeeId` is the name the question is about. With
  others it writes no alias and renames nothing else. On a split description, `others` is null and it re-guesses the waiting rows (`alsoUpdated`).
- New `answerPayeeOthers { id, version, payeeId, all }`, sent after it. `id` and `version` are the renamed row's, `payeeId` is from the result. It works out the others with that
  payee again.
  - `all: true`: sets the row's payee on each through `updateRow` (event `transaction.payee_set`), and points the alias at it with `split_at` null.
  - `all: false`: points the alias at `payeeId` (inserting it if there's none) with `split_at` set to now, then re-guesses the waiting rows.
  - Either is one undoable action. Undoing it leaves the first rename, which has its own Undo.
- `applyChanges` (Ask Glen's bulk changes) never asks, and from now on renames only the rows in its list: it learns the description only when no
  row outside the list has it with another payee (`learn: false` otherwise, as it already does for mixed names). On a split description it leaves
  the alias alone and re-guesses nothing.

### The chooser

New file `packages/core/src/payee-split.ts`. `findPayeeByAlias` has four callers (two in `importer.ts`, one each in `categorize.ts` and
`import-categories.ts`). All of them move to one function that returns the alias's payee, or for a split alias the chooser's.

A row whose payee a person set keeps it everywhere: `reguessWaiting` and `reguessTransaction` use the row's own payee and skip the chooser.

**Evidence** for a split description is its rows, not deleted, without the one being named, the most recent 300:

- *Confirmed*: the payee was set by a person (`payeeSetByUser`), or the row was created after `split_at` and is approved.
- *Old*: any other row created no later than `split_at` that still has the usual payee, approved or not. Many of these are odd rows nobody has
  renamed, so they are only trusted while they look right. With 6 or more confirmed rows of the usual payee, all old rows are left out.
  Before that, leave out each old row whose share for the usual payee, scored against the rest, is under 0.8; repeat until nothing changes, at most 5 times.
- Anything else, such as a name the chooser gave that nobody has reviewed, doesn't count, so it can't teach itself.

`trial.mjs` in this folder is the reference for the arithmetic. Each payee in the evidence gets a score, the sum of the natural logs of:

| Signal | Value |
| --- | --- |
| How common | (its rows + 1) / (all rows + number of payees) |
| Amount | how close to its past amounts, on a log scale: the mean over its rows of half a narrow normal density (standard deviation 0.03) and half a wide one (the standard deviation of its log amounts, at least 0.15). Times 0.9, plus 0.015 |
| Schedule | 0.9 if the date fits its rhythm, 0.1 if not, 0.5 if it has none |
| Words | for each word of the raw description that is in at least 2 evidence rows but not all: (its rows with the word + 0.5) / (its rows + 1) |
| Money in or out | (its rows on the same side + 0.5) / (its rows + 1) |

- Rhythm: at least 4 different dates, a median gap of 6 days or more, and 70% of gaps within 2 days of the median. A date fits when it is within 2
  days of a whole number of gaps, at least one, from the nearest of its dates.
- Words keep their digits, because the cleaned description drops the ids that tell two senders apart.
- The best payee wins if its share of the total is 0.8 or more and it has at least 2 evidence rows. Otherwise the usual payee. If all the
  evidence has one payee, it is that one.

Tried on made-up histories (`node docs/specs/2026-12-22-payee-learning/trial.mjs`), naming each row from the ones before it, once two odd rows have been
named. "Old half unsorted" is the real case: the first half all carries the usual name, right or wrong.

| History | Others found, all labels right | Others found, old half unsorted | Usual rows misnamed |
| --- | --- | --- | --- |
| Steady pay every two weeks, uneven repayments | 84% | 74% | 0% |
| Varying pay every two weeks, uneven repayments | 64% | 58% | 0% |
| Same amounts, another sender id | 96% | 89% | 0% |
| Monthly rent and small bills to one person | 99% | 78% | 0% |
| Nothing tells them apart | 2% | 2% | 3% |
| Checks, each with its own name | 0% | 0% | 0% |

Without the schedule, the first two fall to about a third and a fifth. The trial leaves out "money in or out".

### Traps

- **Category history.** `categorize` adds the payee named from the description to the row's own payee. For a split description that is
  usually the other payee, so use only the row's one payee (the one a person set, else the chosen one), or the two share a history.
- **Speed.** The cleaned description isn't stored, so finding its rows is a scan. Do it once per import batch, for all split descriptions in
  one pass, and only when there is one. The same goes for one call of `reguessWaiting` or `reguessImported`. An import with no split descriptions must cost
  nothing extra.
- **Events.** The chooser's names are recorded as `payee_by: "learned"`. The history line reads "Payee guessed from similar rows",
  which needs the new value in the entry types of `types.ts` and `api.ts`.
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

1. Renaming a row with no others learns the description as today; a change of capitals only asks nothing. X to Y unanswered, then Y to Z: the X rows keep their name and the
   question asks about them.
2. With others: only that row changes, no alias is written, and the count includes approved rows and leaves out deleted ones and other payees'.
3. `all: true` renames exactly those rows, keeps `approved`, amounts, dates and categories the user chose, and the next import gets the new name.
4. `all: false` changes no other payee when nothing separates them, and the next import that fits the usual payee gets the usual name.
5. Port the generators and seeds of `trial.mjs` to `packages/core/test/payee-split.test.ts` and run them through the real chooser, both columns: within 5 points of
   the table for the others found, no usual row misnamed in the first four and the last, no more than 5% in the fifth.
6. A name the chooser gave isn't evidence until reviewed, and a row is never evidence about itself. A waiting row named by hand keeps its
   payee and its own category history through `reguessWaiting` and `reguessTransaction`.
7. After a second odd row is renamed, waiting rows like it follow; approved rows and rows named by hand don't.
8. The two payees keep separate category histories.
9. Undo and redo of both commands restore every row and the alias exactly. A stale version gives 409 and writes nothing.
10. A bulk change renames no row outside its list, and leaves the alias of a split description alone.
11. An import with no split description runs no extra scan. The scorecard stays at zero errors at `--every 1/2/3/5`.
12. The debug bundle, export, backup and migration tests cover the new column.
13. The screen matches the board at 1440 and 390px, light and dark, and works by keyboard alone.

## Out of scope

- Guessing that a description covers two payees before anyone renames a row. It would ask about ordinary stores.
- The category of money coming in: it stays Ready to Assign on a cash account whatever the payee, so a repaid expense still needs its
  category picked by hand. Changing that is its own decision.
- Listing or ending a split: the payees page. Until then, Undo.
- A model. This is local and runs whether or not one is connected.
