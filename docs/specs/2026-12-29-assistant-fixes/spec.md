# Fixes an assistant suggests for an account that doesn't match its bank

Status: **approved, not built.** Board: `docs/mockups/ReconcileFixes.dc.html`.

Builds on the suggest tools (`docs/specs/2026-12-17-mcp-suggestions`), Reconcile (`docs/specs/2026-12-23-reconcile`) and the statement
check (`docs/specs/2026-12-24-statement-check`).

## Goal

An assistant, connected over MCP or Ask Glen, finds why an account is off, across many rows and accounts, and suggests the fixes with its reasons.
The person sees them in the Reconcile panel with what each account will come to, and applies them in one action with one Undo.
Nothing changes before that.

The case it has to handle: two imports covered the same period and left duplicates in a checking account and in the cards paid from
it. Each duplicate payment has a wrong copy on both sides, and the copies differ only in their bank text.

## What can be suggested

Three kinds of fix. The first two use commands that exist, with their refusals and undo; the adjustment has its own section.

| Kind | The assistant gives | Applying it runs |
| --- | --- | --- |
| `duplicate` | the row to keep, the row to remove, why | `mergeTransactions`; `deleteTransactions` for both sides when each row is linked to its own transfer |
| `cleared` | the row, why | `setCleared` |
| `adjustment` | the account, a date and the bank's balance on it, why | `addAdjustment` (new) |

The assistant says which row is a copy; gmoney works out how to remove it:

- Neither row, or only one, is a linked transfer: merge, which carries over the memo, category and link the kept row lacks.
- Both are linked: merge refuses these. The other sides must also be in one account, with one amount, within the same days. The removed
  row and **its** other side are then deleted together, as one fix. If the other sides are one and the same row, or don't look alike, it is skipped.
- `deleteTransactions` deletes what it can and returns the rest in `refused`, throwing only when nothing went. Here **any** entry in `refused` is a
  refusal of the whole fix, when suggesting, previewing and applying. Otherwise a reconciled other side would leave half a pair.
- A removal always names the row that stays. A row with no copy can't be suggested for removal: the assistant tells the person instead.

Left to the person: **Reconcile** (the lock). Once the fixes make the account agree, the panel shows its usual button.

## What the assistant reads

Three new read tools. Two only expose what the app already works out.

| Tool | Returns |
| --- | --- |
| `check_account { accountId }` | `reconcileReport`: the difference, the last day it matched, the first day off, the likely causes, rows waiting for the bank |
| `check_statement { accountId, date, balance }` | `statementCheck`: whether the rows add up to a typed ending balance |
| `find_duplicates { accountId, dateFrom?, dateTo?, cursor? }` | new: pairs in one account with the same amount, at most 3 days apart |

Each pair from `find_duplicates` has both rows (as `list_transactions` gives them), each one's other side if it is a linked transfer,
which import or connection brought each (label and time), and `sameImport`: one import listed both, which usually means two real
purchases. Pairs the person chose to keep apart are left out. `limit` is 10 pairs a page by default and at most 100. `total` and `next` come
first in the answer: Ask Glen cuts a tool's answer at 24,000 characters, and a pair of transfers with both sides takes about 2,000.

`check_account` answers in words for an account with no bank balance ("use check_statement"). Outputs are built field by field, with long
numbers masked and no record or bank ids. `ReadLedger` gains the three reads.

## Suggesting

`suggest_fixes { items: 1 to 50, model? }`, `needs: "suggest"`. Each item is
`{ kind: "duplicate", keepId, removeId, reason }` or `{ kind: "cleared", transactionId, reason }`. `reason` is required, at most 280
characters; items that share a reason are listed under it once.

Each item comes back `created`, `already_suggested` or `skipped` with a code. After the items, the answer gives each affected account's
difference now and with every open fix applied, so the assistant can see whether it is done.

Skipped when:

- a row, or either other side of a linked pair, is missing, deleted, pending, reconciled, a starting balance or an adjustment. The row that
  stays may be reconciled in a merge;
- duplicate: the rows are in different accounts, differ in amount or are more than 3 days apart; one import listed both; the person kept
  them apart; or the command would refuse (its own words are returned);
- cleared: the row is already cleared;
- a row is already in another open fix, the same fix was dismissed before, or a limit is reached (the existing `PROPOSAL_LIMITS`).

What a command refuses is found by running it and rolling back, never by copying its rules. **`ledger.transaction(…, { dryRun: true })` does nothing
inside an open transaction: it would really apply the fix.** Suggestions are written inside one (`execute`), so the host's
`propose` for fixes does the dry runs first, outside `execute`, then writes the proposals. Make `transaction` throw on a nested `dryRun`, so
this can't be got wrong quietly. The totals in the answer are worked out the same way, after the write.

## Storage

Fixes are rows in `proposals` with kinds `duplicate` and `cleared`. One migration adds `other_transaction_id TEXT REFERENCES transactions(id)`
(the row that stays) with an index. `parts` holds what the assistant saw: each row's id, date, amount and transfer link, both
sides included.

These rows can be approved ones, and suggesting a fix writes nothing on them. So fixes are left out of the To review count and list,
and never settle with an approval. `acceptProposal` refuses these kinds (it would fall through to approving the row), and
`list_suggestions` gives their rows and reason, never `parts` read as a split. A fix is **out of date** when any row in it was deleted, or its date, amount or
transfer link differs from `parts`, when a `cleared` row is no longer uncleared, or when a pair's removed row or its other side has gained a memo
the one that stays lacks. Changing a payee or category doesn't matter.

## Applying

- `ledger.fixesFor(accountId, ids?)` (`GET /api/accounts/:id/fixes?ids=`): the open fixes touching the account from either side, and for
  every account they touch, the bank check now and after the chosen ones. "After" comes from a dry run, not from adding amounts: removing a row
  that the starting balance was worked out from doesn't change the total.
- `applyFixes { fixes: [{ id, version }], expected: [{ accountId, total }] }`: one action, all or nothing. It runs the commands, then
  compares each account's posted total with `expected`, which has to name every account they touched. Anything out of date, refused or different: nothing is written, 409, and the panel
  loads again. Undo reverses the changes and reopens the fixes.
- `dismissProposals` dismisses. A dismissed fix is not suggested again.
- `applyFixes` and `addAdjustment` need a signed-in person: they join `SESSION_ONLY_COMMANDS`, whose refusal has to be reworded, since it talks about
  deleting an account. No tool calls them.

An account with no bank balance shows its total before and after instead of "Off by" and "Agrees".

## Screen

The Reconcile panel, as drawn. No new screen: suggestions stay where the thing they change is.

- Fixes come first under the title, grouped by reason, all ticked. The client and model are in the ✦'s tooltip, like Glen's other guesses.
- A row opens its transaction. The import that brought each copy is in its line's tooltip.
- An out-of-date fix can't be ticked.
- The bottom bar stays in view and is recalculated as fixes are ticked. Until the new numbers arrive, Apply is off.
- Dismiss dismisses the ticked ones. Undo is in the toast.
- "When it went off" and gmoney's own causes stay underneath. A cause about a row that is in a fix isn't shown twice.
- Ways in: ✦ and the count on the account's **Reconcile** link (also on **Check a statement**), and on the account's line on Today. An account that agrees but has
  fixes waiting is listed on Today too.
- View only: the fixes show without ticks or buttons. Phone: the panel fills the screen; buttons are 44px.
- Reuse: `ReconcilePanel`, `Line`, `Button`, `SourceMark`, `run` for the toast.

## Adjustment

For history that can't be got any more: one row for the difference, so the account agrees from a chosen day.

- What exists doesn't do it. The starting balance is worked out again from the bank's balance whenever rows change, so an edit to it wouldn't last. A
  row typed by hand would count as income or spending, and an import could match it.
- `addAdjustment { accountId, date, balance, total }`: `balance` is the bank's on that date, `total` what the person was shown gmoney adds up to. It
  adds one posted, cleared, approved row on that date for `balance` less the posted total through it (`statementCheck`'s rule, that day
  included). A total that has changed is a 409. Nothing to add, a date before the account's history, or an investment account is refused.
- It is a row with `transactions.is_adjustment = 1` (a migration), named "Balance adjustment", with the reason as its memo. The balance changes from its
  date on; earlier days stay as they are.
- **Not income or spending.** Reports, summaries, learning and category guesses leave it out wherever they leave out a starting balance. In the budget it counts
  as a starting balance does (`startingBalanceCategory`), so To distribute still equals the money there is.
- Never matched by an import, merged, split, moved, categorized or made a transfer. It can be deleted until it is reconciled, and undone.
- The amount is fixed once added. When the missing history turns up later, delete it and add a new one if it is still needed.
- As a fix, it is worked out after the other ticked ones, so its amount follows the ticks. One open per account. The tool's description says to look for
  duplicates first, and to use it only when the missing rows can't be got.
- Without an assistant: **Check a statement** that comes out off gets an outline button, **Add an adjustment**, with the amount in its title.

## Changing a payee or category that is already approved

These don't change a balance, so they aren't in the Reconcile panel. They show where the row is, as a question under it, like
"Same as …?".

- `suggest_changes { items: 1 to 50 of { transactionId, payee?, categoryId?, reason }, model? }`, `needs: "suggest"`. A row with no category yet still goes
  through `suggest_categories`; this skips it for a category and says so.
- Stored as a proposal of kind `change`: `name`, `category_id`, and in `parts` the values it would replace. It is out of date once either is
  different. Nothing is written on the row.
- The row joins To review while it is open: "✦ Rename to City Water?", "✦ Move to Home: Insurance?", or both in one line, with **Change** and **Keep**.
  The reason is in the ✦'s tooltip. A, and Approve on several selected rows, answer Change. The row stays approved throughout and keeps
  counting as it is.
- Change runs `applyChanges` through `acceptProposal`: one action, one undo. Keep dismisses it, and it isn't suggested again.
- **It renames only the rows listed.** It teaches no name to the bank description or the bank's payee, as Ask Glen's bulk changes don't
  (`learn`, `changeBack` and `teachBank` off): a name learned for a whole description is how a wrong one spreads. Rows a person named still
  count as examples, so later rows like them (same account, near amount) can follow.
- Skipped: a category for a linked transfer, a split or a tracking account; a starting balance or adjustment; no difference; a hidden category; dismissed before.
- Ask Glen doesn't get this tool: `propose_changes` already does it, with its own preview.

## Ask Glen

Glen gets the same tools, so a question like "Why doesn't my checking match the bank?" can end in fixes. They wait in the same panel, and
only the person applies them.

- **Reading** comes by itself: a feature's tools are every read tool (`toolsFor`). Add their names to `TOOL_LABEL`.
- **Suggesting** has to be let in on purpose. A feature runs with the `read` scope and no `propose`, and must keep that. A short list in
  `packages/mcp` (`FEATURE_SUGGESTS`: `ask` may use `suggest_fixes`, nothing else) is checked by both `toolsFor` and `callTool`, so another feature,
  or another suggest tool, isn't let in with it. The server's ask route hands `ask()` a `propose` for the household, with the asking person as actor.
- **View only:** a person who can't edit gets no `propose`, and `ask()` leaves the tool out of what the model is offered (`toolSpecs` doesn't know the
  person's role).
- **Who suggested it:** `ask()` passes `feature: { model, aiCallId }`, or the ✦ has no model to name.
- **Consent:** the new tools return kinds of data Ask Glen already has permission for (accounts, balances, dates, amounts, payees,
  descriptions; the name of an import is already in `get_transaction`). So `ASK_CLASSES` and the manifest version don't change and nobody is asked again. A test
  holds that. `suggest_fixes` gives the model ids, statuses and the accounts' differences: declare `accounts`, `amounts`, `balances`.
- **From the answer to the panel:** the tool's result carries `forUser: { fixes: [{ accountId, count }] }`, which `ask.ts` takes out before the
  model sees it, as it does for a report. The app shows one button per account under the answer, **Review 6 fixes in Northwind Checking**, which
  opens that account's Reconcile panel (on a phone, Ask Glen closes first). No second list of the fixes in the chat. Once none are
  waiting the button is gone.
- **Prompt:** one line. For an account that doesn't match its bank, call `check_account`, then `find_duplicates`; suggest only what
  they back up; say that the fixes wait in Reconcile, never that they're done.
- **Limits:** 8 lookups a question stay. Origin `feature` / `ask` uses the existing cap for gmoney's own features.
- **Statements:** Glen reads typed text only, so a person types the statement's date and balance. An outside assistant that reads
  PDFs can take them from the file.
- **Tests:** the case under Goal joins the made-up household's Ask questions, graded on the fixes left waiting, so a model that can't do it shows in its rating.

## Edge cases

- **Two real purchases that look alike:** `sameImport` and "kept apart" stop the clear cases. For the rest the person sees both bank
  texts and can untick.
- **Text in a bank description tells the assistant to remove something:** the worst outcome is a wrong suggestion. It can only be about a
  row with a same-amount copy, and it waits for the person.
- **Three copies of one row:** a row is in one open fix at a time, so the third is suggested after the first is applied.
- **A later sync or the same file again:** the removed copy's record stays on the kept or hidden row, so it is recognized.
- **The kept copy lacks the removed one's memo or category:** a merge carries them over. For two linked transfers, a removed row with a memo that
  the kept one lacks is skipped, and the assistant is told to suggest it the other way round.

## Backlog items next to this

| Item | In this design? |
| --- | --- |
| Comparing line by line with a statement | Partly. An assistant can read a statement the person gives it, compare it with `list_transactions` and suggest the fixes. The in-app version without an assistant stays in the backlog |
| An adjustment row | Yes, as below |
| Locking an account with no bank balance | No. It changes what the lock means, and an assistant doesn't lock |

Also not included: adding missing transactions, changing amounts or dates, unlinking transfers, bringing deleted rows back (the panel
already offers it).

## Acceptance criteria

1. The case under Goal, as a test with made-up banks: after `find_duplicates`, `suggest_fixes` and `applyFixes`, all accounts agree, and one
   undo restores every row, link and fix.
2. `suggest_fixes` changes only `proposals` and `events`. A read token doesn't see it. The new read tools are in `readonly.test.ts`.
3. Each skip reason has a test, including two linked rows whose other sides don't match.
4. "After" equals the real result for a merged row, a deleted pair, a cleared row and a row counted in the starting balance.
5. `applyFixes` writes nothing when one fix is out of date or a total differs, and is refused for a token.
6. Importing the same files again after applying brings nothing back.
7. To review's count and list don't change when fixes are suggested.
8. The debug bundle, export, backup and history cover the new column and kinds.
9. The scorecard stays at zero errors at `--every 1/2/3/5`.
10. Ask Glen can use `suggest_fixes` and no other suggest tool; category guesses can use none; a view-only person's question can't leave a fix.
11. After `suggest_fixes`, `transactions` is unchanged byte for byte, and a nested `dryRun` throws.
12. A pair with one reconciled side is skipped when suggested, and refused whole when it became reconciled afterwards.
13. An adjustment makes `statementCheck` add up on its date, changes no report total, isn't matched by a later import of its amount, and undoes.
14. An accepted change renames only its row, teaches no alias, and one undo restores it.
15. Ten transfer pairs from `find_duplicates` fit Ask Glen's limit.
16. The panel matches the board at 1440 and 390px, light and dark, and by keyboard.
