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

Nothing here asks a question first: a name waits in To review with the rest of the row, so approving is the check.

1. **Renaming a row** works as today: the other rows waiting for review with the same cleaned description follow, except those a person named, and the description
   now means the new payee. Approved rows don't change.
2. **The toast offers "Only this one"** beside Undo when the rename reached other waiting rows, or when any other row with that description has a
   different payee (approved ones, say). It puts the waiting rows back as they were and marks the description as *split*: it has a usual payee (the
   one the others have) and more than one name.
3. **Renaming one of those rows back** to the name it had before means the same as "Only this one", for whoever missed the toast.
4. **A split description:** each new row with it is named by the chooser below. A rename in either direction changes only that row, teaches the chooser, and
   renames the waiting rows it now reads differently. "Only this one" isn't offered again.
5. **When the chooser isn't sure, the row gets the usual payee.** Nothing is ever approved.

## Design

### Data

One migration: `payee_aliases.split_at TEXT` (null: one payee). `payee_id` of a split alias is the usual payee. Debug-bundle rule: `stamp`.

### Commands

- `setPayee` keeps its shape and, on a description that isn't split, its effect. Its result gains `followed`, how many other rows got the new payee (not the
  ones where only the category guess moved, which `alsoUpdated` counts too), and `onlyThis`, true when `followed` is over 0 or another row with the description,
  not deleted, has a different payee. A change of capitals only gives 0 and false.
  `onlyThis` is also false when the description is split, including by this call, and when renames of the same row end at the name they began with (X to Y to X). On a split description it leaves the alias alone and re-guesses the waiting rows.
- New `onlyThisPayee { id, version }`, for the renamed row.
  - *Which renames:* the row's last standing `transaction.payee_set`, and the ones right before it on the same row (X to Y, then a typo fixed, Y to Z). They count as one.
  - *Which rows:* those whose payee one of these renames' actions changed (a standing `transaction.reguessed` whose `after` has `payee_id`). A row's *earlier* values are the
    ones before the first of these actions that touched it.
  - *Payee:* goes back to the earlier one if the row is unapproved, not named by a person, and still has the renamed row's payee.
  - *Category guess* (category, source, confidence): on the rows whose payee goes back, returns to the earlier one unless a person set it since. If the
    earlier one was an assistant's (`model`), the proposal that one of these actions superseded opens again, or the guess would have none (`retail-settle.ts` takes the same care).
  - Then the alias gets the usual payee and `split_at` now, and the waiting rows are re-guessed, which may refresh their category guesses.
  - The usual payee is the most common one among the rows put back. If there are none, it is the most common payee, other than the renamed row's, among the
    description's rows, not deleted. Ties: the lower id. With no such payee, if the usual payee would be the renamed row's own, or if the description is already split, it is a
    `CommandError`.
  - It is one undoable action of its own. The rename keeps its own Undo. Rows put back get the event `transaction.payee_restored`, and the history line "Payee
    put back to X".
- `setPayee` does the same as part of its own action (behaviour 3) when the row got its payee from such a rename, no person has named it since, and the
  typed name is its earlier payee. The row a person renamed first is the odd one, and the usual payee is the typed name.
- `applyChanges` (Ask Glen's bulk changes) from now on renames only the rows in its list: it learns the description only when no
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

Only the toast changes; there is no new line, dialog or mark in the list or the details panel.

- Texts: "Renamed this and 49 waiting for review" ("49 waiting" on a phone); "Renamed. New ones will follow" when none waited; "Renamed" on a split
  description; "Only this one renamed" after the button. Each has Undo.
- Two buttons at most, 44px tall under a finger. A toast with "Only this one" stays as long as one with Undo does today.

## Acceptance criteria

1. Renaming a row on a description that isn't split reaches the same rows as before this change. `onlyThis` is false when no other row has or had another payee,
   and for a change of capitals.
2. `onlyThis` is true when a waiting row followed, and when only approved rows have another payee. `followed` leaves out rows where only the category guess moved.
3. `onlyThisPayee` puts back the payee of every row the rename moved, except those approved or named by hand since, and keeps a category a person set since. An
   assistant's guess comes back with its proposal open. After X to Y to Z on one row, the others go back to X. The next import that fits the usual payee gets the usual name.
4. Renaming a moved row back does the same, also after X to Y to Z. Renaming the first row back does not split: the others follow, as today.
5. Port the generators and seeds of `trial.mjs` to `packages/core/test/payee-split.test.ts` and run them through the real chooser, both columns: within 5 points of
   the table for the others found, no usual row misnamed in the first four and the last, no more than 5% in the fifth.
6. A name the chooser gave isn't evidence until reviewed, and a row is never evidence about itself. A waiting row named by hand keeps its
   payee and its own category history through `reguessWaiting` and `reguessTransaction`.
7. After a second odd row is renamed, waiting rows like it follow; approved rows and rows named by hand don't.
8. The two payees keep separate category histories.
9. Undo and redo of `setPayee` (with and without the split) and `onlyThisPayee` restore every row and the alias exactly. A stale version gives 409 and writes nothing.
10. A bulk change renames no row outside its list, and leaves the alias of a split description alone.
11. An import with no split description runs no extra scan. The scorecard stays at zero errors at `--every 1/2/3/5`.
12. The debug bundle, export, backup and migration tests cover the new column.
13. The screen matches the board at 1440 and 390px, light and dark, and works by keyboard alone.

## Out of scope

- Guessing that a description covers two payees before anyone renames a row. It would ask about ordinary stores.
- The category of money coming in: it stays Ready to Assign on a cash account whatever the payee, so a repaid expense still needs its
  category picked by hand. Changing that is its own decision.
- Listing or ending a split: the payees page. Until then, Undo.
- Renaming rows already approved: the payees page.
- A model. This is local and runs whether or not one is connected.
