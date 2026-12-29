# core: categories and category guesses

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Category guesses** (`packages/core/src/categorize.ts`, Dec 2026) go in a fixed order and record where they came from
  (`category_source`): the user's rules (`rule`); then an inflow to an on-budget checking, savings or cash account
  goes to Ready to Assign (`inflow`); then the payee's default (`history`), YNAB's rule: the default starts as the
  payee's first categorized row and moves only when 2 of its 3 most recent rows agree on a different category, so one
  odd purchase doesn't move it. Only reviewed rows count (approved, or categorized by hand), never split rows,
  transfers, starting balances or inflows to cash accounts. The add row's guess uses the same default. A guess always
  waits in To review. One categorized row is enough to start a default, and picking a category or approving a row
  refreshes the guesses on that payee's other rows waiting for review (the server runs `reguessPayees` two seconds after the last one,
  so a bulk categorize or a quick run of picks never trips the version checks of the rows it's about to send).
  One payee can be billed for two things (rent and a storage unit, say). When a payee's rows have more than one category,
  they vote (`category-vote.ts`):

  **The vote.** Each row votes for its category with how much it is like the new one: near the amount, on the same
  account, in the same direction. The guess to start from has a head start of a little more than one row just like the
  new one, so only several rows can overrule it. Most votes win. When the starting guess stays, so does its confidence.
  - The guess to start from (`startingCategory`) is the payee's default, unless the rows of the same account and
    direction within 10% of the amount say otherwise: two or more, or one of exactly this amount, whose last three agree.
    With few rows this is the answer; the vote only adds to it.
  - The head start shrinks to a fifth when that category has no row in the new one's direction, so repayments get their
    own category after about five of them.
  - Rows are added up, not averaged, so one odd row can't beat many usual ones that are about as like the new one.
  - The same amount counts fully, and any amount of the same order a little. That lets a card's purchases be told from
    its repayments, and one-off purchases from a subscription.
  - A newer row makes only the rows like itself count less, so a change of category takes over, and a
    quarterly bill isn't forgotten between monthly ones.
  - Another account counts a fifth, not nothing. Otherwise one odd row on a card that is seldom used would decide there.
  - The words and the date aren't read. A branch, a city and a date in the text each looked like a clue of their own, and
    one odd row at a branch beat every usual row elsewhere.

  The vote was compared with the starting guess alone on made-up histories: odd rows at random, several cards, and random
  mixtures of bills and purchases. It tells apart bills 4% apart, repayments from purchases, and a subscription from
  one-off buys, and it gets usual rows wrong no more often. `test/category-vote.test.ts` keeps the limits. Known cost: when
  a payee with varied amounts moves to another category, a few new rows still go to the old one because old rows of
  nearly the same amount outvote the change (under 1 row in 100). The add row's guess has no amount and uses the default.
  A store that sells all sorts still gets nothing from its past.

  The fourth step is a local guess from similar rows (`similar`, `packages/core/src/similar.ts`, Dec 2026, no LLM; always on, like the look-alike payee check: neither uses a model or sends anything, so they have no switch and aren't listed in Settings → AI. A `similar_guess` or `lookalike_payees` row an older version left in `ai_settings` is ignored):
  multinomial naive Bayes over the user's own training rows (the same rows the payee default counts, the most recent
  50,000) using the description's words, the payee, the account and the sign and size of the amount. It lives in
  memory and is rebuilt from the database when approved rows or accounts change (no migration, cached per database);
  importing unapproved rows doesn't retrain it. It abstains below 30 training rows, below 3 similar rows (rows in
  the winning category sharing a description word or the payee) or below a 0.8 posterior, so a new merchant with
  nothing like it stays uncategorized. Only after this does an LLM (Ask Glen's suggest tools) see a row. It shows as
  Glen's guess (gold ✦) with the reason "like N similar rows you approved"; the count is kept in the event data
  (`similar_count`). `gmoney ai eval --feature categorize` compares it with payee history, with no provider. With `--provider` it tests a
  model's guesses: on made-up rows, or on the person's own with that run's permission, always beside what the similar-rows
  guess does with the same payee left out.

- **Stores that sell everything** (`mixedRow`, `docs/specs/2026-12-28-store-category-guesses`): a charge from a store in
   `retail-stores.ts`, without one of its `oneThing` words (gas, membership, Prime), gets no history or similar-rows guess,
   and isn't sent to a model; rules and imported categories still apply. A payee named after such a store is left out of
   history altogether. A waiting history or similar guess that wouldn't be made now is cleared by the next re-guess,
   except where a rule that only names the payee ended the search on an ordinary row: the past wasn't looked at, so
   nothing says the guess is wrong.
   The store list decides, not how mixed a payee's past is: several purchases of one kind in a row are exactly what goes
   wrong.

- Categories that come with a source (a file's Category column, as in an Empower export) are a per-source setting, asked
   once: map them to gmoney categories or ignore them. They are only ever guesses, ranked after the payee's history and
   before the similar-rows guess, waiting in To review with their own mark; they never approve a row and never replace a
   category the user chose. Changing the map redoes only unapproved, guess-only rows of that source.

- **Categories** are a tree of any depth (built). Reports show a parent's own transactions as an extra line beside its children. Labels that cut across the tree are still planned.
- **Starter category schemes:** four ready-made trees (Simple, Everyday detail, Envelope starter, Needs wants savings;
  `packages/core/src/category-schemes.ts`, original names). Envelope starter seeds a new database. Settings →
  Categories applies one with `applyCategoryScheme`: `replace` on a fresh start (nothing but Ready to Assign in use),
  `add` (only the paths not there yet, any case) once categories are in use; one undoable action either way.
- **Creating a category from a picker:** every category picker offers "+ New category" for typed text that matches no
  path, with an "Under:" step (default: the row's current category; a typed path like "Dining out › Lunch" skips it).
  Top level always stays on that step's list, and a name typed there that no category has is offered as a new
  top-level parent ("Reimbursement › Acme" makes both; so does typing that path when Reimbursement doesn't exist yet).
  The category is created and applied in one action, so one undo takes both back.

## Rules and traps

**Category guesses** (`categorize.ts`, `similar.ts`), in this order: rule, inflow, payee history, imported, similar, and only
then a model's proposal. History follows YNAB: the default changes only when 2 of the payee's 3 most recent categorized rows
agree on another category, and the vote of rows like this one (`category-vote.ts`) can override it (`categoryFor`). `similar` is local (naive Bayes over approved rows, in memory) and abstains under 30 rows, 3 similar rows or
0.8. Each way is its own function in `categorize.ts`, shared with `compare-guesses.ts`, so a change to one reaches both; the
similar limits are only in `SimilarModel.explain`. Check a change with `gmoney ai eval --feature categorize`.

## Decided against

| Idea | Why not |
|---|---|
| Storing every guesser's answer when a row is imported, to compare them later | It would need a table and go stale; asking again is quick and needs none. |
| Guessing a store's charge once its past agrees often enough | A run of one kind of purchase is what spread one category over every charge. |
| The payee scorer (`score.ts`) for categories | It compares what share of each category's rows match, so a category with one or two rows kept beating a well-supported usual one: at a far amount, on a new card, at a branch. Each fix left another way in. |
| Applying a pick from the guess comparison | The category picker already does that; this would be a second way to categorize. |
