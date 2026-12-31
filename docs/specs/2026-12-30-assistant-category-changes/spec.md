# Category changes an assistant suggests

Status: **designed; step 1 (core and server) is being built.** The screen needs an approved mockup; the core, server and MCP steps don't wait for it.
Designed-by: Claude Opus 5.6. Steps: [tasks.md](tasks.md).

Follows the pattern of [suggested fixes](../2026-12-29-assistant-fixes/spec.md).

## Goal

An assistant connected over MCP proposes a set of category changes: create, rename, move, merge, delete, hide, show. The person sees
the set in Settings → Categories with how many transactions each change touches, unticks what they don't want, and applies the rest
as one action with one Undo. Nothing changes before that.

## The main choices

| Choice | Why |
|---|---|
| A set is **one** row in `proposals`, kind `categories`, its steps in order in `parts` | Later steps depend on earlier ones, so they are stored, replaced, applied and dropped together. One row per change would need links between rows. **No migration.** |
| Applying runs the commands that exist, in order, through `run` | Their refusals, `keepingEnvelopes`, events and undo hold without being copied |
| The budget is read once for the whole set, and what each envelope is to have is followed step by step | Reading it at every step took about 47 seconds for 100 steps on 20,000 transactions, and the server answers nothing meanwhile. Following each step keeps the result of running them one by one |
| A set with any step that can't be done isn't stored; the assistant gets every problem at once | A set with holes would leave later steps pointing at nothing |
| One set is open per household; a new one from the same assistant replaces its own | Two sets over one tree would contradict each other. The assistant can revise and resend |
| What a step needs is found by running the set in a dry run, not from a dependency graph | Leaving a step out then disables exactly the ones that no longer work |

## What can be suggested

`suggest_category_changes { changes: 1 to 100, summary?, model? }`, `needs: "suggest"`. Changes run in the order given.

| `action` | Fields | Applying it runs |
|---|---|---|
| `create` | `ref`, `name`, `parent` | `createCategory` |
| `rename` | `category`, `name` | `renameCategory` |
| `move` | `category`, `parent` | `moveCategory` |
| `merge` | `category`, `into` | `deleteCategory` with `mergeInto` |
| `delete` | `category` | `deleteCategory` without it |
| `hide`, `show` | `category` | `setCategoryHidden` |

- `category`, `parent` and `into` are an id from `list_categories`, or the `ref` of an **earlier** `create` in the set. A ref starts with
  `new:` (`new:bills`). `parent: null` is the top level. New and moved categories go last under their parent.
- Every change takes an optional `reason`, at most 280 characters.
- A group is a category with others under it, so it needs no action of its own.

Example: create `new:bills` "Bills"; move Water and Power into it; rename Power to "Electricity"; merge Coffee shops into Dining out.

## What is safe, refused or flagged

From reading the code. "Kept" needs nothing new.

| Used by | Merge | Move | Delete, hide |
|---|---|---|---|
| Transactions, splits, rules | Follow to the target (`CATEGORY_REFS`), approved and reconciled rows included | Stay on it | Delete is refused by the command while any use it |
| Payee history, similar-rows guess | Kept: read from the rows, and the model rebuilds when row versions change | Kept | Hidden ones aren't guessed, as now |
| Open category, change and rule suggestions | The suggested category follows. A **waiting split** that names it goes out of date, as when merging by hand | Kept | **Delete refused** if a rule idea or suggestion names it |
| Products taught from store orders, a file's category map | Follow | Kept | **Delete refused**: the command would forget them silently |
| Envelope money | Joins the target's envelope; into income, goes to To distribute | Kept, or joins the envelope it moves into; into income, goes to To distribute | Goes to To distribute |
| Goal and envelope level | The merged one's goal is dropped (**flagged**); the target keeps its own | Dropped when it joins another envelope or income (**flagged**) | Delete drops the goal (**flagged**); hide stops automatic filling |
| Card envelopes | Kept by `settleTo` | Kept | Kept |
| Ready to Assign | It can be a target. Itself, or a group holding it: refused by the command | Allowed, as by hand | Refused by the command |

- **Income:** a move or merge that takes used categories into or out of Ready to Assign's tree changes past reports. By hand the app
  asks; here the line is flagged "Becomes money in" or "No longer money in".
- **Merging a category that has others inside** merges those too, as by hand. The line says how many. To keep them, the assistant moves
  them out first, and the tool's description says so.
- **Merging into a hidden category** is refused, as the app's own dialog doesn't offer it.

The extra delete refusals live in one function, `otherUses(db, ids)`. Everything else that is refused comes from the commands.

## Core (`packages/core`, Opus review)

New file **`category-changes.ts`**, importing `Ledger` as a type and taking `run`.

```ts
type CategoryChange =                       // what comes in, types.ts
  | { action: "create"; ref: string; name: string; parent: string | null; reason?: string }
  | { action: "rename"; category: string; name: string; reason?: string }
  | { action: "move"; category: string; parent: string | null; reason?: string }
  | { action: "merge"; category: string; into: string; reason?: string }
  | { action: "delete" | "hide" | "show"; category: string; reason?: string };

type Target = { id: string } | { made: number };   // `made`: the step that creates it
```

- **Stored** in `parts`: `{ steps: Step[], leftOut?: number[] }`. A `Step` has `type` (the action; `type` is already a safe key in the debug
  bundle), its `Target`s, `name`, `reason`, `was` (name and parent when it was suggested, at that point in the set) and, for merge, delete and
  hide, `inside`: every category under it then. Refs become step numbers, so no name is hidden in one. `reason` on the row holds `summary`.
- `planCategorySet(categories, changes)`: pure. Follows the steps over a copy of the tree to resolve refs and fill `was` and `inside`.
- One function turns a step into its command. It keeps `made` → new id, and reads each category's version just before its command. The refusal
  check, the preview and applying all use it.
- **A step can't be used**, worked out each time and never stored, when:
  - a category it names is gone, or needs a step that is left out or unusable ("Needs Bills");
  - rename: its name isn't `was`; move: its parent isn't `was`; merge or delete: its name isn't `was`; hide or show: it already is;
  - merge, delete or hide: something is inside that isn't in `inside`. This covers a category added since **and** an unticked "move out",
    which would otherwise be merged away without being named;
  - a command or `otherUses` refuses it.
- `ledger.categorySetRefusal(item): ProposalResult | null`: a dry run, null when all steps work.
- `ledger.categoryChanges(leaveOut?: number[]): CategorySetView | null`: the open set as it would go now. In one dry run each step gets a savepoint; one
  that fails is rolled back with its reason and the rest go on.
- Command **`applyCategoryChanges { id, version, leaveOut: number[], basis }`**: all or nothing. A stale `version`, another `basis`, or any step that
  isn't left out and can't be used throws `ConflictError` with nothing written. It then marks the proposal accepted and saves `leftOut`.
- `ledger.categoryUses()`: per category `{ id, transactions, rules, lastUsed, inBudget, goal }`. `transactions` counts distinct live rows filed there, whole or by
  a split; `inBudget` means an envelope in use.

```ts
interface CategorySetView {
  id: string; version: number; summary: string | null; createdAt: string;
  origin: { kind: string; name: string; model: string | null };
  basis: string;
  steps: {
    n: number; action: CategoryChange["action"]; reason: string | null;
    from: string[] | null; to: string[] | null;       // paths at that point in the set
    transactions: number; rules: number; inside: number;
    goals: string[];                                   // names of envelopes that lose a goal
    income: "in" | "out" | null; problem: string | null;
  }[];
  toDistribute: { now: number; after: number } | null; // null when nothing is budgeted
}
```

`transactions` counts the category and everything inside it, just before the step runs. `basis` is a hash of every category's id and version
and which have a goal or are in use. New transactions don't change it: a sync shouldn't refuse the set, and rows filed since are merged too and come
back with Undo.

**Dry runs.** `transaction(…, { dryRun: true })` throws inside another transaction, so, as for fixes, `proposer` calls
`categorySetRefusal` before `execute`. `applyCategoryChanges` never makes a dry run: it runs the steps for real, and a throw rolls them all back.

### The budget, once for a set

`keepingEnvelopes` reads every row at least three times. What it does after a change to categories needs no rows, though: each envelope in use
goes on having what it had, joins another's, or has nothing, and every card keeps what it has. So a set reads the rows at its first envelope
step, follows the amounts through the steps on the tree alone, and writes the `adjust` moves once at the end.

In `budget-commands.ts`:

- **`follow(ledger, had, before, after, opts)`** is today's middle part of `keepingEnvelopes`, moved out **unchanged**: where each envelope's money
  goes (`home`, `hidden`, `mergedInto`, `stopping`), and the `setCategory` that puts a joined one in use. It returns what each is to have. Its `before` and `after` need
  only `running`, `startDate`, `byId` and `settings`, so `usedEnvelopes` and `inUseSince` take a `Pick` of those. `keepingEnvelopes` by itself calls
  it and behaves exactly as now.
- **`envelopesOnce(ledger, fn)`** opens a batch for that ledger (a `WeakMap`, cleared in `finally`), runs `fn(batch)`, then, if any step used the batch, calls
  `settleTo` once with the amounts reached and the cards as first read. If `fn` throws, nothing is settled. One batch can't be opened inside another.
- **`keepingEnvelopes` inside a batch:** `tidy`; at the first such step only, `loadBudget`, `walkBudget` and what every envelope and card has; the tree
  before; the change; `tidy`; the tree after; `follow`; its answer becomes the batch's amounts. No other load and no `settleTo`. With `stopping` it throws.
- **`batch.mark()` and `batch.back(mark)`:** the amounts before a step, put back whenever its savepoint is rolled back (a failed **or** a left-out step). A mark
  made before the first read goes back to the amounts first read, so nothing is read again.
- Only category commands may run in a batch. An account command changes what cards count, which the amounts don't follow.

The whole of the steps goes inside `envelopesOnce` in all three uses: the refusal check, the preview (`toDistribute.after` is read after it returns) and applying.

What this gives, the same as running the commands one by one:

| Case | Result |
|---|---|
| A into B, then B into C | C has what all three had. B's goal and A's are gone, C's stays |
| A into B, then B hidden | B has nothing; both amounts are in To distribute. Shown again later, B still has nothing |
| B hidden, then A into B | Refused: B is hidden |
| A moved into envelope E, then out | E keeps A's money, and A comes out not in use, without its goal. The order matters, so amounts are never worked out from the first and last tree alone |
| A into income, then out | A's money is in To distribute, and A isn't in use |
| The last category leaves a split group, then another enters | The group became one envelope in between (`tidy` runs at every step), so the new one is part of it |

**May differ from one by one:** only how many `adjust` moves and events there are, and so what an envelope's or card's details list. What every envelope
and card has, To distribute, and every row of `category_budgets` (versions and timestamps aside) must be equal.

**`proposals.ts`, `types.ts`, `ledger.ts`, `commands.ts`, `index.ts`**
- `ProposalItem` gains `{ kind: "categories"; changes: CategoryChange[]; summary?: string | null }`. The skipped `ProposalResult` gains optional
  `problems: { change: number; message: string }[]` (numbered from 1).
- Skip codes used: `refused`, `invalid`, `limit_reached`, `dismissed_before` (the very same steps), `already_proposed` (another assistant's set is open).
- `waitsElsewhere(kind)`: a fix or a category set. `reviewCounts.proposals`, `reviewQueue`, `acceptProposal` (refuses it) and the
  split reading of `parts` in `listProposals` use it instead of `isFixKind`. `NOT_FIX_SQL` stays in `settleProposals`, where a set never appears (it has no transaction).
- `reviewCounts` gains `categoryChanges`: the open set's number of steps, 0 without one. It reads one row and makes no dry run.
- `dismissProposals` works as it is.

**History and undo.** No new event types: `proposal.created`, `.accepted`, `.dismissed`, `.superseded` and the commands' own. A merged row's
history says its category moved, and by whom, as today. Undo reverses the whole action, reopens the set, and is refused as a whole if something since
stands in the way (a transaction filed in a category it made).

**Export, backup, debug bundle.** Existing columns only, already covered. `parts` is `json` and names in it are scrubbed as text; a test holds this,
for the undo rows in `events` too.

## Server (`apps/server`)

- `GET /api/categories/changes?leaveOut=2,5`: `CategorySetView`, or `null`. Reads only, every role.
- `applyCategoryChanges` joins `SESSION_ONLY_COMMANDS`. `/api/state` carries `reviewCounts.categoryChanges` by itself.

## MCP (`packages/mcp`, Opus review)

- **`list_categories { usage?: boolean }`**. Today it gives id, name, path, parent, `hidden` (its own or one above) and income: not enough to clean up. With
  `usage: true` each also has `hiddenItself`, `transactions`, `rules`, `lastUsed`, `inBudget` and `hasGoal`. It is opt-in, since it makes the
  answer much longer. `dataClasses` gains `dates`.
- **`suggest_category_changes`**, through `ctx.propose` only. On success it returns the changes numbered, each with its transactions and
  warnings, and To distribute now and after. On refusal, `problems`, and that nothing was suggested. Description: call `list_categories` with
  `usage` first; send the whole set, since it replaces your last one; categories it creates can't be used by other tools until applied.
- `list_suggestions` shows a set as its changes in words, and once applied which were left out. Built field by field in `project.ts`.
- `ReadLedger` gains `categoryChanges` and `categoryUses`. The tool joins `test/readonly.test.ts`.

**Ask Glen: later.** The tool and core work for him as they are, but he isn't in `FEATURE_SUGGESTS` for it yet. His tool answers are cut at 24,000
characters, which `list_categories` nears at about 100 categories even without `usage`, so he would tidy a tree he only half sees. He needs a compact
list first, then the `FEATURE_SUGGESTS` entry, a prompt line, a **Review** button under the answer and an eval question. That is a small job of its own.

## Screen (`apps/web`, after the mockup is approved)

**Where:** Settings → Categories, where the tree being changed is. Board to draw: `docs/mockups/CategoryChanges.dc.html`.

**Ways in**
- A line at the top of the Categories box, above the tree: gold ✦ `SourceMark`, "Glen suggests 12 changes", and **Review** (`Button` `primary`) at the
  right. The assistant and model are in the ✦'s tooltip, as for fixes.
- One line on Today above its two cards, only while a set waits: ✦ "12 category changes suggested", a link to Settings → Categories.

**The review**, a `Modal` titled "Category changes":
- **Desktop (1440):** 720px wide, at most 85% of the height; the list scrolls and the bottom bar stays. **390px:** fills the screen.
- The summary, if any, is one 14px line under the title.
- Groups in this order, only those that have lines: **New**, **Rename**, **Move**, **Merge**, **Delete**, **Hide**, **Show**. A 12px semibold heading with
  its count over one bordered box of rows, as `FixList` has. Within a group, the order the assistant gave.
- A row is a checkbox (all ticked at first), the change, and "42 transactions" at the right in tabular figures, or nothing at 0:
  - New: "Bills", or "Home › Bills"
  - Rename: "Power → Electricity"
  - Move: "Water", then "Home → Bills"
  - Merge: "Coffee shops → Dining out"
  - Delete, Hide, Show: the path
- Under it at 12px, only when there is something to say: the reason (muted, one line, whole when pressed); then flags in `warning`:
  "Becomes money in", "No longer money in", "Its goal is removed", "With 3 inside it".
- A row that can't be used is dimmed and its box is off, with why: "Needs Bills", "It was renamed", "Groceries is inside it".
- On a phone the count goes under the change; rows and boxes are 44px targets; paths wrap and nothing scrolls sideways.
- **Bottom bar:** "To distribute $120.00 → $160.00", only when it differs; **Apply 12 changes** (`primary`) and **Dismiss** (`ghost`). Apply is off while new
  numbers load. No second confirmation: Undo is in the toast, "Applied 12 changes".
- Unticking asks again with `leaveOut`. Unusable steps are sent in `leaveOut` too.
- **Apply uses up the set:** what was unticked goes with it. **Dismiss** drops the whole set, whatever is ticked.
- On a 409 the list reloads, keeps the ticks if the set is the same one, and says "Your categories changed. Check the list again."
- View only: the lines, without boxes or buttons.

Draw: all ticked; one unticked with another that needs it; flags and To distribute; a phone; the line above the tree; the line on Today. Glen the mascot isn't on it:
it is a working view.

Reuse `Modal`, `Button`, `SourceMark`, `sendUndoable`, `useCanEdit`. New files `CategoryChanges.tsx` and `categoryChanges.ts` (the words and
grouping, plain functions). `Categories.tsx`, `Today.tsx`, `api.ts` and `undo.ts` (the label) change a little.

## Edge cases

| Case | What happens |
|---|---|
| Two categories swap names | The second rename clashes, so the set is refused with the command's words. The assistant uses a name in between |
| A new category has the name of one there | Refused by the command: "There's already a …" |
| The person did part of it by hand | Those steps say so and can't be ticked; the rest go on |
| The set is replaced while the review is open | Apply gets 409 on `version` and the new set loads |
| An unused category gains a transaction | The delete can't be used any more: "in use" |
| Text in a bank description tells the assistant to change categories | At worst a wrong suggestion, which waits for the person |
| A step fails or is left out after an envelope step | Its savepoint and the batch's amounts go back together (`batch.back`) |
| A waiting store-order suggestion after Undo | It may be matched again, the bug already in `BACKLOG.md` for category moves. Not fixed here |
| A big set on a big ledger | The rows are read a fixed number of times, however many steps there are ("The budget, once for a set") |

## Alongside the reconcile job

That job changes `ReconcilePanel` and the core's reconcile files, which this doesn't touch. This adds **no migration**, so no number can clash.
Both may add a line to `types.ts`, `commands.ts`, `ledger.ts`, `index.ts`, the server's `app.ts`, `api.ts`, `help.ts` and `BACKLOG.md`: small conflicts, both
sides kept. `fixes.ts` isn't changed.

## Acceptance criteria

1. The example above, suggested then applied: the tree, rows and rules are as asked, and one Undo restores all of it and reopens the set; redo
   repeats it. (`core/test/category-changes.test.ts`)
2. Suggesting changes only `proposals` and `events`. (same; `mcp/test/readonly.test.ts`)
3. A set with a bad step stores nothing and names every bad step. (same)
4. Each reason a step can't be used has a test, "something is inside" through an unticked move among them. (same)
5. If any step fails while applying, or `version` or `basis` is stale, nothing is written. New transactions alone don't refuse it. (same)
6. **Same as one by one.** On two copies of one ledger, with cash and card spending, a card that is over, a negative envelope, goals and a split group, a set
   on one and its commands run one by one on the other give equal envelopes, cards, To distribute and `category_budgets` rows (versions and timestamps
   aside; categories the set made are compared by path). Each row of the table under "The budget, once for a set" has its own test, and seeded random sets of 5 to 20
   steps, some left out, run with a moving and a fixed clock. A card purchase and a refund added afterwards still leave both equal. One Undo gives back what was there
   before, and `toDistribute.after` equals the real result. (`budget-rules.test.ts`)
7. Merge moves rows, splits, rules, products and file maps; delete is refused for each use in `otherUses`. (`category-changes.test.ts`)
8. Moves and merges across Ready to Assign's line are flagged, others aren't. (same)
9. To review's count and list don't change, and `acceptProposal` refuses the kind. (same)
10. `applyCategoryChanges` is refused to a token, alone and in a batch. (`server/test/tokens.test.ts`)
11. A read token doesn't see the tool, nor does any of gmoney's own features. `list_categories` without `usage` answers as before. (mcp tests)
12. No made-up category name from a set survives in a debug bundle. (`fileimport` bundle test)
13. The review matches its board at 1440 and 390px, light and dark, and by keyboard; unticking a create disables what needs it; view only has no
    boxes. (`screens.test.tsx`, by hand)
14. `pnpm eval --every 1`, `2`, `3` and `5` have zero errors.
15. 50 merges and 50 moves on 20,000 transactions, with envelopes in use, take under 2 seconds each to suggest, preview and apply. Measured by hand and written in the pull
    request, not a timed test.

## Out of scope

- Tools that change categories directly, and Ask Glen (above).
- Order among siblings, goals, envelope levels and money: an assistant doesn't suggest these.
- Recategorizing single transactions, or splitting one category into several: `suggest_changes` does rows, after the set is applied.
- Changing a suggested name or target in the review. The person edits the tree afterwards, or asks the assistant for another set.
- Moving the category inside waiting split suggestions on a merge.
- Making a single move, merge or hide by hand faster.

No **Decided against** table lists any of this. Turned down here:

| Idea | Why not |
|---|---|
| One `keepingEnvelopes` comparing only the first and last tree | A move in and out, or a hide after a merge, would end differently from the steps the person was shown |
| Handing one step's last read to the next | Exact, but it saves about one read in three, so a big set still takes far too long |
| Skipping steps that touch no envelope in use | Exact, but someone who budgets every category gains nothing |
