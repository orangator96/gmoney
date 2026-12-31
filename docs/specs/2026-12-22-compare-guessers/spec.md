# Compare the category guessers

## Goal

From a transaction's details, see what each way of guessing picks for that row and which one was used. It is a tool for testing and
debugging the guessers, so it stays closed until asked for. Opening it changes nothing; **Use** on a line files the row under that pick.

Board: `docs/mockups/GuessCompare.dc.html`. **Build the screen only after the owner approves it.**

## What happens today

`categorize` (`packages/core/src/categorize.ts`) stops at the first way that answers: rule, inflow, payee history, imported, similar. A
model's guess comes from an assistant's proposal (`proposals.ts`), never from `categorize`. The row stores only the winner
(`category_source`), so there's no way to see what the others would have said, or why one said nothing.

`guessSimilar` was exported for this feature. It isn't enough: it learns from the row itself once that's approved, and it gives no
reason when it abstains.

## The core

A new read helper, exported from `src/index.ts` and reached as `ledger.compareGuesses(id)`:

```ts
type GuessWay = "rule" | "inflow" | "history" | "imported" | "similar" | "model" | "order";
interface WayResult {
  way: GuessWay;
  /** what it picks now, or null */
  categoryId: string | null;
  /** the category on the row came from this way */
  used: boolean;
  /** similar only */
  confidence?: number;
  similarCount?: number;
  /** why there's no pick */
  why?: "no_match" | "no_history" | "off" | "too_few_rows" | "too_few_similar" | "not_sure" | "no_suggestion";
  /** what stopped similar; which fields are set is in the table below */
  detail?: { have?: number; need?: number; categoryId?: string; confidence?: number };
}
compareGuesses(id: string): WayResult[] | undefined   // undefined: no such row
```

| `why` | When | `detail` |
| --- | --- | --- |
| `no_match` | rule: none matches with a visible category; inflow: not money into an on-budget cash account; imported: no mapped category; similar: every category it learned is hidden | none |
| `no_history` | history: the payee has no default, or its default is hidden | none |
| `off` | similar is switched off in Settings | none |
| `too_few_rows` | similar: fewer approved rows than it needs | `have`, `need`: rows |
| `too_few_similar` | similar: too few rows like this one | `have`, `need`: rows |
| `not_sure` | similar: the best category is under the limit | `categoryId`, `confidence` and `need`, both 0 to 1 |
| `no_suggestion` | model: no category proposal | none |

Rules:

1. **One implementation.** Split `categorize` into one function per way, and have both `categorize` and `compareGuesses` call them. Its
   order, results and speed don't change: the similar model is still built only when a row gets that far.
2. **Always in the order they're tried,** whichever was used.
3. **The row never counts as evidence about itself.** History and similar leave this row out of what they learn from. When the row is one the
   similar model trains on (`trainingFilter`), build a separate model without it for this call and never put it in the cache; otherwise use the cached one.
4. **It answers for now,** with today's rules and approved rows. That can differ from the day the row was guessed, so `used` comes
   from `category_source`, not from who answers first. A category the user chose has no way marked as used.
5. **Rule** is a pick only when the rule sets a visible category. A rule that only renames the payee is `no_match` here, though in
   `categorize` it still stops the search, as today.
6. **Inflow and imported** are in the list only when they have a pick or were used. Similar and model are always in it. Similar is `off` when it's
   switched off in Settings.
7. **Model** is the row's newest category proposal that isn't from a store order, whatever became of it. No model is called and
   nothing leaves the machine. **Order** is the same for a store order's (`order` origin), listed only when it has a pick or was
   used. An order's split suggestion has no one category, so it has no line. Both set `category_source = 'model'`, so `used` follows
   the proposal that put the row's category there.
8. The payee and imported category are worked out as `reguessWaiting` does (the alias, else the row's own payee).
9. An empty list for a row with nothing to guess: a tracking-only account, a linked transfer, a starting balance, a deleted row, or one with
   no bank description. A row that only reads like a transfer gets the full list, though nothing but a rule is used on it.
10. It writes nothing: no event, no version change, no payee created.

`SimilarModel` gets an `explain` method that returns the best category, its confidence, the similar count and the limit that stopped it. `guess`
becomes a thin wrapper around it, so the limits stay in one place.

No migration and no new column.

## The server

`GET /api/transactions/:id/guesses` returns `{ guesses: WayResult[] }`, or 404. It's behind the session and household checks like its
neighbors, and open to every role, since it only reads.

## The screen

In the details panel, after History:

- A quiet text button, "Compare guesses", like "Everything the bank sent". It isn't shown for a linked transfer, a starting balance, a tracking-only account
  or a row with no bank description.
- Opening it fetches the guesses and shows a box: `SourceMark`, the way's name, its pick, and "Used" (`StatusWord`, outlined) on the
  one that was used. "Hide guesses" closes it. It closes when another row is selected, and fetches again when the row's version changes.
- Names: Rule, Money in, Last time, From the file, Similar rows, Glen, Amazon order.
- A pick is the category's short label, with the full path in its `title`. Similar adds a second line, "94%, 12 rows".
- No pick is quiet text: "No match", "No history", "Off", "No suggestion", "Too few approved rows" with "18 of 30" under it, "Too few similar rows" with
  "2 of 3", "Not sure enough" with "Dining out 62%, needs 80%". The numbers come from `detail`, never
  from a constant in the web app.
- If the way that was used would now pick something else, or nothing, a line under it says "Was Dining out" (the row's category). For similar
  it takes the place of the second line, which moves to the `title`.
- Loading: "Loading…". A failure: "Couldn't load the guesses", and the rest of the panel stays.
- On a phone it's the same box in the full-screen details, with 44px targets.
- A line whose pick isn't the row's category has a **Use** button (also after **Ask**). It's the picker's `categorize` command with the row's
  version, so it approves nothing and Undo takes it back. None for a view-only member or a split row.
  It's there because a person comparing guesses, on a phone especially, wants to take one from the same place.
- No keyboard shortcut and no setting.

The board's Ask button is for later: it needs a model that guesses categories, which is phase D of `docs/specs/2026-12-17-ai-features`. Don't
build it or a placeholder. Until then Glen's line shows an assistant's suggestion or "No suggestion".

## Order of work

It crosses three modules, so it's two pull requests:

1. **Core and server.** An Opus review: guessing is an Opus area and this adds to the core's interface. Start after "Break the core's import loop"
   (`2026-12-22-core-import-loop`), which moves `trainingRows` and the import hints.
2. **Screen.** Start after the new details panel (`2026-12-22-transactions-look`, task 2) is on `main`.

## Decided against

- **Storing every way's answer when a row is imported.** It would need a table and go stale; asking again is quick and needs none.
- **Replaying the ledger as it was on the day of the guess.** The eval (`gmoney ai eval --feature categorize`) already measures history and similar rows over time.

## Tests

1. A row matched by several ways lists each pick in order, with `used` on the row's source.
2. `categorize` gives the same results as before (its existing tests, unchanged, plus one row for each way that checks the order). `gmoney ai eval --feature
   categorize` keeps its numbers, which covers `SimilarModel.guess` but not `categorize` itself.
3. An approved row isn't its own evidence: a payee's only approved row gives `no_history`, and similar counts one row fewer than with it.
4. Each `why`, with its `detail`: exactly 29 and 30 approved rows, 2 and 3 similar rows, just under the confidence limit, switched off.
5. A user-chosen category marks nothing as used. A used way that now answers differently is still marked.
6. An accepted, dismissed or superseded proposal still shows as the model's pick.
7. Hidden categories are never picked. Every kind of row in rule 9 gives an empty list.
8. Calling it leaves every table unchanged, and doesn't replace the cached model.
9. Server: 404 for an unknown id, 401 without a session, a view-only member can read it.
10. Web: closed at first and no request made; open, hide, change of row, failure; not shown where it doesn't apply.
