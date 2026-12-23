# Closest match: attach an order to a charge that's already decided

An order whose only fitting charge was already approved shows "No match", because gmoney never links a row the user has
decided. It now shows that charge as the closest match and lets the user attach it. The matched charges also say which
account paid.

## What people see

- **Store orders.** Where an order's charge goes, a dashed box: "Closest match · already approved" (only "Closest match"
  when the row isn't approved), the charge's date, account and amount, then **Attach** and **Not this one**. The order
  still counts under No match until attached. On a computer there is no dashed border, the same lines stand in the Card charge cell.
- **Every charge in that list** shows its account between the date and the amount: the name, cut short when there's no
  room, then `••1234`, never cut. No digits when the account has none, or when its name already ends with them.
- **Transactions.** The row gets a small dashed "Order?" mark after its category, on a phone and a computer. Tapping it opens the details.
- **Details.** A dashed box "Possible order · <date>", the order's link, its items with prices, **Attach** and **Not this one**.
- Someone who can only view sees all of it without the two buttons.

## Rules

- **The matcher's rules don't change.** A closest match is exactly what `matchRetail` finds to be the one explanation (`sure`) and today
  throws away because the row is `decided`. Ties are still never shown. Refunds and part charges follow the same path.
- It is stored as a `retail_charges` row with a new `state`, `candidate`, holding its items like any other charge, but never a
  proposal. No migration: `state` is free text. Existing data gets its candidates at the next import or sync.
- **A candidate is not a match.** Everything that asks what an order or a row is matched to leaves it out: `chargesOfOrder`,
  `orderMatched`, `store_order`, `order`, `needsPrices`, moving rows, the scorecard. It takes nothing from another order.
- **It is undecided**, so it lives and dies like a suggestion: planned afresh by every run, and released wherever a suggestion is
  (an order import that changes the order, undoing one, a row that goes away or becomes a transfer, a rival accepted). A
  row that becomes undecided turns its candidate into a suggestion at the next run, and the other way round.
- **Attach** is the command `attachOrder { chargeId, version }`. It makes the charge `accepted`. The transaction is not
  written: category, splits, approval, memo and version stay. Refused with a 404 when the charge is no longer
  offered (as `dismissOrderMatch` does), and with a 409 when it changed, the row's amount no longer equals the charge's, or an accepted charge already pays for the same thing (`rivals`).
- Attaching teaches the products the row's category, as approving a suggested match does: only for a purchase that is approved, has a
  category and isn't split. Undo, and "Not this order" later, take that back.
- **Not this one** is the existing `dismissOrderMatch`, which now also takes a candidate. The pair is remembered and never
  offered again; the matcher runs, so the next fit may show.
- Both are one Undo. In history: "attached order 111-…"; finding a candidate writes no history line.

## Interface

- `RetailOrderCharge`: `+ account: string`, `+ accountLast4: string | null`.
- `RetailOrderListing`: `+ closest: { chargeId, version, transactionId, date, amount, approved, account, accountLast4 }[]`, by date.
- `TransactionView`: `+ possible_order: boolean`. `TransactionDetail`: `+ possibleOrder: TransactionOrder | null`, whose `state` is `candidate`.
- History entry `order_accepted`: `+ attached?: true`.

## Not in this

Choosing among several fitting charges, attaching an order to any row by hand, and near amounts.
