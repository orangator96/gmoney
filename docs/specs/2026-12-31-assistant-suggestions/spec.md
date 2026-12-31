# One place to apply what an assistant suggests

Status: **steps 1a, 1b and 3 built (the new kinds; reading and applying, core and server; the screen); step 2 and the rest designed, not built.** The screen's drawing is approved.
Designed-by: Claude Opus 5.6. Steps: [tasks.md](tasks.md).

Builds on [suggested fixes](../2026-12-29-assistant-fixes/spec.md) and
[suggested category changes](../2026-12-30-assistant-category-changes/spec.md).

## Goal

An assistant with a "Read and suggest" token can suggest any everyday change to transactions and categories, hundreds at a time. The
person sees them all on one screen, unticks what they don't want, presses **Apply 211**, and can undo that in one press. Nothing
changes before Apply.

**Applying never approves.** A transaction waiting in To review gets the change and goes on waiting. An approved one stays approved.

## The main choices

| Choice | Why |
|---|---|
| No new token level, and no tool that changes anything directly | The person's Apply is the check, so previews, daily limits and a second permission aren't needed |
| Everything stays in `proposals`; new kinds and new keys in `parts` | `kind` has no database check, so there is **no migration** |
| One command, `applySuggestions`, runs the commands that exist | Their refusals, events and undo hold without being copied |
| What no longer fits is left out and reported; the rest goes through | One changed row mustn't block 200 others. This differs from `applyFixes`, which is all or nothing |
| Reconcile and Settings, Categories link to this screen | One review to learn and to maintain |

## What can be suggested

| Change | Stored as | Applying it runs |
|---|---|---|
| Category, on a waiting row | `category` (as now: also the row's guess) | `categorize` |
| Split, on a waiting row | `split` (as now) | `split` |
| Category, payee, memo or split, on an approved row; payee or memo on a waiting one | `change`, with memo and split new, in `parts` | `applyChange`, then `setMemo` or `split` |
| Remove a duplicate | `duplicate` (as now) | `runFix` |
| Add a missing row | `add` (as now) | `addTransaction`, with one difference below |
| Mark cleared or uncleared | `cleared`; `parts.to` is new, and missing means cleared | `setCleared` |
| Delete a row | `delete`, new | `deleteTransactions` |
| Link two rows as a transfer | `link`, new, the other row in `other_transaction_id` | `linkTransfer` |
| Unlink a transfer | `unlink`, new | `unlinkTransfer` |
| Category tree | `categories` (as now) | `applyCategoryChanges` |

Rule ideas stay a card above To review. gmoney's own questions (look-alike payees, store orders, its own category guesses) stay where they are.

**The new kinds live in `fixes.ts`** and join `FIX_KINDS`: it already keeps each row as it was seen (date, amount, other side), finds stale ones
and runs a dry run for refusals. `openFixes`, `releaseFixes` in `undo.ts` and `staleFix` name kinds one by one and need the new ones.
- `delete` refuses only what `deleteTransactions` refuses: reconciled rows and starting balances. Deleting one side of a transfer leaves the other,
  unlinked, and the screen says so.
- `runFix` throws when `deleteTransactions` reports the row in `refused`.
- A row that an open `duplicate` or `delete` would remove takes no other fix. Otherwise a row can have one open fix of each kind. This replaces
  `inAnotherFix`'s "any other fix".

**`change` grows.** `parts` today is what the change would replace (`payee_id`, `category_id`). It gains `memo: { from, to }` and
`split: [{ category_id, amount, memo }]`. A split excludes `category_id`. `CHANGE_LIVE` (`txquery.ts`) has to know both: the memo is still `from`; the row
has no split and no link, and its amount is still the parts' sum. A split on an approved row isn't kind `split`, because that kind shows in the category cell
and is taken by approving.

## Applying a category to a waiting row

A category suggested for a waiting row is on the row already, as a guess: `category_source = 'model'`, `approved = 0`, and the `category` proposal open.
Reports count the row as uncategorized. Applying means the person agrees with the category, not that they are done with the row:

1. The suggestion has to be current: `staleReason` is null, so the row is waiting, holds this category and it is still a guess.
2. Run `categorize` with that category and the row's current version. **Never `acceptProposal` or `approve`:** both approve the row.
3. `categorize` sets `category_source = 'user'`, clears the confidence and leaves `approved` alone. `settleProposals` marks the proposal accepted.

| | Before | After Apply | After the person approves |
|---|---|---|---|
| `category_id` | Groceries | Groceries | Groceries |
| `category_source` | `model` | `user` | `user` |
| `approved` | 0 | **0** | 1 |
| In To review | yes | **yes** | no |
| In reports | uncategorized | uncategorized | Groceries |
| A later guess, rule or order may replace it | as now | no | no |
| Teaches later guesses | no | yes, as any category a person picks | yes |

- **Undo** gives back the guess and reopens the suggestion.
- **Approving the row in To review first** accepts the suggestion, as now, and it leaves this screen.
- **A row that had gmoney's own guess** may have been suggested over (see "Alongside other work"). The list shows that guess as the old category, and applying is the
  three steps above.
- **A split** is the same with `split`: the parts are saved, `category_source` is `user`, `approved` stays 0.
- **A payee or memo** on a waiting row changes that field only.

`acceptProposal` and `approve` don't change: in To review, A still accepts what the row shows and approves it.

**Two places where an existing command would approve:**
- `addTransaction` creates its row approved. `applySuggestions` passes a new option, `approved: false`, so an added row waits in To review. It counts in balances
  either way. By hand and in the old `applyFixes`, nothing changes. `/api/commands` refuses the option.
- `mergeTransactions` keeps an approval the person already gave when the removed copy was the approved one. That stays: it is their own approval of the same
  transaction.

## Core

**Reading.** `ledger.assistantSuggestions(accountId?)`: open suggestions with `origin_kind = 'mcp'`, or left by Ask Glen (`feature`, `ask`), except rule ideas. Each has:
`id`, `version`, `kind`, its row or rows, old and new values, `reason`, `origin`, and `stale` (why it can't be applied, or null). The category set comes as `categoryChanges` gives it.
- A waiting row's old category is what the guess replaced: `undo.before` in its `transaction.suggested` event, else none.
- `reviewCounts` gains `assistant`: the category set's steps plus the others.

**What it comes to.** `ledger.suggestionsOutcome({ leaveOut, leaveOutSteps, accountId? })`: for each account touched, its difference from the bank now and after, and To distribute
when a category set is listed. In a dry run that starts from the kinds that can change these (`duplicate`, `delete`, `add`, `cleared`, `categories`, and beside a
set whatever refiles an approved row: `link`, `unlink`, a `change` with a category or split), then takes every other ticked suggestion that shares a row with one of them,
directly or through others, whatever its kind, and runs them all in Apply's order. So the figures are what Apply gives: a `link` that puts a removal out of date
does it here too. The rest isn't run, so unticking stays quick. What is out of date isn't ticked and isn't run. `toDistribute.now` is read before anything is
applied. It also gives the refusals met on the way.

**Applying.**

```ts
{ type: "applySuggestions";
  items: { id: string; version: number }[];
  categories?: { id: string; version: number; basis: string; leaveOut: number[] } }
// → { applied: number; leftOut: { id: string; reason: string }[]; categorizedPayees: string[] }
```

One action, in this order:

1. Read every item and compare versions **before writing anything**. Later steps raise the versions of other suggestions, and that isn't someone else's change.
2. `cleared`, `unlink`, `link`. `cleared` is first: its stale check compares a row's transfer side, which the other two change.
3. `change`, `category`, `split`.
4. `add`, `duplicate`, `delete`.
5. The category set, last. If "Coffee shops" merges into "Coffee", rows suggested for either are filed first and then move with the merge.

Rules:
- Each item, and the set as a whole, runs in its own savepoint after a fresh stale check. A `CommandError` or `ConflictError` rolls that one back and puts it in `leftOut`; any
  other error stops everything.
- **What the ledger remembers in memory has to go back with a savepoint.** `checkedShown` (`ledger.ts`) is one: after a rollback a hidden payee could stay hidden. Add
  one helper on `Ledger` that does the savepoint and restores it, and use it for every item. `envelopesOnce` cleans up after itself.
- **Each account's starting balance is worked out once**, after the last item and before the category set or any total reads it, not after every removed
  row (`startingBalancesOnce`, on the pattern of `envelopesOnce`). The amount comes from the rows and events as they stand, not from the amount before, so
  once at the end gives the same cents. Its date may be later than one by one: deleting a typed row that was the oldest doesn't move it today, and here a
  bank row removed in the same Apply does. An item rolled back leaves no account behind to work out. The check for refusals before a suggestion is stored
  skips it: it can't refuse anything, and that check reads no totals.
- A suggestion left out stays open, except steps unticked in the set, which are dropped with it, as now.
- Nothing applied at all: `ConflictError`, nothing written.
- `applyChange` stays one row at a time with `learn: false`. `applyChanges` reads every transaction to decide what a rename may teach; skip that when `learn` is false,
  or 1,000 renames read the ledger 1,000 times.

**To review.** A `change` no longer puts an approved row in To review: `CHANGE_WAITING` leaves `TO_REVIEW` and `APPROVABLE`, and `rowState.ts`, their twin in the web app, follows.
Otherwise 200 suggestions would bury new transactions. The question under the row, with **Change** and **Keep**, stays, and `reviewQueue` still sends `change` for it.
On a waiting row, A still takes the change shown.

**Limits** (`PROPOSAL_LIMITS`), as room rather than rationing: 500 items per call, 5,000 open per assistant and per household, no daily limit, 5,000 per dismissal.
The guess job keeps its batches of 50 with a constant of its own. Whatever lists open suggestions has to hold 5,000 plus gmoney's own; `reviewQueue` filters kinds in SQL, before
it works out paths and stale reasons.

**History and the debug bundle.** `proposal_accepted` already covers fix kinds; add words for the new ones. Memo and split text in `parts` is scrubbed as `json`; a test holds it.

## Server

- `GET /api/suggestions?account=`: the list alone. Every role.
- `POST /api/suggestions/outcome` `{ leaveOut, leaveOutSteps, account? }`: the figures, which come from here only. Writes nothing. A POST because the list of ids can be
  long, so it needs member. The screen asks as soon as it has the list, naming in `leaveOutSteps` the steps the list says have a problem, and again after ticks. Kept
  apart so that the list shows without waiting for the dry run (both together took about 3 s for 5,000).
- `applySuggestions` joins `SESSION_ONLY_COMMANDS`: no token can apply, a write token included. `reguessLater` treats its `categorizedPayees` like `applyChanges`'.

## MCP

One tool, **`suggest_changes`**, takes the place of `suggest_categories`, `suggest_split`, `suggest_fixes` and today's `suggest_changes` for outside assistants. Up to 500 items; each has a
`reason` and is one of:

- `{ transactionId, categoryId?, split?, payee?, memo?, cleared?, transferWith?, unlinkTransfer? }`
- `{ transactionId, delete: true }` or `{ transactionId, duplicateOf }`
- `{ add: { accountId, date, amount, payee, categoryId?, memo? } }`

- gmoney picks the storage from the row; the assistant needn't know whether it is approved. An item may become two suggestions (a waiting row's category and payee).
- `split` excludes `categoryId`; `transferWith` and `unlinkTransfer` exclude both.
- It returns, per item, what was created, already there or skipped and why, and each affected account's difference now and after. Its answer and description say that nothing has changed yet.
- `suggest_rule` and `suggest_category_changes` stay. Ask Glen keeps `suggest_fixes`, for him only, and gets nothing new.
- The tool joins `test/readonly.test.ts`; `project.ts` builds its output field by field.

## Screen

Board: `docs/mockups/AssistantSuggestions.dc.html`, to be made from the approved drawing. Address `/suggestions`, or `/suggestions/<account id>` for one account's.

- **Title:** "212 suggestions from Claude"; "212 suggestions" when more than one assistant left them.
- **Groups**, each with a tick box, a count and a fold, only those with something in them: **Categories**, **Transactions**, **Transfers**, **Missing**, **Cleared**, **Duplicates**, **Delete**.
  Transactions has groups inside: one per category change ("Dining out → Groceries 48"), **Splits**, and **Payee and memo**. A row whose category and payee both change is in
  its category group and shows both.
- **A row:** tick box, date, payee over the bank's own description, account, amount, old struck through then new, reason. A duplicate or transfer shows both rows. Unticked rows are dimmed.
- Long groups show 50 rows, then "46 more", which shows the next 50. A group's box covers the hidden ones too.
- **Everything starts ticked** except what is out of date, which is dimmed with its reason and can't be ticked. After an Apply, what was left unticked stays unticked.
- **Bottom bar:** "Card difference from bank: $18.00 → $0.00", one per account whose difference changes (three, then "2 more"); To distribute if it changes; **Apply 211**; **Dismiss**.
- **Apply** is off with nothing ticked and while new figures load. Toast: "Applied 211", or "Applied 208. 3 changed since and were left out.", with Undo. No confirmation.
- **Dismiss** drops everything listed, ticked or not. Toast: "Dismissed 212", with Undo.
- **Something new arrives while it's open:** it is added to the list, unticked, so Apply never takes what wasn't there when the person looked.
- **View only:** the list, without boxes or the bar. **Empty:** "No suggestions". **Phone:** the account goes under the payee, the new value and reason on the next line, 44px targets,
  the bar stays at the bottom.

**Ways in:** a line with the gold ✦ and a **Review** link, on Today, above the list on Transactions, in an account's Reconcile panel (that account's), and in Settings, Categories.
Reconcile's own list of fixes and the category review go once this screen works. Reconcile still leaves out causes that a suggestion already covers.

## Safety

- Text in a bank description can at worst lead to a wrong suggestion. The bank's description is on every row, so it can be judged.
- Only what was listed, at the version listed, is applied.
- A deleted row keeps its bank record, so a normal sync leaves it hidden (`packages/core/design/matching.md`).
- Undo takes back the whole Apply. As everywhere, it is refused when one of those rows changed since.

## Alongside other work

Read the merged code when each step starts; nothing here depends on how these end up.

| Work | What to do |
|---|---|
| Reconcile against a statement (PR 163) | Touches `ReconcilePanel` and the core's reconcile files. Start step 1 after it merges. Its adjustment is the person's own, not a suggestion |
| Bulk transfers and unlocking rows | Touches the same commands. `link` and `unlink` go on calling the one-row commands. Unlocking can't be suggested: a reconciled row stays locked until the person unlocks it |
| The category review screen and its shared list (`ReviewList.tsx`) | It ships as planned. Step 3 reuses the list, extending it instead of copying it, and then moves the category review here |
| [Suggestions that replace gmoney's own guesses](../2026-12-31-assistant-replaces-guesses/spec.md) (merged) | Such a suggestion's old value is the guess it replaced. Applying files the row as the person's choice, unapproved; undo gives back the suggestion; dismissing guesses the row again |

## Later step: a category that is only suggested

Until step 4, a new category has to be applied before rows can be suggested for it, and the tool says so. Then `categoryId` may also be the `ref` (`new:pets`) of a `create` in the
same assistant's open set:

- Stored as a `change`, on a waiting row too, since there is no category to put on the row: `category_id` null, and `parts.made = { set, step }`.
- These rows run after the set. If that step is unticked, left out or replaced by a newer set, the row can't be applied and says "Needs Pets".
- `applyCategoryChanges` hands back which id each `create` made.

## Edge cases

| Case | What happens |
|---|---|
| A sync or another person changes a row while the screen is open | Left out and reported if what the suggestion would replace changed; otherwise applied |
| Two suggestions in one Apply get in each other's way | The first in order goes through, the second is left out |
| A pending charge | Can be recategorized or deleted; a deleted one comes back if it posts, as by hand. Can't be marked cleared |
| A waiting row suggested as a transfer or waiting for its other side | A category is refused, as now. `link` answers it |
| Unlink a transfer and give the row a category | Two rounds: unlink first |
| The row has a split already | Another category or split is refused, as now |
| A tracking-only account | Payee, memo, cleared, delete and duplicate only |
| The person changes the row by hand | A suggestion that no longer applies closes or goes stale, as now |

## Acceptance criteria

1. **Nothing is approved.** Every kind, on a waiting and on an approved row, alone and all together: no `approved` goes from 0 to 1, but for a merge whose removed copy was approved. An
   added row waits. (`core/test/assistant-suggestions.test.ts`)
2. The table under "Applying a category to a waiting row", column by column, and Undo of it. (same)
3. Every kind is suggested, applied, undone and redone; undo restores the rows and reopens the suggestions. (same)
4. Suggesting changes only `proposals`, `events` and a waiting row's guess. (same)
5. With one stale and one refused item among ten, eight apply and two are named. An unexpected error writes nothing. (same)
6. An item rolled back after it showed a hidden payee, then another that uses that payee: the payee is shown. (same)
7. Rows suggested for a category that the same Apply merges away end up in the target. (same)
8. A deleted imported row stays hidden after the next sync and the same file again; undo shows it. The account's difference afterwards equals the outcome shown before. (same)
9. An approved row with a `change` isn't in To review or its count, and still shows the question. (core and web tests)
10. `applySuggestions` is refused to every token, alone and in a batch. View only can read the list. (`server/test/tokens.test.ts`)
11. A read token doesn't see `suggest_changes`; Ask Glen's tools are the same as before. (mcp tests)
12. The screen matches its board at 1440 and 390px, light and dark, and by keyboard. (`screens.test.tsx`, by hand)
13. On 20,000 transactions with 5,000 open suggestions of mixed kinds: the list loads in under 2 seconds, a call of 500 takes under 5, Apply under 10, and the figures after
    unticking one row under 5; with 500 open, under 2. The tick itself shows at once and only the figures wait: they come from really applying everything
    left ticked in a dry run, and a quicker sum of amounts would be wrong for rows inside the starting balance.
    Measured by hand, in the pull request. Over that: stop and ask Opus, with a profile.
14. `pnpm eval --every 1`, `2`, `3` and `5` have zero errors.

## Out of scope

Suggesting payee merges, budget amounts, accounts, unlocking, moving rows between accounts, or changing an existing split; editing a suggestion on the screen; new tools for Ask Glen.

## Decided against

| Idea | Why not |
|---|---|
| A token that changes gmoney directly, with previews and daily limits | More rules and screens than one Apply button, and it did less |
| Applying also approves waiting rows | Choosing a category isn't always the last thing to check on a transaction |
| Keeping the four suggest tools and adding three | The assistant would have to know how gmoney stores each kind |
| All or nothing | One row changed by a sync would block a list of hundreds |
