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

Nothing here asks a question first: a name waits in To review with the rest of the row, so approving is the check. There is no
button for "rename only this one": it was turned down as one more thing on screen for a rare case, since changing a row back says
the same.

1. **Renaming a row** works as today: the other rows waiting for review with the same cleaned description follow, except those a person named, and the description
   now means the new payee. Approved rows don't change.
2. **Changing a followed row back** to the name it had before the rename splits the description: it has a usual payee (the typed one) and more
   than one name. The row renamed first is the odd one and keeps its name. The other waiting rows go back, and approved rows never change.
3. **So does changing back a row that arrived under the new name.** With every earlier row approved there is nothing to follow, so
   this also counts when the row got its name on import from the learned description, no person has named it, and the typed name is one
   that other rows with the description have (approved ones included). Other waiting rows imported under the new name go to the typed
   one too.
4. **A split description:** each new row with it is named by the chooser below. A rename in either direction changes only that row, teaches the chooser, and
   renames the waiting rows it now reads differently.
5. **When the chooser isn't sure, the row gets the usual payee.** Nothing is ever approved.

## Design

### Data

One migration: `payee_aliases.split_at TEXT` (null: one payee). `payee_id` of a split alias is the usual payee. Debug-bundle rule: `stamp`.

### Commands

- `setPayee` keeps its shape and, on a description that isn't split, its effect. Its result gains `followed`, how many other rows got
  another payee (not the ones where only the category guess moved, which `alsoUpdated` counts too), and `split`, whether the
  description covers more than one payee. A change of capitals only gives 0. On a split description it leaves the alias alone and
  re-guesses the waiting rows.
- Changing back (behaviours 2 and 3) is part of the `setPayee` that does it, so one Undo takes all of it back:
  - *Recognised* on an unsplit description, on a row no person has named. Either the row's last standing payee change is a
    `transaction.reguessed` in a rename's action and the typed name is what it held before, or it is the import's (or the bank
    update's) with `payee_by: "alias"`, the row still has the learned payee, and another row with the description has the typed one.
  - *Which renames:* that rename and the ones right before it on the same row (X to Y, then a typo fixed, Y to Z). They count as one.
    For a row that arrived later, it is the last rename of a row that has the learned payee.
  - *Which rows:* those whose payee one of these renames' actions changed (a standing `transaction.reguessed` whose `after` has
    `payee_id`). A row's *earlier* values are the ones before the first of these actions that touched it.
  - *Payee:* goes back to the earlier one if the row is unapproved, not named by a person, and still has the renamed row's payee.
  - *Category guess* (category, source, confidence): on the rows whose payee goes back, and the row typed into, returns to the
    earlier one unless a person set it since. If the earlier one was an assistant's (`model`), the proposal that one of these actions
    superseded opens again (`proposal.reopened`), or the guess is none.
  - Then the alias gets the typed payee and `split_at`, and the waiting rows are re-guessed, which may refresh their category guesses.
  - An earlier payee merged away since is read as the payee it was merged into, or failing that the typed one.
  - Every alias write records `split_at`, so undoing an older rename is refused once the description has split.
  - Rows put back get the event `transaction.payee_restored`, and the history line "Payee put back to X".
- `applyChanges` (Ask Glen's bulk changes) from now on renames only the rows in its list: it learns the description only when no
  row outside the list has it with another payee (`learn: false` otherwise, as it already does for mixed names). It never splits a
  description, and on a split one it leaves the alias alone and re-guesses nothing.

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

Each payee in the evidence gets a score, the sum of the natural logs of:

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

Tried on made-up histories (`packages/core/test/payee-split.test.ts`), naming each row from the ones before it, once two odd rows have been
named. "Old half unsorted" is the real case: the first half all carries the usual name, right or wrong.

| History | Others found, all labels right | Others found, old half unsorted | Usual rows misnamed |
| --- | --- | --- | --- |
| Steady pay every two weeks, uneven repayments | 84% | 74% | 0% |
| Varying pay every two weeks, uneven repayments | 64% | 58% | 0% |
| Same amounts, another sender id | 96% | 89% | 0% |
| Monthly rent and small bills to one person | 99% | 78% | 0% |
| Nothing tells them apart | 2% | 2% | 3% |
| Checks, each with its own name | 0% | 0% | 0% |

Without the schedule, the first two fall to about a third and a fifth. The histories are all money in, so they don't exercise
"money in or out".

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

Only the toast's words change; there is no new button, line, dialog or mark in the list or the details panel.

- Texts: "Renamed this and 49 waiting for review" ("49 waiting" on a phone); "Renamed. New ones will follow" when none waited;
  "Renamed" on a split description. Each has Undo.

## Acceptance criteria

1. Renaming a row on a description that isn't split reaches the same rows as before this change.
2. `followed` leaves out rows where only the category guess moved.
3. Changing a followed row back puts back the payee of every row the rename moved, except those approved or named by hand since, and
   keeps a category a person set since. An assistant's guess comes back with its proposal open. It also works after X to Y to Z on the
   first row. The next import that fits the usual payee gets the usual name.
4. Changing the first row back does not split: the others follow, as today. With only approved paychecks, rename one reimbursement,
   import a paycheck and change it back: the description is split, with the paycheck name as the usual one.
5. The generators and seeds of the trial run through the real chooser in `packages/core/test/payee-split.test.ts`, both columns:
   within 5 points of the table for the others found, no usual row misnamed in the first four and the last, no more than 5% in the fifth.
6. A name the chooser gave isn't evidence until reviewed, and a row is never evidence about itself. A waiting row named by hand keeps its
   payee through `reguessWaiting` and `reguessTransaction`, and on a split description its own category history.
7. After a second odd row is renamed, waiting rows like it follow; approved rows and rows named by hand don't.
8. The two payees keep separate category histories.
9. Undo and redo of `setPayee` (with and without the split) restore every row and the alias exactly. A stale version gives 409 and
   writes nothing.
10. A bulk change renames no row outside its list, and leaves the alias of a split description alone. Nor does the category
    refresh that follows it rename rows of a split description. Rows a bulk change swept along with its first rename count as
    followed, so changing one of those back puts the others back.
11. An import with no split description runs no extra scan. The scorecard stays as on `main` at `--every 1/2/3/5`.
12. The debug bundle, export, backup and migration tests cover the new column.
13. The screen matches the board at 1440 and 390px, light and dark, and works by keyboard alone.

## Out of scope

- Guessing that a description covers two payees before anyone renames a row. It would ask about ordinary stores.
- The category of money coming in: it stays Ready to Assign on a cash account whatever the payee, so a repaid expense still needs its
  category picked by hand. Changing that is its own decision.
- Listing or ending a split: the payees page. Until then, Undo.
- Renaming rows already approved: the payees page.
- A model. This is local and runs whether or not one is connected.
