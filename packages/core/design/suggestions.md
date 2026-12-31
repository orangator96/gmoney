# core: suggestions (proposals)

Fixes to rows themselves (remove, add, mark cleared, link or unlink a transfer) are proposals too, with their own rules: [reconciling.md](reconciling.md).

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## Rules and traps

**Look-alike payees and proposals**
- An import that creates a payee close to an existing one writes a `payee_merge` proposal (`lookalike.ts`, no model). `mergePayees`
  is one undoable action.
- Assistants write only through `proposer` and the internal `proposeSuggestions`, into `proposals`, never a user-owned field.
  Approving the row accepts what's proposed (`approve` applies an open split first); choosing otherwise supersedes it. A rule idea has
  no transaction and is accepted through `acceptProposal`.
- `applyChanges` (`bulk-edit.ts`) is the one undoable action behind Ask Glen's bulk changes.

**Replacing gmoney's own guess** (`guess-rank.ts`; spec `docs/specs/2026-12-31-assistant-replaces-guesses`)
- An outside assistant's category suggestion may take the place of a guess by payee history, money in, the file's category,
  similar rows or gmoney's own model, on a row nobody has approved. Never a choice, a rule, a split, a store order's or
  another assistant's. gmoney's own features still only fill empty rows. The list of replaceable sources is an allow-list.
- While it's open, only the person, a rule, a store order, a bank description that now reads like a transfer, or the same
  assistant again replaces it, closing it in the same action. History and money in never take it back: they did once, which
  would have undone a whole pass of corrections at the next rename or restart.
- Dismissing it gives the row the guess gmoney would make now, worked out again, since payees and history may have moved.
- An assistant finds such rows with `guessedFrom` on `list_transactions`, and may send a whole call of
  `PROPOSAL_LIMITS.itemsPerCall` (500). On 20,000 rows a call of 200 takes about 0.1 s.
- Decided against: replacing a rule's category (the next re-guess would put it back; fixing the rule fixes every row); a
  question under the row instead (two categories to weigh on hundreds of rows that only hold a guess); suggesting by payee
  (it would write on rows the assistant never read); storing the replaced guess (it goes stale, and history keeps it).

**Taking an approval back** (`unapprove`)
- It only sets `approved` to 0. Category, payee, splits, links and order stay, and whatever reads `approved` (To review,
  learning, reports' possible transfers) follows by itself. Refused for starting balances and tracking accounts.
- What approving settled stays settled: proposals, `changed_by_bank` and `needs_review` don't come back. Undo of the approve
  is what restores them.
- Undo or redo that puts an approval back is refused when the row has something to fix first, or the bank changed its
  amount or date since (`checkApproved`): an unapproved row gets no mark for such a change. It is refused too when the payee,
  category or transfer link differs from what it was (`changedSince`), which would approve something the person never saw:
  a re-guess, a store order's or assistant's suggestion, or a transfer linked by itself. It compares values, so a change
  taken back again doesn't count.
- It doesn't set `user_touched`, which would keep the row when its import is undone, and it starts no re-guess. A later
  re-guess of the payee can still change or clear a guessed category, as on any row waiting. Assistants can't do it.

**Changes to a row** (`changes.ts`, kind `change`, the MCP tool `suggest_changes`)
- A payee, category, memo or split for an approved row; on a row still waiting it is a payee or memo only (or a category that
  doesn't exist yet, below), since a category
  there is a guess written on the row and a split is kind `split`. Nothing is written until the person answers: `name` and
  `category_id` hold a new payee and category, `parts` what they would replace, beside the new `memo` (`from`, `to`) and
  `split`. A split excludes a category. On an approved row it isn't kind `split`, which shows in the category cell and is
  taken by approving.
- Whether one is live is derived, never stored: `CHANGE_LIVE` in `txquery.ts`. It doesn't put an approved row in To review:
  the Suggestions screen is where it is found, and its row still shows the question. It is live only while something would still differ and the row holds what it would replace (a split: the same category, no split, no transfer
  link, and the parts still add up to the amount), so a deleted or merged category or a renamed payee can end it with no
  write, and undo brings it back.
- `A`, Approve and bulk Approve take it by sending its id as `approve`'s `changeId`. Every other approval (Ask Glen's
  preview, keeping a dropped pending charge, a bank change) leaves it waiting: a person takes only what they were shown.
  The Change button applies it and approves nothing.
- One is open on a row at a time. A person's own edit of a payee or category it would replace closes it, and so does their own split when the
  change carries a category or a split (`settleProposals`); an edit of another field leaves it. A memo edited by hand doesn't close it: it stays open and is out
  of date, so it asks nothing.
- Accepting marks it accepted first, then runs `applyChanges` with `learn: false` for the payee and category, `setMemo` and
  `split` for the others: only the rows listed are renamed, and no
  name is taught to a bank description or bank payee. A name already known keeps its own capitals, so naming one row never
  respells a payee everywhere. Why: a name learned for a whole description is how a wrong one spreads.
- Kept (dismissed) values are not suggested again for that row, field by field. Ask Glen doesn't get the tool, because
  `propose_changes` has its own preview.

**Applying what assistants suggested** (`assistant-suggestions.ts`, `docs/specs/2026-12-31-assistant-suggestions/`)
- `assistantSuggestions` lists the open ones from MCP clients and Ask Glen (not rule ideas, not gmoney's own guesses);
  `applySuggestions` applies them in one undoable action.
- `suggestionsOutcome` says what applying comes to, from a dry run of the kinds that change figures (`cleared`, `add`,
  `duplicate`, `delete`, the category set, and beside a set what refiles an approved row) plus every ticked suggestion that
  shares a row with one of them, directly or through others, in Apply's order. Running the money kinds alone promised figures
  Apply didn't give: a `link` on the copy being kept runs first and puts the removal out of date. A new kind that changes
  figures or refiles approved rows goes into `MONEY` or `refiles`.
- **Applying never approves.** Agreeing with a suggestion doesn't say the person is done with the row, so a waiting row gets
  its category by `categorize`, never `acceptProposal` or `approve`, and an added row waits (`addTransaction`'s
  `approved: false`, refused over HTTP). The one exception is a merge whose removed copy was approved: that approval was
  already the person's.
- Every version is compared before anything is written, since applying one raises the versions of others. Then each item, and
  the category set as a whole, runs in `Ledger.attempt` (a savepoint) after a fresh stale check; what doesn't fit is left out
  and named, so one changed row doesn't block hundreds. Nothing applied at all is a `ConflictError`.
- Order: `cleared`, `unlink`, `link`, then `change`, `category`, `split`, then `add`, `duplicate`, `delete`. `cleared` is
  first because its stale check compares a row's transfer side, which `link` and `unlink` change.
- The category set runs after all of those: rows suggested for a category that the set merges away are filed first and then
  move with the merge, and a set that deletes a category no longer finds those suggestions waiting on it. Only rows waiting
  for a category the set creates run after it.
- Each account's starting balance is worked out once, after the last item (`startingBalancesOnce`; see
  [accounts.md](accounts.md)). `add` stays before the removals, since its stale check reads dates, the starting balance's among them.

**A category that is only suggested**
- A `change`, on a waiting row too, since there is no category to put on the row: `category_id` null and
  `parts.made = { set, step }`, the step counted from 1. The assistant names it by the `ref` of a `create` in its own open
  set, which the set keeps on the step. The same set sent with other refs replaces the open one.
- The row never offers it (`CHANGE_ID` leaves it out), so `A` and **Change** can't take a category that isn't there.
- Stale is in two halves. The row's (`CHANGE_LIVE`) is checked before the set runs, because a merge in the same Apply may
  move the category the row is under now. The set's (`madeCategory`) is checked after: open waits, accepted gives the id
  `applyCategoryChanges` kept in `parts.made`, and anything else is "Needs <name>". So a row left unticked can still be
  applied once the category exists.
- Applying files a waiting row by `categorize` (the person's pick, not approved) and an approved one as any change.
- While it is open and its set can still make the category, it ranks as an assistant's suggestion does (`madeSuggestion`,
  `guess-rank.ts`): a re-guess or sync leaves the row's guess, and only a rule or the person moves it.
- On a waiting row it is held to what a category suggestion is (rule, chosen category, dismissal, another assistant). The
  assistant's own earlier category or split on the row is superseded and its guess guessed again, so that Apply doesn't
  file the older one first and find the row changed. The guess job passes over a row that has such a change.

**Sets of category changes** (`category-changes.ts`, kind `categories`, `docs/specs/2026-12-30-assistant-category-changes/`)
- A whole set is one `proposals` row, its steps in order in `parts`, because later steps depend on earlier ones. One is open
  per household. Undoing an apply or a dismissal reopens that set and supersedes any suggested since, because the newer
  one was made against what the undo takes back; redo brings it back (`keepOneCategorySet` in `undo.ts`). No step writes on a category until the person runs `applyCategoryChanges`, which runs the usual commands.
- Whether a step still works is found by running it, never stored and never worked out from a graph of what needs what. So a
  step left out turns off exactly those that no longer work.
- The dry runs are `proposer`'s (`categorySetRefusal`, outside `execute`) and `categoryChanges`'.
- The commands run inside `envelopesOnce` (`budget-commands.ts`): the budget is read once, the amounts are followed step by
  step, and the `adjust` moves are written once at the end. Reading it for every step took 47 s for 100 steps on 20,000 rows;
  this takes about 1.5 s. Envelopes, cards and To distribute come out as if the commands had run one by one
  (`budget-rules.test.ts` holds that); only the number of `adjust` moves differs.

**Suggestion caps** (`overLimit`, `PROPOSAL_LIMITS`): an assistant's are on open ones, per origin and per household, with
no daily limit. They are room for one large tidy-up, not rationing, since nothing changes until the person says so. gmoney's own
features (origin `feature`) have one larger cap on open ones, no daily cap, and don't count toward the household's, since
a first run over waiting rows is large. Anything that lists open suggestions has to hold the sum of both caps, and leaves
out kinds it doesn't show in SQL (`listProposals`' `inReview`), before paths and stale reasons are worked out.
