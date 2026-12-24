# Check an account against a statement

Continues [Reconcile](../2026-12-23-reconcile/spec.md). Design: `packages/core/design/reconciling.md`.

## Goal

Type a statement's ending date and ending balance, and gmoney says whether the account's transactions up to that date
add up to it. It is for accounts with no bank balance to compare with, and for checking an older month on any account.
It only reads: nothing is saved, locked or changed.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Does a match reconcile (lock) the rows? | No. It gives an answer and has no button after it. | The question is "does it add up". For an account with a bank balance, locking an older month would mean loosening `reconcile`, which refuses any total but the bank's; that guard stays as it is. |
| How does this relate to reconciling hand-kept accounts? | This is the checking half, and works for them now. Locking on a typed balance stays its own backlog entry and still needs a mockup. | `reconcile` already takes a typed balance when the bank gave none, so what is left there is the screen and its wording, not core work. |
| Which rows count? | Posted rows dated through the statement's date, the starting balance included. Pending and removed rows never count. If the total of all of them doesn't match, the total without uncleared rows is tried. | Rows typed by hand start uncleared, so a hand-kept account would never match on cleared rows alone. A typed check the bank hasn't seen yet must not spoil a match either. `reconcileReport` accepts the same two totals for a past day. |
| What sign is typed for a card or loan? | What is owed, as a plain number, as in Add account. A minus means the bank owes the person (an overpaid card). The web flips it; core and the API use the ledger's sign. | That is how statements print it. |
| What shows when it doesn't add up? | "Off by" the difference, and gmoney's total. No causes. | The causes in `reconcileReport` are worked out against the bank's current balance and history, so they don't answer for a typed one. |
| Statement older than the account's history? | Say when the history starts, not "off". | Rows before that are missing by design, so a difference would mean nothing. |
| Investments? | Not offered, and refused by core. | Same as `bankCheck`: the value moves with the market. |

No mockup: this is a section in the existing Reconcile panel, made of parts already there.

## Affected files

**Core first** (`packages/core`)
- `src/reconcile.ts`: new `statementCheck(db, accountId, date, balance)` and type `StatementCheck`.
- `src/ledger.ts`: method `statementCheck(accountId, date, balance)`, beside `reconcileReport`.
- `src/index.ts`: export the type.
- `test/reconcile.test.ts`.

**Server** (`apps/server`): the route in `src/app.ts`; `test/transactions.test.ts`.

**Web** (`apps/web`)
- `src/api.ts`: type `StatementCheck` and `api.statementCheck(accountId, date, balance)`.
- `src/StatementCheck.tsx` (new): the two fields and the answer.
- `src/ReconcilePanel.tsx`: shows it, and works for an account with no `bank_check`. Export `Line` and `Heading` from a small
  shared file (`src/reconcileParts.tsx`) so the two files don't import each other.
- `src/transactions/Header.tsx`: the way in.
- `src/AddAccountDialog.tsx`: export `OWED` for reuse.
- `test/screens.test.tsx`; `test/web-types.test.ts` in the repo's root (one `fits` line).

**Help and docs**: `packages/mcp/src/help.ts`, `README.md`, `packages/core/design/reconciling.md`, `apps/web/CLAUDE.md`,
`apps/server/CLAUDE.md`, `BACKLOG.md`.

## Schema and API changes

No migration, command, event or stored column. `reconcile` and `bankCheck` don't change.

```ts
export interface StatementCheck {
  accountId: string;
  date: string;
  /** What was typed, in the ledger's sign: money owed is below zero. */
  balance: number;
  status: "adds_up" | "off" | "too_early";
  /** The total that was compared: all posted rows through the date or, when only that matches, without uncleared ones. */
  total: number;
  /** total less balance; 0 unless it is off. */
  difference: number;
  /** Uncleared rows through the date, when it adds up only without them. Otherwise empty. */
  notCounted: ReconcileRow[];
  /** The first day the account can answer for, or null with no posted rows. */
  startsOn: string | null;
}
```

How `statementCheck` decides:
1. No such account: `CommandError` `not_found`. An investment, a date that isn't real, or a balance that isn't a safe
   integer: `CommandError` `bad_query`. Reuse `reportDay` (`report.ts`) for the date.
2. `startsOn` is the date of the live starting balance row, else of the oldest live posted row. If it is null or
   later than `date`: `too_early`, with `total` and `difference` 0.
3. Rows: `deleted = 0 AND pending = 0 AND date <= date`. All of them equal the balance: `adds_up`. Else those not `uncleared`
   do: `adds_up`, with the uncleared ones in `notCounted`, newest first. Else `off`, with the total of all of them.

`GET /api/accounts/:id/statement-check?date=2026-11-30&balance=-125000`: balance is whole cents in the ledger's sign. The
route accepts only `^-?\d+$` for it (400 otherwise; `Number("")` is 0, which would be a wrong answer). Every role and a
read token may call it, like `/reconcile`.

## Screen

- **Way in** (`Header.tsx`): where **Reconcile** shows today, an account with no `bank_check` that isn't an investment gets
  **Check a statement** instead. Never both, and hidden from view-only people like the links beside it. Both open the same panel.
- **Account with a bank balance**: at the bottom of the panel, whether it agrees or is off, an outline button **Check a
  statement** opens the section.
- **Account without one**: the panel is titled "Check a statement", shows the section straight away, and never asks for
  `/reconcile` (which would answer 400).
- **Section**: `DateField` "Statement date", a money field "Ending balance" ("Amount owed" for `OWED` types), and the button
  **Check**; Enter does the same. Both start empty. Read them with `parseDay` and `parseMoney`; show `BAD_DATE` or "Enter the
  balance as a number like 1,250.00." under the fields.
- **Answers**, one line each, with money in the sign the person typed:
  - "Adds up through 11/30/2026." Rows in `notCounted` follow under the heading "Not counted, still uncleared", each
    opening its transaction.
  - "Off by $9.00. gmoney adds up to $1,241.00."
  - "This account's history starts 10/01/2026." With `startsOn` null: "No transactions yet."
- No Glen here: the panel already has one when there is a bank balance.

## Edge cases

- **Edited fields**: changing either one clears the answer, so an old answer never sits beside new numbers.
- **Data changes while open** (a sync, an undo): ask again when `account` is a new object, as the panel does for its
  report. Drop an answer that arrives after a newer question.
- **Rows typed before the starting balance's day**: `startsOn` is the starting balance's date, since the total before it
  has no opening amount.
- **No starting balance** (an account begun at zero): history starts at its oldest posted row.
- **A purchase dated differently from the statement** (a file that uses purchase dates, near the closing day): it reads as
  off by that purchase. It isn't guessed at, because allowing nearby days could call a wrong total right.
- **Date after the last row, or in the future**: all posted rows count.
- **A balance of zero** is a real answer, for example a paid-off card. An empty field is not zero.
- **Older month on an account with a bank balance**: the answer doesn't depend on `bank_balance` or on rows being reconciled.

## Acceptance criteria

Core (`reconcile.test.ts`):
- A hand-kept account with uncleared typed rows adds up; rows dated after the statement and pending rows don't count.
- A cleared-only match adds up and lists the uncleared row in `notCounted`.
- A wrong balance is `off`, with `difference` equal to total less balance, for a card (below zero) too.
- An older month adds up on an account whose bank balance is now different.
- A date before the starting balance, or before the first row without one, is `too_early`, also when an older typed row
  exists; on the starting balance's own day it adds up to that balance. No rows gives `startsOn: null`.
- An investment, a bad date, a fraction of a cent and an unknown account are refused.
- A check writes nothing: `latestSeq()` and every row's version are unchanged.

Server (`transactions.test.ts`):
- 200 with the answer; 400 for a missing, empty or non-integer balance and for a bad date; 404 for an unknown account.

Web (`screens.test.tsx`):
- An account with no bank balance shows **Check a statement** and no **Reconcile**, and `/reconcile` is never asked.
- An investment shows neither, and a view-only person sees neither.
- An amount owed typed as 1250.00 on a card is sent as `balance=-125000`, and the answer shows it without a minus.
- An account with a bank balance keeps its Reconcile panel and can open the section in it.
- Editing a field clears the answer. No command is sent.

By hand: the panel at desktop and phone width, for an account with a bank balance and one without, in light and dark.

## Out of scope

Each is its own entry in `BACKLOG.md`:
- An adjustment row for the difference.
- Comparing line by line with a statement file.
- Reconciling (locking) hand-kept accounts on a typed balance; needs a mockup.

Also not here: likely causes for a typed balance, remembering past checks, and a tool for assistants.
