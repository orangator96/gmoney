# core: reconciling

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

A row the person deleted that explains the difference comes with `putBack`, which `restoreTransaction` takes, unless
nothing backs it any more (its import undone, or a pending charge the bank dropped).

## How it works

### Reconciling

One click when gmoney's balance agrees with the bank's. When it doesn't, a helper finds the cause: rows that changed or
disappeared, missing days, duplicates. That needs a per-account history of the bank's reported balances (`bank_balances`; what was
kept starts when it was added, so an older break can't be dated).

### Unlocking

A reconciled row's details have **Unlock** (`unlockTransaction`), one row at a time. The row becomes cleared, never
uncleared: every total counts cleared and reconciled alike, so no figure moves and Reconcile locks it again. Only that
side of a transfer is unlocked. A starting balance can't be (gmoney works its amount out), nor a row with a bank change
waiting. Undoing an unlock is refused once the date, amount or account has changed, so nothing is locked unseen. Signed-in
members only: no API token, MCP tool or fix.

### Checking against a statement

For a paper or PDF statement: its ending date and balance are typed, and `statementCheck` (`reconcile.ts`) says whether
the account adds up to it (`docs/specs/2026-12-24-statement-check`). It totals the posted rows through the date, the
starting balance included. If all of them don't match, it tries without the uncleared ones and lists those. Pending and
removed rows never count. A date before the starting balance (or before the first row, with none) is `too_early`, not
off. Investments are refused. The balance is in the ledger's sign, so money owed is below zero.

A statement also locks (`docs/specs/2026-12-30-reconcile-statement`). With a `bank_balance`, locking and adjusting are allowed
only if `bankCheck` would agree afterwards (`agreesAfter`), so an older month locks without touching what the bank says.
An adjustment is never allowed while the account agrees (it could only "still agree" by switching between the two totals
`bankCheck` accepts, locking a false row), nor dated after the bank's balance. A lock of ticked rows may switch totals:
the person says those rows are on the statement. Each uncleared row
through the date is ticked or not; `reconcileStatement` locks the cleared rows and the ticked ones in one action.
`adjustToStatement` adds an ordinary cleared row, "Balance adjustment", for the difference and locks nothing. Both take
the ticked rows with their versions and work the total out again, so a stale screen or a second tab is refused.

### Look-alike rows

`findDuplicates` (`duplicates.ts`) lists pairs in one account with the same amount, at most 3 days apart, for an
assistant to judge (`docs/specs/2026-12-29-assistant-fixes`). Deleted rows, starting balances and pairs a person chose
to keep apart (a rejected duplicate question) are left out. Each side carries the other side of its transfer and what
brought it. `sameImport` means one import listed both, which usually means two real purchases. A record keeps only the
import that created it, so the last import of its source that reported it (from `last_seen_at`) counts too: imports
between those two that also listed it aren't known. When that last import was undone, or was a rereading after a
corrected import setting (`reapplyRecords`), only the creating import counts: neither lists anything, and no earlier
import is used instead.

### Fixes an assistant suggests (`fixes.ts`, `docs/specs/2026-12-29-assistant-fixes`, `2026-12-31-assistant-suggestions`)

Six proposal kinds: `duplicate` (transaction_id is the row to remove, other_transaction_id the one that stays), `cleared`
(`parts.to` of `uncleared` takes the mark off; without it, it marks), `add` (no row; `name` is the payee), `delete`, `link`
and `unlink` (both rows in transaction_id and other_transaction_id). `parts` is `{ rows: [{ id, date, amount, peer }], add?,
to? }`: what the assistant saw, the removed or cleared row first, then the one that stays, then other sides. Suggesting
writes nothing on a transaction. Applying (`runFix`) runs the user's own commands (`mergeTransactions`,
`deleteTransactions`, `setCleared`, `addTransaction`, `linkTransfer`, `unlinkTransfer`), so their refusals and undo hold.
`applyFixes` is all or nothing and checks each touched account's posted total against what the person was shown.
`applySuggestions` ([suggestions.md](suggestions.md)) runs the same `runFix`, item by item.

- A row that an open `duplicate` or `delete` would remove takes no other fix, and otherwise a row has at most one open fix
  of each kind (`inAnotherFix`). Why: removing the row and changing it can't both be meant.
- `delete` refuses only what deleting by hand refuses (reconciled rows, starting balances), so a pending charge can go.
- The Reconcile panel has words for `duplicate`, `add` and marking cleared only, so `fixesFor` and `fixCounts` leave the
  other kinds out until the one screen for suggestions is built.
- A fix is left out of To review (`NOT_FIX_SQL`), `settleProposals` never closes one and `acceptProposal` refuses it.
- A command's refusal is found by running it and rolling back. `ledger.transaction(…, { dryRun: true })` throws inside
  another transaction, so suggestions do their dry runs (`fixRefusal`) before the command that writes them.
- `deleteTransactions` deletes what it can: any `refused` entry refuses the whole fix, or half a pair would be left.

## Why it's built this way

- A statement check only reads. The question is whether it adds up, and it works for accounts with no bank balance.
- It tries two totals because rows typed by hand start uncleared (a hand-kept account would never match on cleared rows
  alone), while a check the bank hasn't seen yet mustn't spoil a match.
- Locking from a statement has its own command, so `reconcile` keeps its bank guard.
- Uncleared rows are ticked one by one: with an outstanding payment and a real difference together, an all-or-nothing
  choice would make the adjustment wrong by the payment, and then lock it.
- Adding the adjustment and reconciling are two presses, so the row can be edited before it is locked. It gets no
  guessed category.

## Decided against

| Idea | Why not |
|---|---|
| Loosen `reconcile` to take a typed balance | It refuses any total but the bank's, and that guard stays. |
| Add the adjustment and lock in one press | The row couldn't be checked or edited first. |
| Allow rows a few days either side of the date | It could call a wrong total right. |
| Unlock a selection, or a starting balance | The lock is there to make a change deliberate; Undo already takes back a whole Reconcile just after it. |
| A confirmation before unlocking | It is one row, and Undo locks it again. |

## Rules and traps

**Reconciling** (`reconcile.ts`, `docs/specs/2026-12-23-reconcile`)
- `bankCheck` is the one rule for "agrees with the bank". `listAccounts` returns it as `bank_check`; screens and tools
  read that rather than comparing `bank_balance` with a sum of their own.
- A row holds one `needs_review` reason, so a bank change to a reconciled row replaces `split_mismatch`. `resolveConflict`
  checks the splits again, whichever the answer.
- The `reconcile` command takes the total the user was shown and refuses when the rows no longer add up to it.
- `useBankAmount` folds a hand-typed row into a bank row. The hand row goes; the bank's record and fields don't change.
  It refuses a row the bank's starting balance counted (`inStartingBalance`: typed before it was worked out, by event
  order, and dated no later than it reached); `reconcileReport` still shows the pair, with `canMerge: false`. Deleting such a row
  doesn't move the starting balance, so a screen offering it says the total changes by the row's amount.
- A reconciled row counts as one a person kept when a bank or file import is undone.
- Undoing the typing of a row that a plain `mergeTransactions` kept still works, and leaves neither copy. After an applied
  fix that undo is refused (`releaseFixes` leaves accepted fixes).
- A fix stale because "another fix changes the same transactions" depends on which fixes are chosen: ask `fixesFor` again
  with the new `ids` when a tick changes.
