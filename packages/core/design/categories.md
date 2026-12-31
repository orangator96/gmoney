# core: categories and category guesses

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Category guesses** (`packages/core/src/categorize.ts`, Dec 2026) go in a fixed order and record where they came from
  (`category_source`): the user's rules (`rule`); then, for an inflow to an on-budget checking, savings or cash account,
  the steps under "Money coming in" below, which end there; for any other row the payee's default (`history`), YNAB's rule: the default starts as the
  payee's first categorized row and moves only when 2 of its 3 most recent rows agree on a different category, so one
  odd purchase doesn't move it. Only reviewed rows count (approved, or categorized by hand), never split rows,
  transfers, starting balances or inflows to cash accounts. The add row's guess uses the same default. A guess always
  waits in To review. One categorized row is enough to start a default, and picking a category or approving a row
  refreshes the guesses on that payee's other rows waiting for review (the server runs `reguessPayees` two seconds after the last one,
  so a bulk categorize or a quick run of picks never trips the version checks of the rows it's about to send).
  One payee can be billed for two things (rent and a storage unit, say), so amount and account count too (`categoryFor`):
  the payee's rows of the same account and direction within 10% of this amount decide, when there are two or more, or one
  of exactly this amount. Where they disagree with the payee's default, their last three have to agree; otherwise the
  default holds. A small price step stays within the 10%; a bigger one goes to the default until a row is filed. The add
  row's guess has no amount and uses the default. A store that sells all sorts still gets nothing from its past.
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

- **Money coming in** (those inflows): the payee's past income (`incomeHistory`: its reviewed inflows to such accounts
  filed in any income category, by the same 2-of-3 and near-amount rules; source `history`), when it gives a visible
  category other than Ready to Assign; then the file's own category when mapped to such a one (`imported`); then Ready to
  Assign (`inflow`). So a payee with a past in Ready to Assign moves to Salary after two paychecks filed there, a new one
  after one. Inflows filed as spending don't count and don't change this.

- **Income categories** (`docs/specs/2026-12-30-income-categories`): Ready to Assign and everything under it, at any
  depth, is income (`CategoryNode.income`; `incomeIds`, and `INCOME_IDS` in SQL). Nothing is stored: it is the category's
  place in the tree, so creating, moving, merging, undo, export and the pickers need no rules of their own. What is filed
  there is money in whatever its sign, and money in To distribute; it is never an envelope, a group or part of one. Moving
  a category in gives money left in its envelope back to To distribute and drops its goal; a negative one was already
  taken out. Ready to Assign stays the default for deposits and starting balances.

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

A paper check the bank describes only by its number gets no category from the payee "Check" or from similar rows
([payees.md](payees.md), `checkPast`).

## Rules and traps

**One history per refresh.** `reguessWaiting` reads each payee's history once and keeps it for its whole run
(`CategorizeMemo`), as an import does, since the server answers nothing while it works. A write added to that loop that
changes what counts toward a payee's history (approved rows, and rows with a category the person picked) has to empty
`memo.history`. `PayeeNames` sees new payees but not a rename or delete, so neither may happen while one is held.

**Category guesses** (`categorize.ts`, `similar.ts`), in this order: rule, inflow (money into cash, which has its own
past, imported and Ready to Assign steps), payee history, imported, similar, and only then a model's proposal. An outside assistant's suggestion may replace any of these but a rule, and then outranks them: [suggestions.md](suggestions.md). History follows YNAB: the default changes only when 2 of the payee's 3 most recent categorized rows
agree on another category, and rows of a near amount in the same account can override it (`categoryFor`). `similar` is local (naive Bayes over approved rows, in memory) and abstains under 30 rows, 3 similar rows or
0.8. Each way is its own function in `categorize.ts`, shared with `compare-guesses.ts`, so a change to one reaches both; the
similar limits are only in `SimilarModel.explain`. Check a change with `gmoney ai eval --feature categorize`.

- An assistant suggests changes to the tree as a set that the person applies: [suggestions.md](suggestions.md).

## Decided against

| Idea | Why not |
|---|---|
| Storing every guesser's answer when a row is imported, to compare them later | It would need a table and go stale; asking again is quick and needs none. |
| Guessing a store's charge once its past agrees often enough | A run of one kind of purchase is what spread one category over every charge. |
| A "counts as income" setting on any category | A command, a control, and rules for a child that disagrees with its parent, where a place in the tree already says it. |
| Counting what is in an "Income" group as income | That group is found only by its name, and what people already keep there would change their past figures without being asked. |
