# Reconcile an account against a statement

Status: **built.** Board: `docs/mockups/ReconcileStatement.dc.html`, approved.
Continues [the statement check](../2026-12-24-statement-check/spec.md). Design: `packages/core/design/reconciling.md`.

## Goal

Type a statement's date and ending balance. When the account adds up to it, one press locks those transactions. When it
doesn't, gmoney offers an adjustment for the difference, and then the account can be reconciled.
Step 1 is for accounts with no bank balance. Step 2 adds past statements on accounts that have one.
Investment accounts stay as they are.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Locking from a typed balance was decided against. Why now? | The owner asked for it. It is a new command, `reconcileStatement`; `reconcile` and its bank guard don't change. | The old objection was to loosening `reconcile`. |
| Which uncleared rows count? | Each uncleared row through the date has a tick: is it on the statement? gmoney picks the first ticks as the check does today: all, or none if only that adds up. | An outstanding payment and a real difference can occur together. Without ticks the adjustment would then be wrong by the payment, and locked. |
| What is locked? | Posted rows through the date that are cleared or ticked, in one action. A ticked row goes straight from uncleared to reconciled. Unticked rows aren't touched. | One Undo gives every row its earlier mark back. |
| One press for adjustment and lock? | No. Add, see that it adds up, then Reconcile. | The row stays editable until it is locked. |
| What is the adjustment? | An ordinary typed row through `addTransaction`: payee "Balance adjustment", dated the statement's day, cleared, approved, no memo. | The same row an assistant's `add` fix makes. No new kind or column. |
| Its category? | Optional, empty at first, on every on-budget account, cards included. Not shown or accepted for tracking accounts. Empty reads "Uncategorized". | A guess would put an unexplained amount in a report under a made-up reason. |
| Accounts with a bank balance? | Step 2: Reconcile and the adjustment are each allowed only if the account agrees with the bank **afterwards**. | An older month can be locked safely while today's balance still matches. An adjustment that breaks agreement is never offered. |

## Affected files

**Core first** (`packages/core`)
- `src/reconcile.ts`: `statementCheck` takes `notCounted`; `StatementCheck` grows; new `reconcileStatement` and `adjustToStatement`
  (the second takes a `run` function, since this file can't import `commands.ts`).
- `src/types.ts`: two members of `Command`. `src/commands.ts`: two cases that call them.
- `src/ledger.ts`: `statementCheck(accountId, date, balance, notCounted?)`.
- `test/reconcile.test.ts`.

**Server** (`apps/server`): the `statement-check` route in `src/app.ts`; `test/transactions.test.ts`.

**Web** (`apps/web`): `src/api.ts` (type and call), `src/StatementCheck.tsx`, `src/ReconcilePanel.tsx`, `src/transactions/Header.tsx`,
`src/undo.ts` (words for the two commands), `test/screens.test.tsx`.

**Help and docs**: `packages/mcp/src/help.ts` and the files in `tasks.md`. `projectStatement` and the MCP tools don't change:
an assistant can check a statement, never lock.

## Schema and API changes

No migration, event type, event key or stored column.

```ts
// Added to StatementCheck. notCounted now means: uncleared rows through the date left out of `total`.
/** Uncleared rows through the date that `total` includes, newest first. */
counted: ReconcileRow[];
/** How many rows reconciling would lock. */
toLock: number;
/** Whether reconcileStatement would take this answer. Can be true with toLock 0: already reconciled. */
canReconcile: boolean;
/** What would make it add up, when it is off and may be offered. amount is balance less total. */
adjustment: { date: string; amount: number } | null;

// Added to Command
| { type: "reconcileStatement"; accountId: string; date: string; balance: number; counted: { id: string; version: number }[] }
| { type: "adjustToStatement"; accountId: string; date: string; balance: number; amount: number; counted: { id: string; version: number }[]; categoryId?: string | null }
```

**`statementCheck`**
- Without `notCounted`: the two totals are tried as today. If neither matches, it is `off` with every uncleared row in `counted`.
- With it (an empty list too): only cleared rows plus uncleared rows not listed. Ids that aren't uncleared rows of this account through the date
  are ignored.
- `too_early`: both lists empty, `toLock` 0, `canReconcile` false, `adjustment` null.
- Step 1: with a `bank_balance`, `canReconcile` is false and `adjustment` null. Otherwise `canReconcile` is `adds_up`, and `adjustment` is set
  when `off`.

**Both commands** share one check, before any write:
1. Unknown account: `not_found`. Investment, bad date or balance: the refusals of `statementCheck`. `too_early` is refused with
   "This account's history starts after that date."
2. `counted` must be a list without repeats. Each row must be live, posted, uncleared, in this account, dated through `date`, and at
   the given version, else `ConflictError` (409).
3. `total` = posted rows through `date` that aren't uncleared, plus `counted`.
4. Step 1: an account with a `bank_balance` is refused: "This account has a bank balance. Reconcile it with that."

Then:
- `reconcileStatement`: `total` must equal `balance`, else `CommandError` with code `changed` and the words `reconcile` uses. It updates every
  `cleared` row through `date`, and each counted row with `expectedVersion`, to `reconciled` with event `transaction.reconciled`. Returns
  `{ reconciled: n }`.
- `adjustToStatement`: `amount` must be nonzero and equal `balance - total`, else `changed`. It runs `addTransaction` with
  `cleared: "cleared"` and returns that row. The counted rows are not written.

**Route:** `GET /api/accounts/:id/statement-check?date=&balance=&notCounted=id,id`. A missing `notCounted` lets gmoney choose; an empty one means
none left out. Over 200 ids: 400. Roles and tokens as today. The commands go through `/api/commands` and need the member role and a
`write` token, like `reconcile`.

**Step 2** replaces rule 4 and the two step 1 lines. One helper answers "would `bankCheck` agree if these uncleared rows were cleared and,
for an adjustment, this cleared row were added?", by adding their amounts to the figures `bankCheck` reads (`matched_total`,
`matched_to_date` for rows through `bank_balance_date`, `matched_last`, and `posted_balance` for the added row). `canReconcile` is
`adds_up` and that answer; `adjustment` is set when `off` and that answer. The commands ask the same helper and refuse with "This would put
the account off from the bank's balance."
An adjustment is also refused when dated after the bank's balance, or when the row alone would put off an account that
agrees now (it is added before the ticked rows are locked).

## Screen

- **Way in:** the account's link reads **Reconcile** for every account except investments. An investment's link, shown only while
  fixes wait, stays as it is. Without a bank balance the panel is titled "Reconcile" and opens on the two fields.
- **Order:** fields and **Check**, the answer, its button, then the uncleared rows. Once there is an answer, **Check** is `outline`.
- **Adds up:** "Adds up through 11/30/2026." and **Reconcile 14 transactions** (`toLock`; "1 transaction"). The panel stays open, asks again, and
  the toast has Undo.
- **Reconciled** (`adds_up`, `canReconcile`, `toLock` 0): "Reconciled through 11/30/2026.", no button. Glen waves only when the account has no
  `bank_check`, since the panel has a Glen otherwise.
- **Off:** today's line, then **Add an adjustment** (`outline`). It opens a card with "Balance adjustment", the date, the amount, the
  category picker (on budget only), **Add** and **Cancel**. For a card or loan the amount is the ledger's, as on its row.
- **Uncleared rows:** heading "On the statement?", counted and not counted together by date, newest first, each with a tick and opening its
  transaction. A tick asks again. Until that answer arrives, the buttons are off.
- **Editing a field** clears the answer, ticks and card. Adding the adjustment keeps the ticks as they are, by sending `notCounted` from then on.
- **After a refusal** the check is asked again and the card closes.
- **View only:** no ticks and no buttons; the rows still show.
- **Step 2:** the same under **Check a statement** in the panel of an account with a bank balance. If it is off, no adjustment is offered and
  `bank_check.agrees`, one line says "The bank's balance agrees now, so an adjustment would put it off."

## Edge cases

- **Pending rows** never count and are never locked.
- **Date before the starting balance:** too early, no adjustment. On that very day it works. A row typed afterwards never changes
  the starting balance.
- **No starting balance** (a file that gave no balance): the difference may be money from before the first row. The adjustment is still
  offered and can be given Ready to Assign. Setting an opening balance on an existing account is a backlog entry.
- **A row edited, added or cleared between check and press:** a ticked row that changed gives 409; any other change that moves the total gives
  `changed`. Nothing is written. Two tabs can't add the adjustment twice, because the second no longer matches.
- **A change that leaves the total the same** (a payee, a category) doesn't stop it, as with `reconcile`.
- **Later file with rows inside a locked period:** they come in as today, and that statement then reads as off. A row of
  the adjustment's amount within 4 days can be matched to it or asked about, like any typed row. If the adjustment is locked and the date differs, that is
  the usual question about a reconciled row.
- **A later file that brings a first bank balance:** the starting balance is worked out with the adjustment counted, so the total agrees with the
  bank. The account then follows step 2.
- **The real transaction turns up after locking:** Undo, or **Unlock** on a row, is the way back. Otherwise the next statement is
  off by it, and a second adjustment cancels the first.
- **Undo:** undoing the reconcile brings back each row's earlier mark. Undoing the adjustment after the lock is refused until
  the reconcile is undone or the row unlocked.
- **A balance of zero, and money owed:** as in the statement check. The web flips the sign, core doesn't.

## Acceptance criteria

Core (`reconcile.test.ts`), step 1:
1. A hand-kept account with cleared and uncleared rows reconciles in one action; one undo restores each row's earlier mark, and redo locks them again.
2. An unticked row stays uncleared at the same version. Rows after the date, pending rows and other accounts' rows don't change.
3. An outstanding row and a $9.00 difference together: with the row unticked the adjustment is $9.00, not the sum of the two.
4. `adjustToStatement` adds one cleared, approved row on the date; the check then adds up; its date and amount can be edited until it is
   reconciled; undo removes it; undo after the lock is refused.
5. Card: a balance below zero gets the right sign, and a category is accepted. Tracking account: a category is refused, and it works without one.
6. A stale version, a row now cleared, deleted or pending, a changed total, a wrong amount and a repeated id are each refused with nothing written.
7. An investment, an account with a bank balance, a date too early and an unknown account are refused.
8. `reconcile`'s own tests pass unchanged. `statementCheck` still writes nothing.
9. A later import that gives the account its first bank balance leaves it agreeing with the bank.

Core, step 2:
10. A past month locks on an account that agrees today. It is refused when the account is off, or when marking a ticked row cleared would put it off.
11. An adjustment is offered when it also settles the bank's difference, and not when the account agrees or is off by another amount.

Server: 12. `notCounted` missing, empty, with ids and over 200. View only and a read token can check but not run either command.

Web (`screens.test.tsx`):
13. An account with no bank balance shows **Reconcile**, and `/reconcile` is never asked. An investment and a view-only person see no link.
14. Reconcile sends the ticked rows with versions; unticking asks again with `notCounted`; buttons are off meanwhile.
15. The adjustment shows its date and amount before anything is sent, and has no category field on a tracking account.
16. A refused command asks the check again.

By hand: 17. The panel matches the board at 1440 and 390px, light and dark, and by keyboard.

## Out of scope

Unlocking (built separately, one row at a time); a list of past statements; likely causes for a typed balance; comparing line by line with a file;
setting an opening balance on an existing account; a tool that lets an assistant lock.
