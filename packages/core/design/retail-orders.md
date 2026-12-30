# core: store orders

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

Spec: `docs/specs/2026-12-16-retail-orders/`. A retailer-neutral orders module (Amazon first) keeps orders, items and card charges in its own tables linked to transactions. Amazon charges per shipment, so the unit matched to a bank row is a charge, not an order: charges are inferred from orders and items (whole order, one shipment, or a subset of items). Whether a store charges in parts is a setting per store: Costco matches only a whole card amount or a listed payment, because some set of a long receipt's items often fits an unrelated charge such as gas. A charge whose item totals are all known can also be filed item by item, since a long receipt rarely belongs to one category. A pasted copy of Amazon's own Transactions page is to be kept apart as evidence that guides those links, not as charges of its own, which would double the ones already inferred. A matched charge suggests a split by item, scaled to the cent, with categories remembered per product. The suggestion is a proposal, like an assistant's, so review, approval and undo work the same way; it always waits for review and never overwrites the user's category, split or memo. A gift card balance is its own account, so orders paid partly by gift card add up. Order data comes from files the user exports or pages they copy and paste, never from gmoney or any tool of its reading the retailer's site. When several orders or transactions fit, the first version suggests nothing: a guess would put items and a split on the wrong charge, and letting the user pick needs its own screen and command, which wait. The split editor keeps each part's item names as its memo, so a saved split still says what was bought. Undecided matches are recomputed after every import, so later data can settle such a tie or take a suggestion back.

## Rules and traps

**Store orders** (`retail-orders.ts`, `docs/specs/2026-12-16-retail-orders`, `2026-12-23-paste-store-orders`, `2026-12-23-costco-receipts` and `-sams-club`)
- A store is an entry in `RETAILERS` (`retail-stores.ts`: its label, the words in the bank's description, whether it
  charges in parts, its order link, which of its orders are receipts), a reader in the browser and a name on screen. No
  new column: if a store needs one, the shared design is wrong.
- `latestWins` (Sam's Club): one order is copied in two forms, and again after its charge changed, so the latest copy
  replaces items, payments (`retail_entries`, removed and written again) and every amount, 0 included, keeping the later
  date. Once a match is accepted another copy changes nothing. Other stores only add to what's stored.
- `daysBefore` (Sam's Club, 3): a charge may be dated before its order, since a receipt carries the delivery date. It
  applies to the order's date and its listed payments, never to refunds.
- `spread` on an order, with `spread` on its items, is how a store without per-item totals gets them: the core shares the
  signed amount over the marked items with `shares`, and refuses an order whose totals then don't add up. Neither is stored.
- `card_total` is total less gift card, except when a source states both (a receipt part paid in cash): then it's stated.
- Kept beside the ledger: importing changes no transaction. `previewRetailOrders` is `importRetailOrders` rolled back, so
  they can't disagree.
- A file knows only part of an order (the extension splits totals and items across two files), so a value a file lacks
  never replaces a stored one, and a thinner list of items (names only < prices < totals) never replaces a fuller one.
- An item's `amount` is null when its price is unknown; never read it as 0 (`priced` in `retail-match.ts`).
- `card_total` is what the card paid when a source says only that; with `total` and `gift_card` both known it follows
  from them. Read it through `cardPartOf`.
- `retail_entries` (the store's list of payments) is evidence, not a link: no state, no transaction, no order id, since
  the order may arrive later. `retail_charges` alone says which order a transaction paid for.
- Order imports that touched the same orders are undone newest first: an earlier one alone would leave half of what a
  later one added. Imports of other orders don't block each other.
- `cancelled` stays set once a file says so: the other files do not mention it. Nothing was charged for such an order.

**Matching orders to charges** (`retail-match.ts`; what follows a match is `retail-settle.ts`)
- A store that doesn't charge in parts matches an order only by its whole card amount or a listed card payment: the
  shipment, some-items and combined-orders tiers are skipped, and no items are picked for part of an order.
- When every item of a charge has a known total, the ones with no category share one part of the suggestion, and the row
  can be filed item by item (`byItem` on `transactionOrder`, the `splitByItem` command in `retail-split.ts`). That teaches
  from the items themselves, so `settleRetail`'s guessing by equal part amounts never runs for it.
- A durable subscriber, `retail-match`, after each bank or order import. `matchRetail` is exported and returns the ambiguous
  candidates, which are not stored: when two things fit one charge, or one fits two, nothing is linked or suggested.
- An order with listed card payments is matched only by them, one bank row each, 0 to 5 days after the payment (at a
  `latestWins` store, whose payments come with the order: the order's own window). Its
  charge may name no items (part of the order, which items unknown).
- Every run plans all undecided matches afresh and changes only what differs, so a second look-alike charge takes back
  an earlier suggestion. Accepted matches are never touched. An approved or user-categorized row still counts as a
  candidate, so it can make a match ambiguous, but is never linked by itself: when it is the one explanation, the charge
  is stored as `candidate`.
- A charge is `suggested`, `accepted`, `candidate` or `dismissed` (only the memory that an order and a transaction don't
  belong together); `open` is a refund a file reported that has no transaction yet. A charge over several orders has no
  `order_id`: find its orders through `retail_charge_items` (`ordersOfCharge`, `chargesOfOrder`).
- A `candidate` (`docs/specs/2026-12-23-closest-match`) is the closest match: the one fit on a row the user decided. It
  holds items and never a proposal, and its `retail_charge.candidate` event makes no history line. It is **not a match**:
  whatever asks what is matched leaves it out, so ask for `state IN ('suggested', 'accepted')`, never `!= 'dismissed'`.
  `chargesOfOrder` leaves it out unless asked. It is **undecided** (`isUndecided`): planned afresh by every run,
  swapped with a suggestion when the row stops or starts being decided, and released wherever a suggestion is.
- `attachOrder` accepts a candidate without writing the transaction, and teaches only from an approved, categorized,
  unsplit purchase. `dismissOrderMatch` takes it too.
- Anything that removes or merges a transaction, or deletes its proposals, calls `releaseTransaction` first (the foreign
  keys require it).
- A release of what the user decided (accepted, dismissed) stays in the import that caused it, so undoing that import
  brings it back; releasing a suggestion or a candidate doesn't. Whatever restores charges calls `dropDoubles` afterwards, so no item
  is accepted twice and no undecided match stands on a row with another amount (`resolveConflict` that takes the bank's
  amount calls it for the same reason). An undo also passes it the undecided
  charges on the rows it wrote, since it may have put back an older amount under one. An undo also withdraws an open order
  proposal left without a suggested charge (`dropStrandedOrderGuesses`). `undoBatch` never replays a bank import's charge events raw: `restoreReleased` puts a charge back
  only if it is still as the release left it and everything it points at exists.
- A kept match's suggestion is redone when what would be suggested changes. Undoing a category change runs the matcher
  inside the undo.
- Accepting and learning happen in the user's own action (`settleRetail`, called by `settleProposals`, also for a charge
  with no proposal), so one Undo takes it back. `retail-settle.ts` imports no `proposals.ts`.
- `proposeFromOrder` is the only maker of `order` proposals. They replace gmoney's guesses (never the user's), have no
  caps, and a split may hold a part with no category, which blocks approving until filled. While one is open, re-guessing
  and bank updates leave the row's category alone (`hasOrderSuggestion`).
- Learned categories are one row per product per charge that taught it, never a counter, so undoing one choice removes
  only its own rows. `learnedCategory` takes the most rows, the newest on a tie. A deleted category's rows move with the
  merge, or are forgotten when there is nowhere to move them.
- Whether an order is matched is never stored: `orderMatched` works it out from accepted charges. `status` holds only
  what someone sets (`ignored`).
- "These two don't go together" has one path (`unpair` in `retail-settle.ts`), for a dismissed order proposal and for
  the `dismissOrderMatch` command, which also takes an accepted match off: it forgets what accepting taught, leaves
  the row's category and splits, and runs the matcher.
- A dismissed pair outlives the row becoming a transfer; it goes only with the row or the order.
- One transaction holds one live charge: any other on it is a rival. An undo that leaves two on one runs the matcher.
  Charges of one order that name no items are rivals only when there are more of them than listed payments (`explained`).
- **Matching by hand** (`retail-hand.ts`: `matchOrder` and `findOrderTransactions`). The charge is `kind = 'hand'`, takes
  all the order's items and the row's amount, whatever the order says. Allowed: live spending on an on-budget account
  that is no starting balance and in no transfer. Refused: a second charge for an order (accepted or by hand), a row with
  an accepted match, a cancelled, ignored or itemless order. Guesses on the order or the row are released in the same
  action, and an earlier "Not this order" for the two is forgotten. `version` is the row's, so a changed amount is refused.
  A decided row is not written and the charge is `accepted` at once; any other is `suggested` with the usual proposal.
- A hand charge still waiting is not the matcher's to plan: its row and order are out of the offers (refunds aside), it
  follows the row's amount, its suggestion is redone like any other, and `releaseSuggested` withdraws only the suggestion.
  A new copy that replaces the order's items makes it let go of them, and the matcher gives it the new ones; it is
  released only when the order can't hold it (cancelled or no items). An import that makes the row a transfer or removes
  it releases it inside the batch, so undoing the import brings it back.
- An undo or redo can bring a hand match back beside a later one, and a command can change its row. After any command
  that leaves a waiting hand match with another purchase charge on its order or row, or with a row that changed, the
  matcher runs as part of that command (`handUnsettled`): an accepted charge for the same order or row stands, else the hand match made later does. A waiting one whose row is
  now decided is accepted, and one whose row no longer may hold it (transfer, deleted, tracking-only) is released.
  Cancelling an order releases it for good: undoing that order import doesn't bring it back.
- **What a gift card paid** (`setOrderGiftCard`). The user's figure is `retail_orders.gift_card_user`, which no import
  writes. Null means they said nothing and the sources' figure applies; 0 means no gift card was used. Read the gift card
  part through `giftCardOf` and the card's part through `cardPartOf`, never the columns: the card's part is the total less
  the user's figure, never under zero, and all of an order's charges together add up to it. A figure equal to the
  sources' changes nothing, so a part paid in cash stays. Listed card payments that add up to more than a figure of
  the user's own leaves are set aside (refunds are not); fewer is a list still missing a charge. An order pasted with no total keeps the store's card figure, which already
  leaves the gift card out; the user can say an amount only when that figure is 0. An undo or redo that changes the
  figure runs the matcher, and is refused while a charge is accepted or attached by hand; one that would put such a
  charge back under a figure that pays the whole order is refused too. An order paid in full
  (`paidByGiftCard`) reads as matched with no charge, and no charge is looked for. The command takes 0 to the total, lets
  go of guesses at the charge for the matcher to make again, and is refused while a charge is accepted or attached by
  hand. It creates no transaction, so gift card purchases are in no spending report (backlog).
- What screens read about orders is in `retail-view.ts`: `listRetailOrders`, `transactionOrder` (the detail's `order`)
  and each row's `store_order`. A candidate shows only as an order's `closest`, the detail's `possibleOrder` and a row's
  `possible_order`. Read only.
- An order import releases undecided matches of orders it changes, outside its batch. It never adds, removes or renames
  the items of an accepted order; it fills in a missing price, and names a part charge's items once one set fits.
- Undoing an order import is refused only when an accepted match rests on it: accepted after it, or the import added the
  order or changed the charge.

## Why it's built this way

| Choice | Why |
|---|---|
| The user's gift card figure has a column of its own | A later file stating 0 would otherwise overwrite what the user said. |
| A match made by hand takes any amount and shares the difference over the items | Holds, tips and missing tax make the charge differ, which is when matching by hand is needed. The screen says the difference before attaching. |
| Matching by hand releases a guess without asking | Someone who knows the right charge shouldn't have to turn down the wrong one first. One undo restores it. |
| Nothing is learned about payees or stores from a match by hand | Only what the products are is learned, as for any match. |
| A model's answer about a product is an event on its items, not a learned category or a new column | The learned table is only what the person taught, and no migration is needed. It is used after that and after rules, and a hidden or deleted category counts as not asked. |
| An item gets what was learned for the product or a rule on its name, never the payee's usual category | The store sells all sorts, so a few purchases of one kind would fill in every new item. |
| An order whose only fitting charge the user already decided is stored as a `candidate` and offered to attach, never linked by itself | Showing "No match" hid an order gmoney could explain. Linking it would change a row the user finished, so they choose. It is a state of its own, left out of everything that asks what is matched, so it takes nothing from another order and the matcher's rules stay as they are. |

## Decided against

| Idea | Why not |
|---|---|
| Receipt email on the user's own domain | Most people don't have a domain. A dedicated mailbox with one-time auto-forwarding is used instead. |
| Sharing an email account or forwarding receipts by hand | Too manual to keep up. Same answer: a dedicated mailbox plus auto-forwarding. |
| Signing in to stores (Amazon and others) for order history | Same reasons as for banks: no stored passwords or session cookies on the server. Order data comes from files the user exports or pages they copy and paste themselves. |
| Guessing an item from words it shares with items already taught | With mostly one kind taught, it repeats the usual-category mistake item by item. |
| A browser extension or bookmarklet that reads Amazon orders | Amazon's terms ban data-gathering tools and let it close accounts, a risk not worth taking with someone's account. The user copies the pages instead (`docs/specs/2026-12-23-paste-store-orders`). |
