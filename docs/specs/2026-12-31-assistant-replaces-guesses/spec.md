# An assistant's suggestion can replace gmoney's own guess

Continues [the suggest tools](../2026-12-17-mcp-suggestions/spec.md). No migration, no new command, no new tool, and no new or changed
screen, so no mockup.

## Changed while building

Suggestions that delete, link, split and change memos (merged meanwhile) raised the caps to 500 a call and 5,000 open and
removed the daily one. This change uses those; the figures 200 and 2,000 below are the earlier ones.

## Goal

An assistant connected over MCP can suggest a better category for a row gmoney already guessed and nobody has approved, a few
hundred rows in a handful of calls. The suggestion takes the guess's place in To review as Glen's guess, and the person approves it
or picks something else, as today. A category a person chose, a rule's category, an approved row and a split are never touched.

## What happens today

- `suggest_categories` skips the row with `has_category` ("This transaction already has a category"). `proposeOne` in `proposals.ts`
  lets a category be replaced only when it is that same assistant's own open suggestion. A guess by gmoney's own model feature
  (origin `feature`) is skipped too, with `already_proposed`.
- `suggest_changes` sends a waiting row to `suggest_categories` (`use_suggest_categories`), so neither tool works.
- If the first check were simply dropped, the suggestion wouldn't last. `reguessWaiting` lets a payee history or money-in guess
  replace a `model` one, and it runs at server start, after renames and after approvals. The old guess would come back by itself.
- `list_transactions` gives a row's category but not that it is a guess, or whose.
- An assistant may leave 50 suggestions a call, 200 open and 500 a day, so a few hundred rows stop at 200.

## Decisions

### Which guesses may be replaced

| `category_source` | Replaceable | Why |
|---|---|---|
| `history` (payee history), `inflow` (money in), `imported` (the file's own category), `similar` (similar rows) | yes | gmoney worked them out; nobody chose them for this row |
| `model`, open suggestion from gmoney's own feature | yes | gmoney's own guess |
| `model`, open suggestion from this same assistant | yes, as today | it is revising itself |
| `model`, open suggestion from another assistant or a store order | no, `already_proposed` | two assistants would overwrite each other in turn; an order's comes from what was bought |
| `rule` | no, new code `set_by_rule` | a rule is the person's own standing instruction |
| `user`, `system`, or a category with no source | no, `has_category` | chosen by a person, or not a guess |

The list is an allow-list, so a source added later isn't replaceable until someone decides. Only outside assistants (origin `mcp`) get
this. gmoney's own model feature still only fills empty rows. The checks for approved, tracking, starting balance, transfer, split,
cleared on purpose and dismissed before stay as they are and come first.

A suggestion equal to the guess already there is skipped with `no_difference`; nothing is written.

### How a suggestion ranks against later guesses

**While an outside assistant's suggestion is open and is the category on the row, only these replace it:**

1. The person (any choice of theirs settles it, as today).
2. One of the person's rules, including one made later. The row then shows § and its history names the rule. Why: the rule is the
   person's own word, and it is what they expect to happen when they make one.
3. A store order matched to the row, as today: it knows what was bought.
4. The bank changing the description so that the row now reads like a transfer: the category is taken off, as for any such row.
5. The same assistant's newer suggestion.

Payee history, money in, the file's category, similar rows and gmoney's model never replace it, and finding no guess never clears it.
In 2 to 5 the suggestion is closed as `superseded` in the same action, so none stays open pointing at another category.

This changes one rule: today history and money in replace an assistant's suggestion. A suggestion from gmoney's own feature keeps
today's order, because it was made only where the built-in ways had nothing to say.

### What the person sees

The row stays in To review. The dashed category now has the gold ✦ ("Guessed by Glen. Approve to keep it, or pick another
category.") instead of ↺, ↓, ↧ or the similar-rows mark. History in the details has both lines: the first guess with its source, then
"Category guessed by Glen", with the assistant's name. **Compare guesses** there still shows what each built-in way would pick. No
toast and no new wording.

- **Keep it:** approve, one row or many.
- **Turn it down:** pick another category, which supersedes the suggestion. One undo brings the suggestion back.
- **Dismiss:** the command `dismissProposals` (no button for a category suggestion today). It now gives the row **the guess gmoney would make
  now**, instead of leaving it empty. That is worked out again and not copied from before, since payees and history may have
  moved. The assistant can't suggest a category for that row again. One undo restores the suggestion.

**Known gap:** a bad batch can't be turned down in one go from a screen. The person corrects row by row until the Suggestions page
exists. That page can list these with `listProposals` and send `dismissProposals` (500 ids a call), which this change makes safe for
replaced guesses. This spec adds no kind, status or stored state for it to work around.

### Finding the rows, and hundreds at a time

- `list_transactions` rows gain **`guessedFrom`**: `rule`, `inflow`, `history`, `imported`, `similar`, `model` or null. It is null on an approved or
  tracking row, on one without a category, and when a person or gmoney's own bookkeeping set it. So a category with null isn't a guess.
- `list_transactions` takes a filter **`guessedFrom`**, a list of those sources: waiting rows whose category was guessed that way. An assistant
  asks for `["history", "similar", "imported", "inflow"]`, 100 a page. Rows it has done become `model` and leave the list, so a stopped pass
  picks up where it was. The cursor is by date and id, so rows leaving between pages skip nothing.
- `suggest_categories` takes **200** items a call (was 50). `PROPOSAL_LIMITS`: `itemsPerCall` 200, `openPerOrigin` 2,000 (was 200), `openPerHousehold` 2,000
  (was 1,000), `perOriginPerDay` 2,000 (was 500), in line with the 2,000 gmoney's own feature has. The other suggest tools keep 50 a call.

300 rows are 3 pages and 2 suggest calls; 2,000 are 20 and 10. Past 2,000 waiting suggestions the person reviews some first.

### Performance on 20,000 rows

Targets, on a made-up file of 20,000 rows, 5,000 of them waiting: a full call of 200 suggestions with 1,800 already open in under
1 second; a filtered page of 100 no slower than the same page of `show: review` plus 10%; `reguessWaiting` no slower than before plus
10%. None of these is measured yet. `node:sqlite` blocks the server while a call runs, which is why the first target matters.

Every lookup per item uses an existing index except the counts in `overLimit`, which run three times per item. If the first target is
missed, count once per call and keep the tally in memory. `reguessWaiting` asks for an open suggestion only on rows whose source is
`model`, through `idx_proposals_tx`. The filter adds no index.

## Affected files

**Core (first)**
- `src/guess-rank.ts` (new): `REPLACEABLE_GUESSES`; `hasAssistantSuggestion(db, t)` (source `model`, and an open `category` proposal of origin `mcp` with
  the row's category); `keepsSuggestion(db, t, source)`, the one answer to "does this row's suggestion stay?" for a new guess;
  `supersedeGuess(ledger, txId)`, moved out of `reguessWaiting`. It imports only `db.ts` and types, so no import loop.
- `src/proposals.ts`: `proposeOne` uses the table above; `dismissProposals` guesses again.
- `src/categorize.ts`: `reguessWaiting` uses `keepsSuggestion` and `supersedeGuess`.
- `src/importer.ts`: `applyBankUpdate` uses the same two, also when the new guess is empty.
- `src/payee-back.ts`: `putBack` leaves the category alone on a row with an open assistant suggestion.
- `src/types.ts`: skip code `set_by_rule`; the limits; `TransactionQuery.guessedFrom?: GuessSource[]`, and the type `GuessSource`.
- `src/txquery.ts`: the filter in `transactionWhere` and its check in `normalizeTransactionQuery`.

**MCP (against the finished core)**
- `src/tools.ts`: the filter on `list_transactions` only, 200 items and new wording for `suggest_categories`, `shares` of `list_transactions`.
- `src/project.ts`: `guessedFrom` in `projectRow`.
- `src/help.ts`: the topic on reviewing or categorizing transactions.

No change to `apps/server` or `apps/web`. `guess-job.ts` sends its answers in chunks of `itemsPerCall`, so its chunks grow to 200.

## Schema and API changes

- Migrations, columns, commands, events, HTTP routes: none. Debug-bundle rules, export and backup already cover every column used.
- `proposeSuggestions`: same shape, more rows accepted, new skip code `set_by_rule` ("One of the user's rules set this category. Tell them if
  the rule looks wrong."). `has_category` now means a person chose it.
- MCP: `guessedFrom` in and out as above. `suggest_categories` is described as: up to 200 waiting transactions, with no category or one
  gmoney only guessed; never one a person or a rule set.

## Rules this keeps

- **Ownership.** The person owns the category. A guess on an unapproved row isn't their choice, and only the three guess columns
  are written, by `updateRow`, with `transaction.suggested` keeping the value from before. Bank fields and `imported_records` aren't touched.
- **AI only suggests.** Nothing is approved, no payee history is learned and no total moves: unapproved rows count as uncategorized.
- **Versions.** The write raises the row's version, so a screen still showing the old guess gets a 409 on approve, never an approval of
  something unseen.
- **Privacy.** `guessedFrom` is one of six fixed words. No rule text, file name, confidence or other assistant's name is added. The data
  class stays `categories`. A read token can see it; only a suggest token can suggest.

## Edge cases

| Case | What happens |
|---|---|
| The person approves or picks a category between the list and the call | Skipped, `already_approved` or `has_category`; the rest of the call goes on |
| The person had cleared the category and gmoney guessed again | `uncategorized_on_purpose`, as today |
| The payee is renamed while the suggestion waits | The payee changes, the category stays |
| The person undoes a rename whose re-guess wrote a row's category, and an assistant replaced it since | Undo is refused with that row named, as for any later change. Nothing is overwritten |
| The person changes a payee back (`putBack`) | The payee goes back; the assistant's category stays |
| A pending charge posts with a fuller description | The suggestion stays unless a rule matches or it now reads like a transfer |
| That import is undone | Row and suggestion go back together, both being in the batch |
| The suggested category is deleted, merged or hidden | As today: moved with a merge, else out of date |
| gmoney's model had guessed, the assistant replaced it, the person dismisses | The built-in guess for the row, or none. The model's isn't brought back |
| Dismissing re-guesses a row whose learned payee name moved on | The payee is refreshed too, as the next refresh would do. In the same undo |
| The same row twice in one call | The second replaces the first, or is `already_suggested` |
| 2,000 assistant suggestions are open | No new "Same as ...?" payee questions until some are reviewed: `proposeLookalike` counts all open ones. It already does this at 1,000 |

## Acceptance criteria

Core tests are in `packages/core/test/proposals.test.ts` unless said otherwise.

1. For each of `history`, `inflow`, `imported`, `similar` and a feature's `model` guess, a suggestion is `created`, the row has the new category with source
   `model`, stays unapproved, and the feature's own proposal is `superseded`. (one test per source)
2. `rule`, `user`, `system`, no source, another assistant, a store order, split and approved are each skipped with the code in the table, with
   the row and its version unchanged. The same category gives `no_difference`. (test)
3. Origin `feature` still gets `has_category` on a guessed row. (test)
4. With an assistant's suggestion on a row whose payee history says otherwise, `refreshWaiting`, `reguessPayees`, a rename and a changed bank
   description all leave category and proposal as they were. (test; fails today)
5. A rule made afterwards takes the row and supersedes the proposal; so does a new description that a rule matches. One that reads
   like a transfer clears the category and supersedes it. (test)
6. After criterion 5 through an import, undoing the import restores category and open proposal. (test)
7. `putBack` keeps the suggestion. (`payee-split.test.ts`)
8. Dismissing a suggestion that replaced a history guess leaves the row with today's history guess; undo brings back the suggestion, open.
   Dismissing where nothing can be guessed leaves it uncategorized. (test)
9. Picking another category, then undo, brings back the suggestion. (test)
10. The 201st item of a call and the 2,001st open suggestion are `limit_reached`. (test, limits lowered as the existing one does)
11. `guessedFrom` filters by each source, leaves out approved and tracking rows, and refuses an unknown value. (`txquery.test.ts`)
12. Over MCP: list by `guessedFrom`, suggest, list again, and the row is gone from the list and reads `model`. A read token can't suggest. Only
    the guess columns, version and `updated_at` change on the row. (`packages/mcp/test/suggest.test.ts`)
13. The performance targets are met, with the figures in the pull request. (measured by hand)
14. `test/combinations.test.ts` with 200 seeds shows no failure that `main` doesn't, and `pnpm eval` has zero errors at `--every 1`, `2`, `3` and `5`.
15. In the app with sample data, a replaced row shows ✦, both guesses in its history, and approve, pick another and undo work, at
    desktop and phone width. (manual)

## Decided against

| Idea | Why not |
|---|---|
| Replacing a rule's category too | The next re-guess puts the rule back, unless gmoney compares the age of the rule and the suggestion. If a rule is wrong, fixing the rule fixes every row. |
| A question under the row (kind `change`) that leaves the guess there | Two categories to weigh on hundreds of rows that hold only a guess. The guess is already the place for "proposed, not chosen". |
| Suggesting by payee ("all of these to Groceries") | It would write on rows the assistant never read. `suggest_rule` covers it, with the person's yes. |
| Storing the replaced guess in a column to restore it | A migration for something gmoney can work out again, and it goes stale. The event keeps the old value for history and undo. |
| A higher rank only for suggestions with high confidence | Confidence is the assistant's own claim, and the rule would be hard to explain. |

## Out of scope

- The Suggestions page, and any button to dismiss a category suggestion or a batch.
- Suggesting a split on a row that has a guess (still `has_category`), and replacing a store order's suggestion.
- Ask Glen suggesting categories, assistants approving anything, and gmoney's own model revisiting guessed rows.
- Changing how the built-in guesses are made.
