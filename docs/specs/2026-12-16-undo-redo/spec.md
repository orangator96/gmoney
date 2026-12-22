# Undo and redo

## Goal

Every change the user makes (category, approve, payee, memo, splits, cleared, edits, adds and deletes of hand-entered
rows, transfers, suggestions, rules, accounts, a bulk action as one step) can be undone with Ctrl/Cmd+Z or the Undo
button on its toast, and redone with Shift+Ctrl/Cmd+Z (Ctrl+Y too). Undo never overwrites a newer change: when a sync
or another tab changed what the action changed, gmoney says so and changes nothing. Deleting a hand-entered row no
longer asks for confirmation; it offers Undo instead.

## Decisions

- **Grouping lives on the event.** New column `events.action_id`. Every event written while one user action runs
  carries the same id. The client sends the id in an `x-gmoney-action` header (a UUID it generates per user motion),
  so "pick a category and approve" (two `/commands` calls) and a 2,000-row bulk action (four `/commands/batch`
  chunks) are each one action; without the header the server makes a fresh id per request. Subscriber follow-ups,
  imports and syncs never carry one, so they are never undone by this (imports keep "Undo last import").
- **The stack is per browser tab, on the client; the undo itself is on the server.** The server keeps no stack, only
  the events. The tab keeps `{ actionId, label }` lists in `sessionStorage` (survives a reload, cleared on a household
  switch, capped at 100). Ctrl+Z in one tab never undoes another tab's work, which matters with no login: one
  household can be open in several browsers.
- **Undo is a command that writes its own action; redo is undoing the undo.** `undoAction { actionId }` reverses the
  action's recorded changes newest first, as a new action U, and returns U. Redo = `undoAction { actionId: U }`. Each
  action can be undone once (a second try is 409 `already_undone`), so the chain stays simple: Ctrl+Z pops X from the
  undo stack and pushes U onto the redo stack; redo pops U, undoes it as R, and pushes R onto the undo stack. Any new
  action (one that returns `undoable: true`) clears the tab's redo stack.
- **A newer change is a field-level difference, checked for every row first, all or nothing.** For each reversible
  event: an update conflicts when any column it wrote no longer holds the value it wrote (`after`), or the transaction
  has since been deleted or merged and the action didn't do that; an insert conflicts when the row's current columns
  differ from what was inserted (version and updated_at ignored) or something outside the action now references it
  (a bank record matched the hand-entered row, a suggestion points at it, a transaction was added to the new account:
  the delete fails a foreign key); a delete conflicts when the row is back. Any conflict: nothing is written, 409
  `undo_conflict` with the transaction ids that changed. A sync that only posted the row or updated bank fields doesn't
  block undoing its category; a sync that changed the same field does. Because the stack is last-in first-out, a later
  action by the same tab has already been undone (fields restored) before an earlier one is checked.
- **How each kind of change is reversed** (all through the ledger's recorded writers, so the reversal is itself
  undoable): update → `updateRow` with the old values (version bumped); insert → `deleteRow`, which keeps the whole
  row in its event, for every table including transactions and accounts (undoing an add means it never happened);
  delete → insert the recorded row; payees are never removed (as `undoBatch` does). Undoing a delete of a hand-entered
  row is the reverse of its `deleted: 1` update plus the transfer unlinks `retireLinks` recorded, so the row returns
  with its version bumped and its links if the other side is still free. Starting balances aren't recomputed: the
  recorded `transaction.starting_balance_adjusted` updates are reversed like any other.
- **Recorded as events, shown in history.** Each reversing write is a `undo.applied` event with
  `{ undoes: <seq>, of: <the original type>, redo: <bool> }` besides the usual `after`/`undo` (undoing an
  `undo.applied` copies its `of` and flips `redo`), then one `action.undone` marker (entity `action`, entity_id the
  undone action id, data `{ events: n }`). The details panel shows one line per undo per transaction: "You undid:
  categorized as Groceries" or "You redid: …", rendered from the entries the reversed events would produce.

## Affected files

- `packages/core/src/migrations.ts`: migration 11.
- `packages/core/src/ledger.ts`: `transaction({ actionId })`, `appendEvent` writes it, `execute(cmd, actor, actionId?)`
  returns `{ seq, result, actionId, undoable }`; `insertRow` records the inserted row (`undo.row`); a `pk` option on
  `insertRow/updateRow/deleteRow` (default `id`); `deleteRow` takes `extra`; `toEvent` adds `actionId`;
  `payeeSetByUser` becomes undo-aware; `transactionDetail` reports `mergedInto` only for a deleted row.
- `packages/core/src/undo.ts` (new): `undoAction(ledger, actionId)`, the conflict check and the reversal.
- `packages/core/src/commands.ts`: `undoAction` case; every write in a command path goes through the recorded
  writers: `categorize` deletes splits with `deleteRow` (today a raw `DELETE`), `setPayee` learns the alias with
  `insertRow/updateRow` on `payee_aliases` (`pk: "key"`, event `payee.alias_learned`), `createAccount` inserts
  `starting_balance_from` with the account instead of a raw `UPDATE`.
- `packages/core/src/importer.ts`: the `transfer.declined` check (line ~786) becomes undo-aware.
- `packages/core/src/history.ts` and `types.ts`: `undo.applied` mapping, entry kinds `undone`/`redone`; the
  `undoAction` command type; `actionId` on `LedgerEvent`.
- `packages/fileimport/src/bundle.ts`: `RULES.events.action_id: "keep"`; `SAFE_KEYS` gains `op table pk of`.
- `apps/server/src/app.ts`: the header on `/commands` and `/commands/batch`; both responses add `actionId`, `undoable`.
- `apps/web/src/undo.ts` (new): the per-tab stack. `apps/web/src/api.ts`: header, `undoAction`. `App.tsx`: `run`,
  `batch` and the bulk path pass one action id and push the result; toast gets an Undo button; global key handler.
  `Transactions.tsx` (bulk chunks share one id), `AddRow.tsx`, `AddAccountDialog.tsx` (go through the shared helper),
  `TransactionDetail.tsx` (Delete without confirmation, history lines), `styles.css` (toast button).
- Docs: `docs/DESIGN.md` (Commands and versions, Event log), `CLAUDE.md`, `README.md` (keyboard).

## Schema and API changes

- Migration 11: `ALTER TABLE events ADD COLUMN action_id TEXT;`
  `CREATE INDEX idx_events_action ON events(action_id) WHERE action_id IS NOT NULL;` Old events have none and can't be
  undone this way.
- Command `{ type: "undoAction"; actionId: string }` → `{ undone: n }` (the response's `actionId` is the undo's own id,
  used for redo). Errors: 404 `not_found` (no events with that id), 409 `already_undone`, 409 `undo_conflict`
  (`{ changed: string[] }`, transaction ids), 400 "Nothing to undo" (no reversible events), 400 when the action has
  more than 100,000 events.
- `POST /api/commands` and `/api/commands/batch` read `x-gmoney-action` (must be a UUID, else 400; an id that was
  already undone is 409 `already_undone`). Responses: `{ seq, result, actionId, undoable }` and
  `{ seq, results, actionId, undoable }`; `undoable` is true when the action holds at least one reversible event.
- Event types: `undo.applied`, `action.undone`, `payee.alias_learned`. `/api/changes` events carry `actionId`.

## Edge cases

- **Sync or another tab changed the same field**: 409 `undo_conflict`; toast "Can't undo: 1 transaction changed since
  (a sync or another tab). Nothing was changed." The entry leaves the stack.
- **Bulk action with one changed row**: whole undo refused (all or nothing), the count named. Partial undo is out of
  scope (owner question).
- **Commands that changed nothing** (same memo, all rows stale in a batch): `undoable: false`, toast without Undo,
  nothing pushed.
- **Undo during a running bulk action**: the keys and button are disabled while `progress` is set.
- **Focus in a text field**: Ctrl/Cmd+Z is left to the browser's own text undo (input, textarea, select,
  contenteditable).
- **Event-log readers that treat an event as a lasting fact**: "the user named this payee" (`payeeSetByUser`) and
  "declined as a transfer" (importer) use the latest of the original and its `undo.applied` events (`of` = that type):
  true when the latest is the original or a redo. A new reader of that kind must do the same (comment in `undo.ts`).
- **What undo doesn't reach**: subscriber follow-ups made after the commit (a learned transfer pattern and any links it
  made) stay; they are gmoney's own later changes. Payees created by the action stay (unused ones are harmless).
- **Undo of an add**: the row is deleted outright, so its details panel closes and its history goes with it; redo puts
  back the exact row (same id).
- **Household switch / reload / server restart**: stack in `sessionStorage`, tagged with the household id; a mismatch
  clears it. The server needs nothing kept in memory.
- **Debug bundle**: undo data keeps its structure (`op`, `table`, `pk`, `of` kept), values scrubbed by key as now, so an
  opened bundle can still be undone.
- **Matching and sync** are untouched; `pnpm eval` must stay at zero errors at `--every 1/2/3/5` (CI).

## Acceptance criteria

1. For each undoable command (approve, categorize incl. a split row, setPayee incl. alias and the also-updated rows,
   setMemo, split, setCleared, editManualTransaction, deleteManualTransaction, addTransaction, acceptSuggestion both
   kinds, rejectSuggestion, linkTransfer, notTransfer, unlinkTransfer, unmatch, resolveConflict, reconcile, createRule,
   createAccount with a balance, updateAccount, reorderAccounts): a snapshot of every table except `events` and
   unreferenced `payees` (versions and updated_at ignored) is equal before the command and after its undo, and equal
   after the command and after the redo. Test: `packages/core/test/undo.test.ts`.
2. Two commands sent with one action id are reversed by one `undoAction`. Test: undo.test.ts and
   `apps/server/test/undo.test.ts` (header across two `/commands/batch` calls).
3. A bank update of the same field after a categorize makes its undo a 409 `undo_conflict` that writes nothing; a bank
   change of the amount alone does not block it. Test: undo.test.ts.
4. A second `undoAction` on the same id is 409 `already_undone`; undo → redo → undo works. Test: undo.test.ts.
5. Undoing a hand-entered delete brings the row back with its transfer link; undoing an add after a bank row matched it
   is a conflict. Test: undo.test.ts (and manual.test.ts still passes).
6. After undoing setPayee, `payee_by_user` is false again; after undoing notTransfer, the next import lets that payee
   wait again. Test: undo.test.ts.
7. The details panel shows "You undid: …" / "You redid: …" lines. Test: detail.test.ts.
8. Migration 11 applies to an existing database; the debug bundle has a rule for `action_id` and undo data survives
   scrubbing. Tests: migrate.test.ts, bundle.test.ts.
9. In the browser: categorize, Ctrl+Z restores, Shift+Ctrl+Z reapplies; the toast's Undo works; Delete in the details
   panel deletes at once and offers Undo; Ctrl+Z inside the memo field undoes text only; in a second tab, Ctrl+Z
   doesn't undo the first tab's change. Manual check.

## Out of scope

- Partial undo of a bulk action ("undo the 297 that didn't change").
- Undoing imports, syncs and subscriber work through this stack (Undo last import stays).
- An undo history list or menu; undo across tabs or devices; per-user stacks (no login yet).
- Marking undone entries in the history panel (struck through); only the undo/redo lines are added.
- A mockup for the toast's Undo button (no board covers it; the existing toast style is used).
