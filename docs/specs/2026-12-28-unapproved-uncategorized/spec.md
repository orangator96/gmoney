# Unapproved transactions count as uncategorized

Designed-by: Claude Opus 5.6.

## Goal

Until a transaction is approved, totals treat it as uncategorized. The transaction still shows its guessed or chosen category, and reports,
the budget and Glen say how much is waiting. A category's total then holds only what a person has confirmed.

This replaces "Pending, unapproved and guessed rows count" in [the reports spec](../2026-12-23-reports/spec.md) and "a guessed category
counts" in [the envelopes spec](../2026-12-24-envelopes/spec.md). No schema change, no new command, no new route.

## The rule

| Question | Answer |
|---|---|
| Which rows | Every row with `approved = 0`, also when a person chose the category or split it. Choosing no longer approves, so approving is the one step that confirms. |
| Splits | An unapproved split row counts whole, as one part without a category. |
| Side | The rule for uncategorized money, unchanged: into an account that isn't a card or loan it is money in, otherwise it is money out. So a refund to checking is money in until it is approved, then lowers its category. In minus out never changes on approval. |
| Tracking accounts | Unchanged. They have no categories and need no approval. |
| Pending rows, approved rows the bank changed | Unchanged: only `approved` decides. |
| Possible transfers (`CHOSEN`, `POSSIBLE_TRANSFER`) | Unchanged, on the stored category. This asks whether the row is a transfer, not what it was spent on. Choosing a category still says it isn't one, so the row counts, without a category until approved. A guess still isn't enough. |
| Budget | The same rule, through `walkRows`. |

### Stored or counted category

| Uses the stored category | Uses the counted one (none until approved) |
|---|---|
| The row itself, the Transactions list, its category filter and tabs (Uncategorized means nothing is filled in), review counts, `list_transactions`, learning and guessing, exports, deleting or merging a category | `walkRows`, and so reports, tiles, `spending_summary`, `in_and_out` and the budget; the list behind a report's number (`counted` = `all`, `in`, `out`, `leftOut`) and that list's category facet |

One exception: `counted: "unapproved"` with a category uses the **stored** category. That list is what is waiting for the category.

### The budget

- An unapproved purchase comes out of To distribute, like any uncategorized spending. On a card, To distribute sets the whole amount aside.
  Approving it moves it to its envelope on the transaction's own date, exactly as giving it a category does today.
- So until it is approved, an envelope's Available is higher than it will be, and To distribute is lower by the same money. The waiting line
  on the screen is there for this.
- Money in to a bank account is in To distribute either way.
- Nothing is written when a row is approved. Balances are worked out from the rows, so approving, undoing and the order of approvals can't
  leave anything behind. `keepingEnvelopes` and `keepingMoved` compare the same facts before and after, and need no change.
- A row dated before its envelope counts (`used_from`, `level_since`) and approved afterwards stays with To distribute, like a purchase
  that arrives late. It is never charged twice.
- "Above the envelopes" lists approved rows only. The usual month counts approved rows only.

## What the app says

One phrase everywhere, with no explanation added: **"12 not approved, $340"**. The amount adds sizes without signs, as for possible
transfers, with the exact figure in `title`. Nothing shows at zero.

- **In and out, Money flow:** the existing note, in place of "12 of 64 not approved". Inside a category it is what is waiting for that
  category, by the stored category and only the split parts in it. It opens that list.
- **Tiles:** the same words, small and muted, under the drawing, only where a tile shows categories: a tile of one category, Spending and
  Money flow. It isn't a link of its own, since the tile opens the report. Glen's answer uses the same tile.
- **Budget:** a link under To distribute and Card debt, only while the list shows. It covers rows from the budget's start, or the period's
  first day if that is earlier, through the period's end, since Available runs on from earlier months. It opens the list.
- **Glen and MCP:** `notApproved` in both totals tools. The descriptions tell the model to mention it when it isn't zero.

## Affected files

**`packages/core`** (first)

- `src/report.ts`
  - `walkRows`: an unapproved row that isn't tracking gets one part `{ categoryId: null, amount }`. `ReportRow` gains
    `stored: { categoryId, amount }[]`, the parts as saved.
  - New `waitingFor(db, query): { count, amount }`: walks `{ ...query, counted: "unapproved" }` and adds up the stored parts in the query's
    categories (all of them when none are named). It is the same query as the list it stands for, so the two can't disagree.
  - `MoneyReport.unapproved` changes from `number` to `{ count, amount }`, from `waitingFor` with the report's accounts, days and category.
    With no accounts it is zero (an empty `accountIds` means every account in a query).
  - "All" starts at the first counted row, or the first waiting one for a chosen category, so its note misses none.
- `src/txquery.ts`
  - `somePart` gives an unapproved row as one whole part without a category; its split branches need `t.approved = 1`. A `stored` option
    keeps today's parts, for `counted: "unapproved"`.
  - `transactionWhere(query, omit?, asCounted = !!query.counted)`: `walkRows` passes `true`, so totals filtered by category pick rows by
    the counted one. In that branch "uncategorized" also needs `NOT SETTLED_TRANSFER`, for totals that include transfers.
- `src/ledger.ts` `transactionFacets`: with `counted` other than `unapproved`, categories count approved rows only, and Uncategorized is
  the count of the query with `categoryIds: ["uncategorized"]`.
- `src/summary.ts`: `Summary` gains `unapproved: { count, amount }`. Parts are filtered for "uncategorized" too, or an approved split with
  one empty part would add its other parts.
- `src/budget.ts`: `BudgetView` gains `unapproved: { count, amount, from }`. `loadBudget` needs no change.

**`packages/mcp`**

- `src/tools.ts`: `notApproved: { count, amount, amountText }` in `in_and_out` (was a number) and new in `spending_summary`; both descriptions
  and `shares`. `src/help.ts`: topics `review-and-approve`, `reports` and `budget`.

**`apps/web`** (against the finished core)

- `src/api.ts`: `MoneyReport.unapproved`; `BudgetView.unapproved` and `to`.
- `src/reports/common.tsx`: the text in a small `waitingText`, used by `Notes`, `Tiles.tsx` and `BudgetPage.tsx`.
- `src/reports/Tiles.tsx`, `src/budget/BudgetPage.tsx` (new prop `openList`), `src/App.tsx` (passes `openReportList`). The budget's link
  sends no accounts: unapproved rows never include tracking ones.

`apps/server` passes these through.

## Edge cases

| Case | What happens |
|---|---|
| Everything in a category is waiting | Its report says "Nothing in these dates" and the note still says how much is waiting |
| A guess on a row that looks like a transfer | Left out as today. It has no category in totals, so a category's report no longer counts it as left out |
| A guessed paycheck | Money in as before, under Uncategorized rather than Ready to Assign, and without its payee in Money flow |
| An unapproved row guessed as Ready to Assign on a card | Lowers money out until approved |
| A split whose parts don't add up | Unapproved: whole, uncategorized. Approved: as today, the rest has no category |
| `spending_summary` for "uncategorized" | Includes unapproved rows with a guess, so it equals the Uncategorized group |
| Money moved out of an envelope, then an older purchase approved | The envelope can go negative, red, as when a late purchase arrives |
| Undoing an approval | The row goes back to uncategorized in every total |

## Acceptance criteria

Core tests unless noted.

1. A guessed, a chosen and a split row, all unapproved, count under Uncategorized; approving each moves it to its categories. In minus out
   is the same before and after.
2. An unapproved refund to checking is money in, to a card lowers money out; approved, both lower their category.
3. Every number equals its `counted` list, with approved and unapproved rows mixed ("holds exactly the rows that make it"), and
   `counted: "unapproved"` equals the note's count and amount: whole report, one category, a split partly in it.
4. `summarize` and `moneyReport` agree on such rows, by category and month; also filtered to a category, to "uncategorized", and with
   transfers included.
5. The left-out rows are the same as before this change. Tracking rows are never "not approved".
6. The Transactions list's category filter, tabs and facets give the same answers as before without `counted`; with it, each facet's count
   equals the list it leads to.
7. Budget: an unapproved purchase from a bank account and on a card lowers To distribute and not its envelope. Approved, in either order and
   on a later day, the result equals a ledger where it was approved from the start. One undo restores it.
8. Budget: with an unapproved row, making a group, merging, hiding and stopping change nothing they didn't change before. A row dated before
   a new group and approved after it is charged once, to To distribute.
9. The budget still answers 20,000 rows within its test's limit.
10. MCP tests: both tools give `notApproved`, for a category too, and nothing in the ledger changes.
11. Web tests: the note's text and the list it opens on both reports, inside a category, and on Budget; the tile line only on the tiles
    named above; nothing at zero.
12. By hand, at desktop and phone width with sample data: approve a row from the note's list, go back, and the category has gone up.

## Out of scope

- Showing on each envelope how much is waiting for it.
- A command to unapprove a transaction, built separately. This rule covers it.
- Approving for the user, or changing what the review lists hold.
