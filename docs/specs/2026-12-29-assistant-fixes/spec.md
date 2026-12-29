# Fixes an assistant suggests for an account that doesn't match its bank

Status: **drawn, waiting for the user's approval. Not built.** Board: `docs/mockups/ReconcileFixes.dc.html`.

Builds on the suggest tools (`docs/specs/2026-12-17-mcp-suggestions`), Reconcile (`docs/specs/2026-12-23-reconcile`) and the statement
check (`docs/specs/2026-12-24-statement-check`).

## Goal

An assistant connected over MCP finds why an account is off, across many rows and accounts, and suggests the fixes with its reasons.
The person sees them in the Reconcile panel with what each account will come to, and applies them in one action with one Undo.
Nothing changes before that.

The case it has to handle: two imports covered the same period and left duplicates in a checking account and in the cards paid from
it. Each duplicate payment has a wrong copy on both sides, and the copies differ only in their bank text.

## What can be suggested

Two kinds. Both use commands that exist, with their refusals and undo.

| Kind | The assistant gives | Applying it runs |
| --- | --- | --- |
| `duplicate` | the row to keep, the row to remove, why | `mergeTransactions`; `deleteTransactions` for both sides when each row is linked to its own transfer |
| `cleared` | the row, why | `setCleared` |

The assistant says which row is a copy; gmoney works out how to remove it:

- Neither row, or only one, is a linked transfer: merge, which carries over the memo, category and link the kept row lacks.
- Both are linked: merge refuses these. The other sides must also be in one account, with one amount, within the same days. The removed
  row and **its** other side are then deleted together, as one fix. If the other sides are one and the same row, or don't look alike, it is skipped.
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
purchases. Pairs the person chose to keep apart are left out. At most 100 pairs a page, and the total.

`check_account` answers in words for an account with no bank balance ("use check_statement"). Outputs are built field by field, with long
numbers masked and no record or bank ids.

## Suggesting

`suggest_fixes { items: 1 to 50, model? }`, `needs: "suggest"`. Each item is
`{ kind: "duplicate", keepId, removeId, reason }` or `{ kind: "cleared", transactionId, reason }`. `reason` is required, at most 280
characters; items that share a reason are listed under it once.

Each item comes back `created`, `already_suggested` or `skipped` with a code. After the items, the answer gives each affected account's
difference now and with every open fix applied, so the assistant can see whether it is done.

Skipped when:

- a row is missing, deleted, pending, reconciled or a starting balance;
- duplicate: the rows are in different accounts, differ in amount or are more than 3 days apart; one import listed both; the person kept
  them apart; or the command would refuse (its own words are returned);
- cleared: the row is already cleared;
- a row is already in another open fix, the same fix was dismissed before, or a limit is reached (the existing `PROPOSAL_LIMITS`).

The checks for what a command refuses are made by running it with `ledger.transaction(…, { dryRun: true })`, never by copying its rules.

## Storage

Fixes are rows in `proposals` with kinds `duplicate` and `cleared`. One migration adds `other_transaction_id TEXT REFERENCES transactions(id)`
(the row that stays) with an index. `parts` holds what the assistant saw: each row's id, date, amount and transfer link, both
sides included.

These rows can be approved ones, and suggesting a fix writes nothing on them. So fixes are left out of the To review count and list,
and never settle with an approval. A fix is **out of date** when any row in it was deleted, or its date, amount or
transfer link differs from `parts`. Changing a payee or category doesn't matter.

## Applying

- `ledger.fixesFor(accountId, ids?)` (`GET /api/accounts/:id/fixes?ids=`): the open fixes touching the account from either side, and for
  every account they touch, the bank check now and after the chosen ones. "After" comes from a dry run, not from adding amounts: removing a row
  that the starting balance was worked out from doesn't change the total.
- `applyFixes { fixes: [{ id, version }], expected: [{ accountId, total }] }`: one action, all or nothing. It runs the commands, then
  compares each account's posted total with `expected`. Anything out of date, refused or different: nothing is written, 409, and the panel
  loads again. Undo reverses the changes and reopens the fixes.
- `dismissProposals` dismisses. A dismissed fix is not suggested again.
- Assistants can call none of these: `applyFixes` needs a signed-in person, and a token is refused.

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
| An adjustment row | No. It adds money that no bank reported, so it needs its own decisions first. It can become a third kind later |
| Locking an account with no bank balance | No. It changes what the lock means, and an assistant doesn't lock |

Also not included: adding missing transactions, changing amounts or dates, unlinking transfers, bringing deleted rows back (the panel
already offers it), and in-app Glen suggesting fixes (the same tools allow it later).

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
10. The panel matches the board at 1440 and 390px, light and dark, and by keyboard.
