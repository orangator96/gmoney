# Tasks: undo and redo

Spec: `spec.md` in this folder.

## Core

- [x] Migration 11 in `packages/core/src/migrations.ts`: `events.action_id` and the partial index `idx_events_action`.
- [x] `ledger.ts`: `transaction()` takes `actionId`; `appendEvent` writes it; `execute(cmd, actor, actionId?)` makes an
      id when none is given and returns `{ seq, result, actionId, undoable }`; `toEvent` and `LedgerEvent` carry `actionId`.
- [x] `ledger.ts`: `insertRow` records the inserted row as `undo.row`; `pk` option (default `id`) on
      `insertRow/updateRow/deleteRow`, recorded in the undo data when not `id`; `deleteRow` takes `extra`.
- [x] `commands.ts`: route the remaining raw writes through the recorded writers: `categorize` deletes splits with
      `deleteRow`; `setPayee` learns the alias with `insertRow/updateRow` on `payee_aliases` (`pk: "key"`,
      `payee.alias_learned`); `createAccount` puts `starting_balance_from` in the account's `insertRow`.
- [x] New `packages/core/src/undo.ts`: `undoAction(ledger, actionId)`: load the action's events (refuse unknown,
      already undone, nothing reversible, over 100,000 events), check every reversible event for a newer change
      (field-level, as the spec says), throw `ConflictError` code `undo_conflict` with the changed transaction ids, then
      reverse newest first through `updateRow` / `deleteRow` / insert, each as `undo.applied` with `undoes`, `of`, `redo`;
      payees never removed; finish with the `action.undone` marker.
- [x] `types.ts` + `commands.ts`: the `undoAction` command.
- [x] Undo-aware readers: `payeeSetByUser` (ledger.ts) and the `transfer.declined` check (importer.ts ~786) use the latest
      of the original event and its `undo.applied` (`of` = that type); `transactionDetail` reports `mergedInto` only for a
      deleted row. Comment in `undo.ts` for future readers.
- [x] `history.ts` + `types.ts`: map `undo.applied` to one `undone` / `redone` entry per action per transaction, holding
      the entries the reversed events produce; `action.undone` stays hidden on purpose (say so in a comment).

## Bundle and server

- [x] `packages/fileimport/src/bundle.ts`: `RULES.events.action_id: "keep"`; add `op table pk of` to `SAFE_KEYS`.
- [x] `apps/server/src/app.ts`: read and validate `x-gmoney-action` on `/commands` and `/commands/batch` (UUID, else
      400); pass it to every `execute`; add `actionId` and `undoable` to both responses.

## Web

- [x] New `apps/web/src/undo.ts`: per-tab undo and redo stacks of `{ actionId, label }` in `sessionStorage`, tagged with
      the household id, capped at 100; push clears redo.
- [x] `api.ts`: optional action id on `command` and `commandBatch` (sent as the header); `undoAction(actionId)`.
- [x] `App.tsx`: `run` and `batch` make one action id per call and push undoable results with the toast text as label;
      `notify` takes an optional Undo (toast with an Undo button, 8 seconds); global keydown for Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z
      and Ctrl+Y, ignored in text fields and while a bulk run is going; toasts for undid / redid / conflict / already undone;
      clear the stacks on a household switch.
- [x] `Transactions.tsx`: one action id across all chunks of a bulk run; push it when any chunk was undoable.
- [x] `AddRow.tsx`, `AddAccountDialog.tsx`: send through the shared helper so adds land on the stack.
- [x] `TransactionDetail.tsx`: Delete runs at once (remove the confirmation and its CSS), toast offers Undo; render the
      `undone` / `redone` history lines. `styles.css`: the toast's Undo button in brand colors (gold on the dark toast).

## Tests

- [x] `packages/core/test/undo.test.ts`: the snapshot round trip (command → undo → redo) for every command in the spec's
      list; one action over two commands; field conflict vs. a bank change of another field; `already_undone`;
      undo-redo-undo chain; hand-entered delete with a transfer; add then bank match is a conflict; `payee_by_user` and the
      declined-transfer check after undo.
- [x] `apps/server/test/undo.test.ts`: header across two batch calls, bad header 400, 409 bodies.
- [x] `detail.test.ts`: undone and redone lines; `migrate.test.ts`: migration 11; `bundle.test.ts`: `action_id` rule and
      undo data structure kept after scrubbing.

## Docs and checks

- [x] `docs/DESIGN.md`: "Commands and versions" and "Event log" describe action ids, `undoAction`, the field-level newer
      change rule and the per-tab stack.
- [x] `CLAUDE.md`: one line under decisions (undo per tab, `action_id` on events, every command write goes through the
      recorded writers, event-log readers must be undo-aware).
- [x] `README.md`: the keyboard shortcuts (table, no comments in command blocks).
- [x] Run `pnpm typecheck` and the targeted tests (`undo`, `manual`, `detail`, `migrate`, `bundle`, server `undo`); leave
      the full suite and `pnpm eval` at `--every 1/2/3/5` to CI and read its result.
