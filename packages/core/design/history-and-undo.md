# core: event log, history and undo

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- **Event log.** Every committed change appends to an append-only `events` table. Subscribers (learned payees, transfer
  patterns, live clients) follow it by sequence number.
  The history shown on a transaction's details panel comes only from recorded events (`packages/core/src/history.ts`),
  never from guesses; an event type with no mapping there is left out. Events carry what the history needs: since Dec
  2026 `transaction.imported` records the initial `description`, `pending`, `payee_id`, `payee_by` (`rule`, `alias` or
  `name`), `category_id`, `category_source` (`rule`, `inflow`, `history` or `similar`), `category_confidence` and `rule_id`; `transaction.reguessed` and a re-derive
  inside `transaction.bank_updated` record `payee_by` and `rule_id`; `transaction.split` records `parts`; and
  `batch.started` records `file_name` for file imports, and `started_by` (the actor) when a person imported or re-applied. Older events lack these keys, and the panel then leaves the
  detail out (or rebuilds the first values from the `undo.before` data of later events when no batch was undone).
- **Undo and redo** (Dec 2026, `packages/core/src/undo.ts`). Every event written while one user action runs carries the
  same `events.action_id`; the client sends one in the `x-gmoney-action` header per user motion (a category pick and its
  approve, or a 2,000-row bulk action over several `/commands/batch` chunks), else the server makes one per request.
  Imports, syncs and subscriber follow-ups carry none and are never undone this way (imports keep "Undo last import").
  `undoAction { actionId }` reverses the action's recorded writes (`undo.before` / inserted row / deleted row), newest
  first, as an action of its own and returns its id; redo is undoing that action, and each action can be undone once.
  Every write in a command path therefore goes through `insertRow`, `updateRow` or `deleteRow`, never raw SQL. A newer
  change blocks it, checked per field: an update conflicts when a column it wrote no longer holds that value, an add
  when the row changed or something outside the action refers to it, a delete when the row is back; any conflict
  and nothing is written (409 `undo_conflict` with the transaction ids). The stack of what to undo next is per browser
  tab (`sessionStorage`, last in first out), not on the server: one household can be open in several
  browsers (and, with several people, by several users) and Ctrl+Z in one must not undo another's work. An action can only be
  undone by the person who made it (409 `not_yours`; their API tokens count as them, and changes from before sign-in are
  open to anyone). Event-log readers that treat an event as a lasting fact (the
  user named this payee, declined as a transfer) read the latest of the event and its `undo.applied` (`eventStands`).
  In the app: Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z, the toast's Undo, and Undo and Redo buttons in the top bar.

## Rules and traps

- `events.action_id` groups what one user action wrote. `undoAction` reverses it as a new action (redo is undoing the undo);
  a conflict on any field refuses the whole thing. So does one that would leave a transfer link between unequal amounts
  or on a row with a category or split, a split that doesn't add up and has neither the flag nor an open bank change, or another date or amount on a row
  reconciled since (`undo.ts`; only rows whose such columns it wrote are checked, so an older fault doesn't block it),
  or lock again, by undoing an unlock, a date, amount or account changed since.
  The command then closes transfer questions whose amounts stopped being opposite and questions about rows that are
  hidden (it looks at both rows of each question and at the rows of the order charges it wrote), and
  recomputes the starting balance wherever a row came, went or changed its amount.
  Another person's action is refused (`not_yours`).
