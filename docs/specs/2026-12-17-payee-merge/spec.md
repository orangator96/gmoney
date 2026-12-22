# Suggest merging look-alike payees ("Same as Blue Bottle?")

## Goal

When an import creates a payee that looks like one the user already has ("Starbucks Store" next to "Starbucks",
"Trader Joe S" next to "Trader Joe's"), the new row asks "Same as Starbucks?" in To review. One click on Merge moves
every row, alias and rule to the existing payee and learns the bank descriptions, so future imports land there; Keep
separate means the pair is never suggested again. Everything runs locally with no LLM. The payees page (BACKLOG "A
payees page") reuses the same `mergePayees` command.

## Decisions

- **This builds phase 3's `mergePayees` and the `payees.version` migration** from `docs/specs/2026-12-17-mcp-suggestions/`
  (that phase then reuses them, as its spec says). `renamePayee` and the MCP payee tools stay in that phase.
- **Reuse `proposals`**: kind `payee_merge`, `origin_kind = 'gmoney'`, `origin_name = 'lookalike'`, `payee_id` = the
  new payee (merged away), `other_payee_id` = the existing one (kept, with its name), `name` = the new payee's name
  at creation (history still has it after the payee is deleted), `match_type` = `same | prefix | fuzzy`,
  `confidence` = score, `reason` null (the app writes the sentence). `proposeItems` keeps forcing `mcp`/`feature`, so
  an assistant can never pose as `gmoney`.
- **Only new payees, only on import.** No backfill over existing payees (a household with 2,000 payees would get a
  wall of questions at once; the payees page is the place to tidy old ones). A read-only CLI checks one payee.
- **What already works stays**: `resolvePayee` folds a description into an existing multi-word payee it extends or
  truncates ("BLUE BOTTLE COFFEE SF" → Blue Bottle) without asking. This feature catches what gets past it: one-word
  payees ("Starbucks Store" vs "Starbucks", "Shell Oil" vs "Shell"), names the user typed or renamed (punctuation,
  "The"), typos and lost letters.
- **Direction**: always merge the new payee into the existing one. Renaming the result waits for the payees page.
- **Jaro-Winkler, not trigrams**: payee names are short (5 to 20 letters) and differ by typos, a lost letter or the
  ending; Jaro-Winkler rewards the shared start and is stable on short strings, where trigram overlap is noisy. Extra
  trailing words are handled by the prefix rule instead, and fuzzy only compares names with the same word count.

## Detection (`packages/core/src/lookalike.ts`, new)

`lookalikeKey(name)`: uppercase; `&` between single letters joins (`AT&T` → `ATT`, `H&M` → `HM`), otherwise becomes
` AND `; apostrophes removed; `descriptionKey()`; every run of characters other than A–Z and 0–9 becomes a space; a
leading `THE` dropped; then repeatedly drop the last word while more than one word is left and it is a US state code,
a `CITY_STARTS` word, a 1–2 letter word, a word in `trailing` (below), or a number of 3+ digits (a 1–2 digit number
only when 3+ words remain, so "Forever 21" keeps its 21). `CITY_STARTS` and `US_STATES` are exported from `payee.ts`
instead of copied.

`compareNames(a, b)` on the two keys, first rule that fires:
1. **same**: keys equal → score 1.0.
2. **prefix**: the shorter key's words are the first words of the longer, the extra words are at most
   `prefixMaxExtra`, and either the shorter has 2+ words or every extra word is in `fillers` → score 0.95.
3. **fuzzy**: same word count, both keys at least `fuzzyMinLetters` letters, and Jaro-Winkler (prefix scale 0.1, up
   to 4 characters) ≥ `fuzzyMin` → score = JW rounded to 3 decimals.

Neither key may have fewer than `minLetters` letters; number words must match in every rule ("Forever 21" ≠ "Forever 22").

```ts
export const PAYEE_LOOKALIKE = {
  minLetters: 3,
  fuzzyMin: 0.92,
  fuzzyMinLetters: 6,
  prefixMaxExtra: 2,
  fillers: ["OIL", "COFFEE", "CAFE", "TEA", "AND", "RESTAURANT", "GRILL", "PIZZA", "BAKERY", "MARKET", "SUPERMARKET", "PHARMACY", "STORE", "STORES", "SHOP"],
  trailing: ["INC", "LLC", "CO", "CORP", "COMPANY", "LTD", "USA", "STORE", "STORES"],
  maxPerBatch: 50,
} as const;
```
No `GAS` or `FUEL` filler on purpose: "Costco Gas" and "Costco" are different spending.

`findLookalike(db, payeeId)`: the best candidate among other payees with at least one non-deleted, non-transfer-like
row, never `Starting Balance`; skips a pair whose dedupe key already has an `open` or `dismissed` proposal. Order:
score desc, then name `COLLATE NOCASE` asc, then id. Read-only; returns `{ payeeId, name, kind, score } | null`.

`proposeLookalike(ledger, payeeId, txId)`: writes one `payee_merge` proposal for the best candidate (one per new
payee) through `insertRow`, event `proposal.created` with `kind`, `transaction_id`, `payee_id`, `other_payee_id`,
`origin_kind`, `origin_name`, `match_kind`, `score`. Dedupe key: sha256 of `payee_merge` + the two ids sorted. Skipped
when `PROPOSAL_LIMITS.openPerHousehold` open proposals already wait.

**Importer** (`importer.ts`): `resolvePayee` returns `{ id, created }`; `createTransaction` and the bank-update re-derive
record `ctx.newPayees.set(payeeId, txId)` when `payee_by` is `name` and the payee was created by this call. After
`pairTransfers`, for up to `maxPerBatch` new payees in creation order: skip when the row is deleted, transfer-like,
transfer-linked or a starting balance; else `proposeLookalike`. Candidates include payees created earlier in the same
batch. Nothing on a transaction changes.

## Merge (`packages/core/src/payee-merge.ts`, new; command in `commands.ts`)

`mergePayees { id, version, intoId }`, one action, every write through `insertRow`/`updateRow`/`deleteRow`:
1. Both exist, differ, neither is `Starting Balance`; `payees.version` must equal `version` (409 otherwise).
2. Every transaction with `payee_id = id`, deleted ones too (foreign key): `payee_id = intoId`, event
   `transaction.payee_merged` (extra `from_id`, `into_id`). `user_touched` is not set: a merge relabels, it isn't a
   hand edit, so undoing an import still removes its rows.
3. Aliases of `id` → `intoId` (`payee.alias_merged`); every distinct `descriptionKey(bank_description)` of the moved
   rows without an alias gets one to `intoId` (`payee.alias_learned`). A key aliased to a third payee is left alone.
4. Rules whose `set_payee` equals the old name (case-insensitive) → the target's name (`rule.payee_merged`).
5. Proposals naming `id` in `payee_id` or `other_payee_id`: open ones `superseded`; in all of them that column is set
   to null (foreign key), so the payee can go.
6. `deleteRow("payees", id, "payee.merged", { extra: { into_id } })`.
7. `reguessWaiting(ledger, { onlyKey })` per learned key, so waiting rows pick up the target's default category.

`acceptProposal` for `payee_merge`: marks it `accepted` first, then runs `mergePayees` with the payee's current
version; one action, so one Undo restores the payee, rows, aliases, rules and the open proposal. Keep separate is the
existing `dismissProposals { ids: [id] }`. `staleReason` for `payee_merge`: either payee id is null or gone ("one of
the payees was merged or removed"), or the new payee has no non-deleted rows ("nothing uses that payee any more").

`settleProposals`: `categorize` and `split` leave `payee_merge` alone; `approve` and `gone` supersede it as they do
every kind; `setPayee` on the row (new `{ how: "payee" }`) supersedes the row's `payee_merge`.

## Schema and API changes

- Migration 18: `ALTER TABLE payees ADD COLUMN version INTEGER NOT NULL DEFAULT 1; ALTER TABLE payees ADD COLUMN updated_at TEXT;`
  `ledger.updateRow` adds `payees` to its versioned tables.
- Bundle `RULES.payees`: `version: "keep"`, `updated_at: "stamp"`. No new event data keys outside `SAFE_KEYS` or the
  id pattern (`from_id`, `into_id`, `payee_id`, `other_payee_id` are ids; `match_kind`, `score` are safe).
- `Command` gains `{ type: "mergePayees"; id: string; version: number; intoId: string }`, accepted by `/api/commands`.
  Proposals are still created only by core; `proposeSuggestions` stays internal.
- `ProposalView` (and `GET /api/review` proposals, MCP `projectProposal`, masked) gains `payeeId`, `payee`,
  `otherPayeeId`, `otherPayee`, `matchType`. `reviewCounts.proposals` leaves out `payee_merge` (the row is
  already counted in To review).
- `undoBatch` deletes a `proposals` row only while it is `open`, so a Keep separate survives undoing the import.
- CLI: `gmoney payees lookalike <name>` prints the best candidate and rule, or "none". Read-only.
- History (`history.ts`, `HistoryEntry` in `types.ts`): `proposal.created` for `payee_merge` → `proposed` with
  `otherPayee` ("Glen asked: same as Starbucks?"); `proposal.dismissed` → `proposal_dismissed` ("You kept them
  separate"); `transaction.payee_merged` → new `payee_merged { from, into }` ("You merged Starbucks Store into
  Starbucks"); `proposal.accepted` for `payee_merge` hidden on purpose (the merged line says it). `names.payee` falls
  back to the name in the payee's `payee.merged` event (`undo.row.name`) so older lines keep it. `payee.merged`,
  `payee.alias_merged`, `rule.payee_merged` aren't transaction events (for the payees page later).

## App

Transactions board first (`docs/mockups/Transactions.dc.html` and `TransactionsRail.dc.html`, made-up merchant): in
the payee cell, under the name and bank line, the duplicate pattern's inline question: "Same as Starbucks?" with
**Merge** (primary small) and **Keep separate** (small). The category cell stays usable. Tooltip: "Both start with
Starbucks" (prefix), "Same name once store numbers and places are dropped" (same), "Spelled almost the same" (fuzzy).
Toasts: "Merged into Starbucks. Future rows will use it." and "Kept separate"; both undoable. Only on unapproved rows
with an open, non-stale proposal. No Glen picture (dense view), no new shortcut.

## Edge cases

- **Rule- or alias-named rows, prefix-folded payees**: never asked (not a new payee).
- **Transfers and starting balances**: never asked; candidates need a non-transfer-like row.
- **Two new look-alikes in one batch**: the second is compared with the first; each pair is asked once.
- **Many new payees** (first import of a year): at most 50 questions per batch, plus the household cap.
- **Keep separate, then the same name again**: no new payee is created, so no question; the pair stays blocked while
  the proposal is `dismissed`. Undoing Keep separate reopens it (status is read from the table, which undo restores).
- **The user renames the row first**: `setPayee` supersedes; stale proposals hide on the row.
- **Merge, then undo**: one action; a row changed since (bank update, edit) makes undo refuse as for any action.
- **The target is later merged again**: the proposal's ids go null; history uses `name` and the `payee.merged` fallback.
- **Import undone**: open proposals go with it; payees are kept as today.
- **Scorecard**: detection only writes `proposals`; `pnpm eval` stays at zero errors at `--every 1/2/3/5`.

## Acceptance criteria

1. `compareNames` (`packages/core/test/lookalike.test.ts`) matches: "Starbucks Store 1234"/"Starbucks" (same),
   "Blue Bottle Coffee Sf"/"Blue Bottle" (prefix), "Whole Foods Market"/"Whole Foods" (prefix), "Shell Oil 57444"/"Shell"
   (prefix, filler), "Peets Coffee & Tea"/"Peets Coffee" (prefix), "The Home Depot"/"Home Depot Inc" (same),
   "Trader Joe S"/"Trader Joe's" (fuzzy), "Starbuck"/"Starbucks" (fuzzy). Does not match: "Amazon Prime"/"Amazon",
   "Target Optical"/"Target", "Costco Gas"/"Costco", "Safeway"/"Safelite", "Burger King"/"Burger Barn",
   "Forever 21"/"Forever 22", "Bp Oil"/"Bp" (under 3 letters).
2. With "Shell" present, importing "SHELL OIL 57444 SAN JOSE CA" creates one open `payee_merge` proposal on that row
   with origin `gmoney`/`lookalike`; a rule- or alias-named row, a transfer-like row, and a second import of the same
   description create none; equal scores pick the name first alphabetically (`packages/core/test/lookalike.test.ts`).
3. `mergePayees` moves rows (including deleted), aliases, rule payees, learns keys, supersedes and nulls proposals and
   deletes the payee; the next import of the old description lands on the target; a stale version returns 409
   (`packages/core/test/payee-merge.test.ts`).
4. `acceptProposal` on a `payee_merge` is one action; `undoAction` restores the payee, every row, alias, rule and the
   open proposal exactly (table diff before and after; same file).
5. After `dismissProposals`, `findLookalike` never returns that pair; undoing the import keeps the dismissed row (same).
6. History shows "Glen asked: same as Shell?", the merged line with the old name after the payee is gone, and "You
   kept them separate" (`packages/core/test/history.test.ts`).
7. A debug bundle of a household with a merge and proposals builds (`packages/fileimport` bundle test).
8. `/api/commands` runs `mergePayees` and still refuses `proposeSuggestions` (server test).
9. To review shows the question in the payee cell; Merge and Keep separate work and undo with Ctrl/Cmd+Z (manual check
   against the board).
10. `pnpm typecheck`, `pnpm test`, `pnpm eval` at `--every 1/2/3/5` with zero errors (CI).

## Out of scope

- Backfill over existing payees, renaming payees (`renamePayee`), choosing which name survives, unmerging other than
  Undo: the payees page.
- MCP `suggest_payee_merge` / `suggest_payee_rename` (mcp-suggestions phase 3, which reuses this).
- LLM or `similar`-model payee matching; matching across households.

## Open question for the owner

Approving a row without answering supersedes its question (as approve does for every proposal), so a fast "Approve
all" drops the merges unasked. Alternative: keep it open and list it on the payees page later. This spec takes the
first.
