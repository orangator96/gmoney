# Tracking-only accounts stay out of categories and review

## Goal

Rows in a tracking-only account (investments, loans, anything marked "Tracking only (net worth)") never ask for a category, never
count as income or spending, and don't fill To review. They still count toward the account's balance.

## What happens today

Checked against `main` with a made-up connection:

- `accounts.on_budget` decides only the sidebar group, the starting balance's category and the inflow guess. Lists, counts,
  totals and every other guess ignore it, so a tracking row waits in To review and Uncategorized like any other.
- `ensureSourceAccount` never sets `on_budget`, so **every account a connection creates starts on budget**, investment accounts
  included. File import and "Add account" get this right.
- Its guess at the type falls back to checking, and looks for "sav" first: "Individual TOD" becomes checking and "Retirement
  Savings Plan" savings. Money into those is guessed as Ready to Assign, which is how dividends show up as income.
- Switching the account to tracking only afterwards leaves those guesses on its waiting rows.

## Decisions

1. **The account's setting decides, when a row is read.** Nothing is written to the rows: `approved`, categories and splits stay
   stored as they are. So there is no migration, the rows already waiting leave the queue as soon as their account is tracking only, none
   becomes approved history, and switching back brings everything back.
2. **No routine review.** A tracking row is in To review only when it needs a decision: a possible duplicate, a suggested
   transfer, a bank change to an approved row, or `needs_review`. Being unapproved isn't enough. New rows are still seen in the account's own list.
3. **No category.** The category and split commands refuse a tracking row, and no guess is made for one. A category stored
   from before isn't shown, counted or learned from.
4. **Transfers are unchanged.** Money between a normal and a tracking account pairs as it does today, by itself, by suggestion or with "mark
   as transfer", and a linked pair is neither income nor spending. A tracking row stays a candidate for the other side.
   Whether the normal side of such a transfer takes a category (a mortgage payment or a monthly contribution is money the budget has to
   provide) is for the budget engine to settle.
5. **Same rule for every tracking-only account**, whatever its type. An investment account someone puts on budget behaves as a normal one.
6. **Totals leave tracking rows out unless the query names the account.** Asking about a brokerage account by name still gives its
   money in and out, so dividends and interest can get their own view later.

## Core (`packages/core`)

- `txquery.ts`: one exported fragment, `TRACKING` = `t.account_id IN (SELECT id FROM accounts WHERE on_budget = 0)`.
  - `TO_REVIEW` and `APPROVABLE`: `t.approved = 0` becomes `(t.approved = 0 AND NOT TRACKING)`; their other conditions stay.
  - `UNCATEGORIZED`: add `NOT TRACKING`.
  - Status "approved": `t.approved = 1 AND NOT TO_REVIEW`, so an unapproved tracking row isn't listed as approved.
  - Category filter and facet: a stored category or split on a tracking row doesn't match or count. `transfer:<account>` still does.
- `ledger.ts`: the three `unapproved` counts (accounts, `reviewCounts`, `reviewQueue`) skip tracking rows. `TransactionView` and `SelectionRow` gain
  `tracking: boolean`, and `TransactionView` gains `to_review` (the row matches `TO_REVIEW`), so a reader needn't repeat the rule. The stored category stays in the view; readers use `tracking` to leave it out.
- `summary.ts`: leave tracking rows out unless `accountId` or `accountIds` is set. When they're in, group them under no category.
- `categorize.ts`: for a tracking account, `categorize` returns a rule's payee but no category from any source. `trainingFilter` adds
  `a.on_budget = 1`, which covers payee defaults and similar rows. `reguessWaiting` gains `onlyAccountId`.
- `commands.ts`:
  - `categorize` with a category, `split`, and `addTransaction` with a category refuse a tracking row: "Tracking-only accounts don't use
    categories." Clearing a category stays allowed.
  - `updateAccount`: when `on_budget` goes from 0 to 1, run `reguessWaiting({ onlyAccountId })` in the same action, since rows that arrived
    meanwhile have no guess. Going from 1 to 0 writes nothing beyond what it does today.
- `importer.ts`: a bank change to a tracking row's description leaves its stored category alone.
- `categorize` with no category removes a split and clears `split_mismatch`, the way out for a tracking row whose stored split no
  longer adds up. The screens offer it on such a row ("Remove split").
- `bulk-edit.ts`: skip a category change on a tracking row, with the same sentence.
- `proposals.ts`: skip code `tracking_account` for a category or split. An open one goes stale ("the account is tracking only now").
- `ensureSourceAccount`: `on_budget` follows the type through one helper shared with `createAccount` (investment and loan are tracking
  only). Type guess: whole words, investment words before savings (add roth, 403b, 457, 529, retirement, pension, annuity, espp).
  A name that says nothing stays checking. A SimpleFIN name that is ambiguous is corrected in Account details.

Accounts that already exist are not changed: nothing records whether "on budget" was chosen or only the default.

## Screens and assistants

No new screen or wording apart from the refusal above.

- `Transactions.tsx`, `TransactionDetail.tsx`: on a tracking row the category is blank with no picker, split or guess mark, `needsApprove` is
  false unless the bank changed it, and it isn't styled as waiting. Bulk category and split skip tracking rows.
- In a tracking account's own list, hide the Uncategorized tab.
- `AddRow.tsx`: no category field when the account is tracking only, and none sent.
- `AccountDetailsDialog.tsx`: changing the type moves the budget choice to that type's default until the user picks one, as `AddAccountDialog` does.
- `packages/mcp/src/project.ts`: `toReview` follows the new rule, `category` is null on a tracking row, and rows carry `tracking`. The summary tools'
  descriptions say tracking accounts are left out unless named.

## Tests

1. A connection's "Roth IRA" and "Retirement Savings Plan" are created as investment, tracking only; "Everyday Checking" is on budget. (Fails today.)
2. Unapproved rows with an inflow guess, a user category and a split: switching the account to tracking takes all of them out of To review,
   Uncategorized, the category filter, facets and totals, with row versions and `approved` unchanged. Switching back restores every one.
3. A tracking row that is a possible duplicate or suggested transfer is still in To review.
4. A checking outflow and a brokerage inflow still pair, and neither counts in totals.
5. Rows categorized in a tracking account change neither payee defaults nor similar-row guesses.
6. Importing into a tracking account guesses no category, even with a matching rule, a mapped source category or payee history; the rule's payee still applies.
7. Switching to on budget guesses the waiting rows; undoing it restores the account and the rows.
8. The refusals: categorize, split, add with a category, bulk change and proposal.
9. Totals for a named tracking account include its rows; the balance is the same before and after switching.

The scorecard stays at zero errors at `--every 1/2/3/5`.

## Not included

- A view of dividends, interest or contributions, and trades with share counts (the investments phase).
- Hiding source categories that only tracking rows use from Settings → Files from your bank.
- Categories on transfers that leave the budget (the budget engine).
