# core: budgeting (planned)

Planned, not built. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

### Budgeting (planned)

The first part is specified in `docs/specs/2026-12-24-envelopes/`. An older architecture review, `docs/budget-engine-review.md`, was input to it; where they differ, the spec holds.

- **One ledger, two views.** Accounts say where money is and envelopes say what it's for; both are sums over the same rows. Cash always equals To distribute plus what's available in the envelopes.
- **No period in the ledger.** Envelope balances run on and never reset. The period picked on the budget screen (a week to a year, or the last 30 days) is only a window for looking. Plan is the one style that needs one.
- **Envelopes are the category tree.** In each branch the person picks the level that is an envelope. Everything below is grouped into it, at any depth, and levels above only add up. Rows filed above the envelopes have an "other" envelope. To begin with, every top-level category is one.
- **Overspending** stops the envelope at zero and lowers To distribute, which may go negative. The envelope keeps saying how much it is over until money is moved in or the next money is distributed.
- **Credit cards:** each card's payment is an envelope that spending on the card fills and payments empty. Debt is what is owed on the card less that envelope, calculated and never stored. There is no setting for how someone pays.
- **Goals** are a setting on a category: an amount every so often or by a date. One can be filled automatically, which never takes To distribute below zero.
- **Styles:** Envelopes first, filled fully or lightly; then Plan, which budgets income before it arrives and compares; Vibe and None are smaller. No style is forced.

- **Savings buckets:** goals that divide one savings account, for people who don't use envelopes. Not used together with envelopes.
- **A first budget from history:** suggested amounts from past spending.
- **Reports** show overspent and underfunded categories plainly.

## Why it's built this way

| Choice | Why |
|---|---|
| What an envelope is short by is worked out from the rows, never written by a sync (`docs/specs/2026-12-24-envelopes`) | A written correction has to be found and changed again whenever a purchase arrives late, changes or is deleted. Calculated, the same rows give the same answer in any order, and imports write no budget rows. |
| Each branch of the category tree has one envelope level, stored as a flag on the categories that are split | One list for categories and budget. Money moves name a category, so changing the level needs no table of who holds what. |
| A card's payment is an envelope, and debt is what's owed less that envelope | One rule covers paying in full, carrying a balance, interest and refunds, with no setting per card and nothing to keep in step. |
| Proposal: a payment seen on only one side is held out of the budget for up to 14 days, until the other side arrives | The bank shows a card payment days before the card does. Counting one side alone would make the money to distribute drop and come back. |

## Decided against

| Idea | Why not |
|---|---|
| Months in the budget's ledger, with rollover rules | Not everyone is paid or plans by the month. A running balance needs no rollover, and a period can still be used for looking. |
| Envelopes as a list of their own, each holding any set of categories | Two lists to set up and keep in step. The category tree already groups spending, and "other" catches what is filed above the level. |
| Goals as a separate kind of envelope | Most are spent from in the end, and something like a yearly tax is both. A goal on a category covers every case. |
| A dialog for distributing money, and a setting for the next payday | Amounts are typed where they are shown, and few people could answer the question. Payday is worked out from past income. |
| A "pays in full" or "carries a balance" setting for each card | The payment envelope makes it unnecessary. |
