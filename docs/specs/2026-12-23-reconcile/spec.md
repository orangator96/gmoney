# Reconcile

Board: [docs/mockups/Reconcile.dc.html](../../mockups/Reconcile.dc.html). Design: `docs/DESIGN.md` ("Reconciling").

## Balance history (first pull request)

"When it went off" needs the balance the bank reported on each day; only the latest is kept today.

New table `bank_balances`: `id`, `account_id`, `date` (the balance's own date, or none), `balance` (cents, ledger sign),
`reported_at`, `batch_id`. Append-only: one row for each time a balance is reported, nothing updated. A day's balance is
the one in the latest report that stands (not from an undone import); "first observed" is the earliest standing report of
that balance. About one row per account for each sync.

- The importer records one wherever it sets `accounts.bank_balance` (sync and file import), so a balance a file's
  settings make it skip is not recorded either.
- It is the bank's record: never edited, and not part of undo.
- Undoing a bank or file import puts `accounts.bank_balance` back to the latest report that still stands, or none.
- A balance with no date is recorded too, so undo knows it; readers of the history skip it.
- The migration seeds one row per account from `accounts.bank_balance`, with no batch (so it always
  stands) and the oldest `reported_at`. There is no other history.
- Deleting an account deletes its rows with `deleteRow`, so undoing the deletion brings them back.
- Export includes them; the debug bundle scrubs `balance` as an amount and `date` as a date.

## What agrees

One function in core decides it, and `listAccounts` returns the answer, so the sidebar, Today, the assistant tools and
Reconcile can't disagree. For an account with a bank balance B dated D (not investments):

- **cleared total** through a date: rows that are posted and not uncleared, up to that date.
- The account **agrees** if the cleared total through D equals B (the matched date is D), or else if the cleared total
  of all such rows does (the matched date is the latest of them).
- Otherwise it is **off**, by (posted total − B). If the posted total equals B and only the cleared total doesn't, the
  answer is "these rows entered by hand are in the bank's total": mark them cleared, then reconcile.
- Rows still uncleared when it agrees are listed as waiting for the bank and left alone.

## Reconciling

The existing `reconcile` command (cleared, posted rows through a date become `reconciled`) gains a `balance` field. The
date is the matched date above, so the rows it locks are the ones whose total was compared, and it is refused when the
cleared total through that date is no longer that number, or isn't the bank's balance.

A reconciled row keeps today's locks: amount, date and cleared can't change, it can't be deleted, and a bank change to
amount or date waits as a question. Payee, category, splits and memo stay editable.

Undo is the ordinary one (one action, Ctrl+Z or the toast). It puts the rows back to cleared. Undoing a file import
must treat a reconciled row as one a person kept.

## When it went off

A pure read in core (`reconcile.ts`). A stored balance b dated d **agrees** when gmoney's posted total matches it
through d or through d−1, leaving out rows that first appeared after `observed_at` (a bank's balance is often struck
before the day's last rows post). The panel shows the last agreeing date and the first date of the unbroken run of
disagreeing ones; the suspects are the rows dated between them. With no agreeing balance it says the history starts too
late, and every unreconciled row is a suspect.

## Likely causes

With x = posted total − B, checked in this order, suspects first. Nothing is changed by looking.

1. A row of exactly x that has a look-alike (same amount within 3 days): **here twice**. Action: show the two.
2. A row entered by hand that no bank row has matched, beside a bank row of a close amount (within 5 days; two
   swapped digits is one sign): **typed differently**. Action: use the bank's amount.
   Without swapped digits the two must also share a word of the name. A hand row left uncleared leaves no gap (the cleared total already agrees), so there it is offered next to "waiting
   for the bank"; marked cleared, the account is off by the whole hand amount, so it is a cause when x is that amount.
3. Pending rows adding up to −x: **the bank is counting pending charges**. Nothing to do.
4. A bank change waiting on a reconciled row, or a hidden or merged row of amount −x: **changed or removed**.
5. A row of x/2: **sign the wrong way round**. A row of x alone: **exactly the size**.
6. Otherwise: a transaction of exactly −x looks to be missing.

The difference can include rows only waiting for the bank: when nothing explains x, the same checks run again on the
cleared total less B, without those rows.

The panel lists what was checked and found nothing, and says nothing about what isn't built.

A hand row typed before the account's first import is different: the starting balance was worked out with it, and
whether the bank's balance then already held the purchase can't be known. Moving a starting balance on a guess is worse
than not offering the button, so the pair is still shown ("compare the two"), the command refuses it, and the user
deletes or keeps the typed row.

**Use the bank's amount** is a new command: the hand row is merged into the bank row, which takes the user's payee,
category, splits and memo where it has none of its own. It is one undoable action, refuses a reconciled row on either
side, and leaves the bank's record and imported fields alone.

## Later, not in these pull requests

In `BACKLOG.md`: comparing line by line with a statement file, the adjustment (the board promises a list under Reports
and an offer to swap it for the real fix, neither of which exists), and accounts with no bank balance.
