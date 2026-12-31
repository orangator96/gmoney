# core: transfers

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- Transfers are paired across accounts by amount and timing, helped by learned patterns; uncertain pairs and possible
   duplicates go to review rather than being merged.
   **Finding the other side** (`FindMatch.dc.html`, Dec 2026): a row still waiting has "Find it", which lists likely
   other sides with reasons and lets the search widen. Only equal and opposite amounts link; a near amount (a wire fee)
   is shown with its difference and can't be linked, unlike the board, because a transfer is a whole transaction on each
   side (see "Loans and mortgages" in `docs/DESIGN.md`; splitting the fee off is in the backlog). The user can also say the other account
   isn't in gmoney yet, the other side is older than its history, or it isn't a transfer.
   **Older than history:** a waiting row dated more than the pairing window before the first row of every account it
   could pair with (a card's payment: bank accounts; a bank's card payment: cards; otherwise any other; starting
   balances don't count) is a transfer with no category and isn't waiting. It is worked out on each read, so older
   history, an undone import or a changed account can't leave it stale, and it still pairs if that history arrives.
   **Payment apps and cash:** the name of an app (Venmo, Zelle) is not evidence of a transfer, as "ATM" isn't: the row
   starts as ordinary spending and the person says which it is. What still counts is the bank's wording ("transfer"), an
   equal and opposite row in another account (a payment app's row is asked about as readily as one worded as a transfer,
   without ever waiting on its own), and a pair the person has linked before. A learned pair never links over a category
   the person gave or approved, nor two rows they unlinked or undid. Turned down: treating the app's name as a transfer, which left money
   paid to people waiting and uncategorized. Rows already waiting are left as they are (they are never marked "before
   history" on their own).
   When gmoney doesn't see a transfer (a bare company name with no transfer wording), the user marks it: the category picker
   ends with "Transfer to/from <account>" for every other open account (`markTransfer`, Dec 2026). It links the
   unlinked row there with the equal and opposite amount, closest in date within the transfer window; without one it
   adds that side by hand (event `transaction.transfer_side_added`, approved, uncleared), and the bank's copy later
   matches it like any hand-entered row, or is asked about as a duplicate when its description doesn't read alike
   (merging keeps the link). A side added before the other account's starting balance was already in that balance,
   so `recomputeStartingBalance` counts it there, and deleting it or moving its date recomputes again. Picking it
   doesn't change the row's approval; one Undo takes it all back. The details panel's "Unlink" undoes a wrong link.

   **A selection.** The bulk "Set category…" picker ends with "Transfer" (`planTransfers` and `linkTransfers`,
   `transfer-plan.ts`). No account is chosen: each row finds its own other side, so accounts and directions can be mixed.
   The bar says how many would link and how many are left before anything is written. A pair needs an equal and opposite
   amount within the transfer window, and each row being the other's one closest match: matches in two accounts, or a
   tie, are left. Also left: a split, a bank change, an open duplicate or other transfer question, a store order (linking
   would drop it), a pair the person took apart or turned down, and an unticked other side whose category they chose or
   that they said is no transfer. A ticked row loses its category, as asked. A missing other side is never added.
   It is one command, all or nothing, because links made one at a time teach transfer patterns between them, which
   would link a later pair before its turn.

## Rules and traps

**Transfers waiting for their other side** (`transfer-wait.ts`, `transfer-search.ts`)
- A payment app's name is not transfer wording (`isPaymentApp`, not in `TRANSFER_PATTERNS`), so such a row never waits
  by itself; it does count toward a pair with a matching row. Nothing links without asking unless `mayAutoLink` says so:
  not over a category the user gave, nor two rows they unlinked or undid.
- `WAITING_STATES` are `awaiting` (gmoney's), `expected` and `before_history` (the user's word, never replaced by anything
  gmoney works out; the one exception is deleting an account, which marks the other side of its linked transfers
  `expected` itself, so that the budget never counts that money as on its way). Test for waiting with `isWaiting` or `WAITING_SQL`, never `= 'awaiting'`.
- `BEFORE_HISTORY` is the rule for "older than history". The automatic case is worked out on each read and never stored
  (the row stays `awaiting`; `TransactionView.transfer_state` says `before_history`). Anything that counts waiting,
  uncategorized or spending has to use it.
- Every place that drops a question or a link puts the row back with `resting` (`transfers.ts`), which keeps what
  the user said. Don't write `awaiting` directly.
- A row that is `before_history` by the user's word gets no category guess. Money sent to a person (Venmo, Zelle) is
  never marked automatically.
- `linkTransfer` takes only equal and opposite amounts. `transferCandidates` also lists near ones; they can't be linked.
