# Category guesses for stores that sell everything

## Goal

A few purchases of one kind no longer decide the category of every charge from a store like Amazon. Guesses waiting for review change,
or go away, as gmoney learns. When an order is linked, the category or split comes from its items: phase 1 from what the person taught
and their rules, phase 2 also from the model they chose for category guesses.

Never touched: approved rows, categories the person set, splits, transfers. No migration in either phase.

## Phase 1: core, no model

**Which charges.** `Store` in `retail-stores.ts` gains `oneThing: string[]`: words of its charges that are always the same kind of purchase.
Matched as whole words, so "LAS VEGAS" isn't gas. First lists: Amazon `AMAZON PRIME`, `PRIME VIDEO`, `KINDLE`, `AUDIBLE`, `AMAZON MUSIC`,
`WEB SERVICES`, `AMAZON FRESH`, `AMAZON GROCERY`; Costco and Sam's Club `GAS`, `FUEL`, `MEMBERSHIP`.
New `mixedStore(text): Retailer | null` there: a store's `names` word is in the text and none of its `oneThing` words is.
A **mixed row** is one whose description, `descriptionKey` and payee name together give a store. With `onePayee` (a description the person
split between payees) only the payee's name is judged. The mix of categories in a payee's history is not used: the bug happens when the history has only one.

**What each way of guessing does**

| Way | Mixed row | Any other row |
| --- | --- | --- |
| rule, inflow, imported | as now | as now |
| history | nothing | as now, but leaves out payees whose own name is a mixed store (gas filed under "Costco") |
| similar | nothing | as now |

The checks go in the functions `categorize` and `compareGuesses` share, so both agree. `WayResult.why` gains `mixed_store` for history and similar.
A mixed row with no linked order and no rule is Uncategorized. That is intended: its description says nothing about what was bought.
`payeeDefaults` leaves these payees out too, which covers the payee list, the add row's guess and `categoryExamples`.

**The model must not bring it back.** Empty rows go to the model, whose examples would say "Amazon: Clothing". So `rowsForModel` and
`guessTestRows` leave out mixed rows. Asking about one row by hand still works.

**Items** (`itemCategory`): learned for the product, else a rule on the item's name, else null. `usual` and the payee parameters
leave `itemCategory`, `suggestParts`, `suggest` and `itemShares`. These are the only edits to `retail-match.ts`; matching is untouched.
- Some items known: a split, with the unknown ones in a part with no category for the person to fill in (exists today).
- No item known: `proposeFromOrder` returns null when no part has a category and the row's guess came from `rule` or `imported`, so that guess
  stays. Otherwise as now: one part makes no suggestion, several make a split to fill in.

**Stale guesses.** In `reguessWaiting`, when `guessOnly` holds, today's guess is null and the row's source is `history` or `similar`, set
category, source and confidence to null (`transaction.reguessed`). This holds for every payee, except that a payee-only rule on a row that isn't mixed leaves the guess: it ended the search before the past was looked at. `rule`, `imported` and `inflow` are not cleared.
A mixed row whose guess is an open `category` proposal with `origin_kind = 'feature'` loses it too: proposal superseded (`by: "guess"`), row
cleared. An outside assistant's suggestion stays.

**Order of the refresh.** `Ledger.refreshWaiting` (each start, so existing rows are fixed) and `reguessPayees` (after picks and approvals) run in one transaction:
1. `matchRetail`, only if a `suggested` charge exists. It redoes suggestions made from the payee's usual category, and spreads a newly taught product to other
   waiting orders, which today waits for the next import.
2. `reguessWaiting`. It must come second, since withdrawing a suggestion can restore the guess it replaced.

`restoreGuess` stops bringing back `history` and `similar` guesses; the next refresh makes a current one.

## Phase 2: the chosen model names the items

Order for an item: learned, rule, **the model's answer**, null. The model only labels products. `proposeFromOrder` stays the only maker of
order suggestions, so amounts, review, dismissal and undo don't change. Approving teaches the product, after which the model isn't used for it.

**Core** (new `items-for-model.ts`, exported)
- `itemsForModel(ledger, { notAsked?: { providerId, model }, limit? }): ModelItem[]`, `ModelItem = { name, itemIds }`. Distinct products (by retailer and `productKey`), newest
  order first, from `suggested` charges whose row could take an order suggestion (share the checks with `proposeFromOrder`), without a learned or rule
  category. A charge that names no items counts its order's items, as `suggest` does.
- `itemExamples(ledger, limit)`: names and categories of products the person taught, newest first.
- `recordItemGuesses(ledger, answers: { itemIds, categoryId | null }[], { providerId, model, callId })`: one `retail_item.guessed` event per item, then `matchRetail`, in one transaction.
- Reading an item's answer: the newest such event on it, or on another item of the same product, through the `entity_id, type` index. A hidden or deleted
  category counts as not asked. A null answer counts as asked for that provider and model.
- `OrderPart` gains `model?: string`; `proposeFromOrder` stores it as `origin_model`, so the suggestion can say a model helped.

The event log holds the answers because `ai_asked` is keyed by transaction and has no answer, and `retail_product_categories` is only what the person taught.

**AI** (`packages/ai`)
- `itemRequest(ledger, items)` beside `guessRequest`: the same numbered categories, schema, batch of 20, token limit and `readGuesses`.
- `categorize` in `FEATURES`: add `orderItems`, `manifestVersion` 2, purpose reworded to name items.

**What leaves the machine**, only with Category guesses on and only to its provider: item names (cut to 200 characters), up to 40 taught item names
with their category as examples, and category names. Not sent with items: store, order number, price, date, payee, account, address. The runner scrubs long digit runs as always.
Rows are asked as today, in requests of their own.

**Consent.** Item names are new data, so version 2 asks again: with a cloud provider **all** category guesses pause ("isn't allowed yet", with Allow) until the
person allows it once. A model on the home network needs nothing. Consent checks are not loosened for the old data.

**Server**
- `guess-job.ts`: after the rows, the same loop asks `itemsForModel`. `retail.imported` joins `IMPORTED`. No room for more row guesses doesn't stop items, which
  make no proposals of their own. The provider's limits, rate-limit wait, Stop and the check before writing apply. A reply that isn't JSON records null for its batch; a failed call records nothing.
- `GET /api/ai`: `guesses` gains `waitingItems`. The preview shows an item request too when items wait (its messages after the rows', data classes joined).

**Web**: the consent dialog lists order items and how many wait, with "items" added to its examples line. `Guesses.tsx` words `mixed_store` as "Sells all sorts" (phase 1). No new screen.

## Edge cases

- The person approves or edits while the model thinks: the answer is recorded, `matchRetail` leaves decided rows alone, and learned beats it.
- A store whose newest copy replaces an order's items makes new item ids: the product may be asked once more.
- An item name that reads like an instruction can at worst get a wrong listed category for its own request, waiting for review.
- A payee change taken back may restore an old guess; the next refresh clears it.
- Another change to how orders are read and matched is under way: rebase on it, and don't restructure `retail-match.ts` here.

## Acceptance criteria

Core tests unless noted.
1. Three approved Clothing purchases at a listed store: a new charge and those already waiting have no category; an ordinary payee still gets its history.
2. Gas and membership rows keep history; gas filed under a payee named "Costco" doesn't get that payee's groceries; "COSTCO WHSE LAS VEGAS" is mixed.
3. A rule on the store still applies, also with a linked order whose items are all unknown.
4. `refreshWaiting` clears old history, similar and feature guesses on mixed rows, redoes an open order suggestion built on the usual category, and a second run
   writes no events. Approved, user-set, split and transfer rows are unchanged.
5. A linked order with one taught and one unknown item is a split with one empty part. Teaching a product updates another waiting order after `reguessPayees`, without an import.
6. `rowsForModel`, `guessTestRows` and `categoryExamples` hold no mixed store.
7. Phase 2: an answer for two items becomes a split that adds up to the charge; a taught product is never asked; none, broken JSON and an unknown number leave the part empty and aren't asked again by the same model.
8. Phase 2 (ai): an item request holds only names and numbered categories, checked against a fixture with an order number, prices and a payee.
9. Phase 2 (server): consent given at version 1 to a cloud provider sends nothing until allowed; an order import starts one job; a full room still asks items.
10. The scorecard is at zero errors at `--every 1/2/3/5`; `combinations.test.ts` passes with 200 seeds.

## The owner's choices

1. **One permission for rows and items (recommended), or a switch of its own for items.** One is simpler, but guesses on a cloud model pause until allowed again.
2. **Only the stores whose orders gmoney reads (recommended), or also others that sell everything.** Others have the same problem, but with no orders to read their charges would just stay empty.

Build phase 1 without waiting for either. Phase 2 needs the first answered.

## Decided against

- Needing more agreement before using a store's history: several purchases of one kind in a row are exactly what went wrong.
- Guessing an item from words it shares with taught items: with mostly clothing taught, it would repeat the bug at item level.
- Asking the model about a store charge with no linked order: its description says nothing about what was bought.

## Out of scope

Testing models on items, other stores, model answers for unmatched orders, and how orders are matched.
