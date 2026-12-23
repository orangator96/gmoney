# Backups and data downloads

## Goal

A "Backups and data" section in Settings. The server backs itself up on a schedule and on demand; backups can be listed, restored,
downloaded and deleted. Anyone in a household can download its data in a format of their choice.

Boards: `docs/mockups/Backups.dc.html` and `BackupsStates.dc.html`. Two phases, one pull request and one thread each:

- **Phase A**: backups. Touches households, sign-in data and files on disk, so Opus reviews it.
- **Phase B**: downloads (gmoney file, CSV, JSON) and opening a gmoney file. Opus reviews it: it adds a public format and reads a file from outside.

No migration in either phase.

## Who can do what

| What | view-only, member | household owner | server owner |
| --- | --- | --- | --- |
| Download the open household as CSV or JSON | yes | yes | by role in it |
| Download it as a gmoney file | no | yes | by role in it |
| See when backups were made; restore the open household from one | no | yes | only as its owner |
| Back up now, schedule, download a whole backup, delete one, see sizes and failures | no | no | yes |

- CSV and JSON hold nothing a view-only person can't already read. The gmoney file also holds the event log and every bank record as received, so it needs an owner.
- **Restore is per household and belongs to that household's owner.** The server owner can't roll back a household they aren't an owner
  of, just as they can't open it. Restoring never touches `users.db`, so it can't bring back a removed person, an old password or a revoked token.
- **A whole backup holds everyone's data**, private households included, and only the server owner can download it. The project's owner decided this knowing it:
  a backup that left some households out would fail the people in them, and the server owner can already copy the same files from the disk. But it is a second way,
  beside the reset link, for the server owner to reach a private household through the app, so like that link **it can't happen unnoticed**:
  - Each download is written to `auth_log` (new kind `backup_downloaded`, with the backup's id and time) before the first byte is sent.
  - Every household owner sees it on that backup's row: "Daily · downloaded 12/22/2026". A backup deleted since still shows as a row, "Deleted · downloaded 12/22/2026",
    without Restore, for 30 days, so deleting one doesn't hide it. Deleting a downloaded backup keeps its id, time, kind,
    household ids and the day it was deleted in `backups.json`, which is what that row is read from; the 30 days run from that day.
  - The app stops promising more than it keeps. Where someone starts a household and under a one-person household (`PRIVACY_LINE`, `NoHousehold.tsx`): "You choose who joins this
    household. Whoever runs this server can still read its files and backups." Settings, People: "You can add and remove people. Their own households aren't shown to you, but backups include them."
    The invite dialog's "Private to them. You won't see it in gmoney." (`InviteDialog.tsx`) becomes "Private to them, apart from backups." The README's "Adding people" names backup downloads beside files on disk and the reset link.
  - `docs/DESIGN.md` ("Why it's built this way"): the reset link's row stops saying it's the one way in, and backups get their own row. The households spec's exact lines change with it.
- No response names a household the reader isn't in: errors speak of backups, never households, and the list names a left-out household only to its own people (the server owner gets a count for the rest).
- Every route here needs a session (`sessionOnly`), except CSV and JSON, which a read token may also fetch for a household it reaches. Downloading a whole
  backup is refused with 403 `insecure` over plain HTTP at a public address, like recovery codes (`insecureRefused`).

## Phase A: backups

### What a backup is

One file, `gmoney-backup-<YYYY-MM-DD-HHmmss>-<kind>.tar.gz` (UTC time; kind is `daily`, `manual` or `restore`), laid out like the data folder so
that recovering by hand is unpacking it:

- `manifest.json`, first: format version, id, time, kind, the build, and for each household its id, file and size. No names or people.
- `users.db`, `households.json`, every listed household's database, and `secret.key` when there is one.

Left out: `households/removed`, `simplefin-snapshots`, `.pre-migration` copies, and the backups themselves.

**The key is included.** Without it a rebuilt server can't read its SimpleFIN link, and connecting again makes a second copy of every synced account
(`ensureSourceAccount` links by connection). With `GMONEY_SECRET_KEY` set there is no key file, and the manifest records `keyFile: false`; the
download dialog then adds "You'll also need your GMONEY_SECRET_KEY."

**Making one** (`packages/core/src/backups.ts`, a `Backups` class taking `Households`, `Users` and the folder):

- Copy each database with `backup()` from `node:sqlite`, which is safe while it's in use and doesn't block the server. A household that isn't open, or
  whose migration waits for a decision, is opened with `openDbRaw` for the copy and never migrated.
- Check each copy with `PRAGMA quick_check`. **A household whose file is damaged or missing is left out** and the rest are backed up
  (changed after Phase A: failing the whole backup left everyone without backups or restores). The manifest lists it under `missing`;
  Settings shows it on that backup and in a warning, and Today says the last backup left a household out. Names are shown only to
  people in the household. A failure with `users.db`, or anything else (a full disk), still fails the whole backup, and a half-written
  file is never listed. The broken file is never deleted or overwritten: restoring over a damaged one first keeps it as
  `<file>.damaged-<backup id>`. Cleanup of old backups never removes the last one holding a household that is still listed.
  An empty (0 byte) file counts as damaged, so `Households` gives every new household's file a database header at once and refuses an empty one.
  Backups read the original through a read-only connection, and a restore closes the household without checkpointing, so a damaged
  file and its `-wal` stay byte for byte as they were. (Opening a damaged household to use it is ordinary SQLite and may change it.)
  A file that gives a read error is left out too.
  A lost `-wal` can't be detected: the file then reads as a sound household with less in it, so it is backed up as one.
  `households.json` in the archive lists every household, the left-out ones too.
  Not done yet: the app can't load its screens for a household whose file is damaged or missing, so that one is restored by hand.
- Work in a temporary folder inside the backup folder, then rename into place. Files are mode 0600, the folder 0700. Leftovers are removed at start.
- Before starting, require free space of twice the databases' size (`statfs`).
- The database file must already exist: `openDbRaw` would make an empty one at a missing path. A household removed while the backup runs is left out.
- One backup or restore at a time; a second is 409 `busy`.
- Use `tar-stream` (look up its version), so there's no file reading or writing by name from the archive.

**Where.** `GMONEY_BACKUPS`, default `<data>/backups`. When the folder's device (`stat().dev`) equals the data folder's, the panel shows "Backups are on
the same disk as your data." with a link to the README section on mounting another disk. A folder that can't be written is a failed backup.

**Schedule.** Every day (the default), every week, or off; keep 3, 7 (default), 14 or 30. The hourly tick in `apps/server/src/index.ts` makes one when it's due and
`SYNC_HOUR` has passed, **before** the daily sync, so there's always a copy from before the day's bank rows. It runs even with `AUTO_SYNC=0`. After a success,
scheduled backups beyond the number kept are deleted, oldest first. Ones made by hand stay until someone deletes them. Of the ones made before a restore the newest 5 are kept, so repeated restores can't fill the disk.
A backup keeps the data of people and households removed since, until it ages out or is deleted; the README says so. Settings and the last failure live in `backups.json` beside `households.json`, written the same way (temporary file, then rename).

**A failure must be seen.** It's logged, shown in the panel, and shown to the server owner as a line on Today ("The last backup failed.") linking there, until one succeeds.

### Restoring a household

`Backups.restore(backupId, householdId)`:

1. 404 if the backup doesn't hold that household, 409 `busy` while a backup, restore, sync or import for it runs. Hold off new syncs and writes
   for that household until it's done (503 `restoring`).
2. Unpack only that household's file to a temporary one, run `quick_check`, and open it with the usual guard (`checkMigrations`). A backup from a newer build is refused; an older one is
   migrated on the copy. Anything wrong stops here, with nothing changed.
3. In the copy, never reconnect or share more than now: turn off every AI feature that isn't on now with the same provider and consent; give each bank connection that
   still exists its current credentials; delete the connections (and their `source_accounts`) that don't. Then checkpoint, close, and check no `-wal` is left beside it.
4. Make a `restore` backup of everything as it is.
5. Swap, so that a crash at any moment leaves either the whole old file or the whole new one in place:
   checkpoint the current ledger (`wal_checkpoint(TRUNCATE)`), close it and check its `-wal` is gone; hard-link it to `<file>.before-restore`; rename the copy over the file in one step
   (the copy is on the same disk, in the data folder); open it. If opening fails, rename `.before-restore` back over it and reopen. Remove the link at the end, and any leftover at start.
   A listed household whose file is missing must never be opened as a new empty one: `Households` refuses it, with a clear error.
6. Drop the server's cached API for it (`apis` in `households.ts`).

Members, the household's name and daily sync stay as they are now. The next sync starts from the restored `last_sync_at`, so bank rows from the gap come back as
new rows to review; files imported since need importing again.

**Trap: open tabs.** A restored ledger's sequence number is lower than the one a tab has seen, and `App.tsx` ignores lower numbers, so other tabs would keep
showing, and saving over, the old rows. Close every live stream of that household and send a `restored` event first; the web app answers it by
clearing its undo stack and reloading. A tab that missed it: `subscribe` reconnects, and a sequence number lower than the last one seen also reloads.

### Routes

| Route | Who | Answer |
| --- | --- | --- |
| `GET /backups` | household owner or server owner | `{ backups: [{ id, at, kind, canRestore, downloadedAt, deleted, bytes?, missing?: { names, others } }], server?: { every, keep, sameDisk, keyFile, running, lastError, incomplete } }`; `bytes` and `server` only for the server owner. For others, only backups that hold the open household or left it out |
| `POST /backups` | server owner | the new backup, when done |
| `PATCH /backups/settings` | server owner | `{ every: "day" \| "week" \| "off", keep }`, checked against the allowed values |
| `GET /backups/:id/download` | server owner | the file, streamed |
| `DELETE /backups/:id` | server owner | ok |
| `POST /backups/:id/restore` | owner of the open household | ok |

An id is looked up in the list of files and never joined into a path. These sit in `households.ts`, before the catch-all, since they cross households.

### Recovering a whole server

By hand for now, written in the README with exact commands: stop gmoney, unpack the file into an empty data volume, start it. Its test
unpacks a backup into an empty folder and starts from it.

## Phase B: downloads

All are of the open household, made when asked for and streamed. Names: `gmoney-<household>-<YYYY-MM-DD>.<ext>`, the household's name reduced to letters, digits and dashes.

**gmoney file (`.gmoney`)**: the household's own SQLite database, uncompressed, so any SQLite tool reads it. A copy without `data_sources`, `source_accounts`,
`ai_providers`, `ai_calls`, `ai_eval_runs` or `ai_eval_results` rows and with every AI feature off, then `VACUUM`, so no deleted secret stays in free pages. A test searches the bytes for the access link and key, both plain and as stored (encrypted).

**CSV**: all accounts in one file, or the one picked beside it (`?account=<id>`, 404 if it isn't in this household; its name joins the file's name). One row per transaction, or one per split part. UTF-8 with a byte order mark, so Excel reads accents.

`Date, Account, Payee, Category, Memo, Amount, Status, Approved, Transfer account, Bank description, Transaction ID`

- Date is YYYY-MM-DD; amount is signed dollars with two decimals, made from cents as text, never through a float; category is the full path (`Food › Groceries`).
- Split parts share the transaction's ID and carry their own category, amount and memo. The amounts add up to each account's balance: starting balances are in,
  deleted rows are out. Pending rows have the status Pending. Tracking-only rows have no category.
- **A split that no longer adds up** (`split_mismatch`: the bank changed the amount after the split) gets one more row with the same ID, no category, and the difference, so the total stays right.
- A text cell starting with `=`, `+`, `-`, `@`, a tab or a return gets a leading `'`, because a bank description can come from a stranger and Excel would run it. Amounts are never changed.

**From the Transactions screen**: a download button beside the row-height buttons (`title` "Download these transactions (CSV)", hidden on a phone and while the list is empty)
gives the same CSV for exactly the rows the list shows: the open account, tab, search and column filters. `GET /export/csv` takes the same query as the list
(`normalizeTransactionQuery`), and `account` above is part of it. Selected rows don't matter. A split that matches a category filter comes with all its parts, so its
amounts still add up. In an account the name of the file carries the account.

**JSON**: `{ format: "gmoney", version: 1, exportedAt, household, accounts, categories, payees, rules, transactions }`. Amounts in cents, ids kept, splits
inside their transaction. The README documents it. Store orders are left out for now; the gmoney file has them. Adding a field keeps the version; changing or removing one raises it.

The readers go in `packages/core/src/export.ts` and page through rows instead of loading them all. Routes on the household app: `GET /export/csv`, `/export/json` (any role) and
`/export/file` (added to `OWNER_ONLY`). `/export/file` refuses tokens.

**Opening a gmoney file.** "Open a debug bundle" in Settings, Households becomes "Open a file" and takes both kinds, told apart by the first bytes. It becomes a new household owned by whoever
opened it (`Households.openFile`, beside `openBundle` and sharing its cleanup), never replacing one. Unlike a bundle it isn't marked dev data, its origin is `file`, and daily sync starts on.

The file comes from outside, and may be a raw database from a disk or a whole backup, or made to do harm. So, before it is listed or anything else reads it: at most 500 MB, streamed to disk; refuse it if `quick_check` fails or `sqlite_master` holds a trigger, view or virtual table (gmoney has none); delete
the same rows the download leaves out and turn every AI feature off. Otherwise it could sync someone's bank link, or have `ProviderStore.moveFromHouseholds` plant its
model address on this server at the next start. Connecting a bank afterwards makes new accounts, as in a clone; the README says so.

## Files

- A: `packages/core/src/backups.ts` (new), `households.ts` (swap a file), `config.ts`, `index.ts`; `apps/server/src/households.ts`, `app.ts` (busy, close streams), `index.ts` (schedule);
  `apps/web/src/Backups.tsx` (new), `api.ts`, `App.tsx` (section, reload), `Today.tsx`.
- B: `packages/core/src/export.ts` (new), `households.ts`, `index.ts`; `apps/server/src/app.ts`, `households.ts`; `apps/web/src/Backups.tsx`, `Households.tsx`, `transactions/` (the header button), `api.ts`.
- Docs in the same pull requests: each module's `CLAUDE.md`, README (Backups, `GMONEY_BACKUPS`, recovering, the formats), DESIGN ("Why it's built this way"),
  `docs/agents/not-built-yet.md` (exports).

The new section uses `docs/agents/ui.md`; the rest of Settings keeps its old look until its own turn.

## Tests

1. A backup made during writes opens, passes the check, and equals the data at one moment. A blocked household is included and not migrated.
2. A full disk, an unwritable folder or a corrupt copy leaves no listed backup, keeps the earlier ones and records the failure; a later success clears it.
3. Keeping 7 deletes only the oldest daily ones. The schedule runs before the sync, once a day, and after a restart doesn't repeat.
4. Restore brings back exactly the earlier rows, leaves other households and `users.db` byte for byte alone, and makes its `restore` backup first.
5. A failure at each step of the swap leaves the current household open and unchanged; a process killed between any two steps starts with the whole old or new file. A missing file is refused, not created.
6. An AI feature switched off since the backup stays off after a restore; a removed bank connection stays removed, and a kept one has today's credentials.
7. Every route by role, by token and for a server owner outside the household; nothing answers with another household's name or id. A download is logged, and every household owner sees it, also after the backup is deleted.
8. An id such as `../users` is 404.
9. Web: a `restored` event and a lower sequence number both reload; the four views on the boards.
10. CSV totals equal the account balances, with splits, a split that no longer adds up, transfers and a starting balance; one account's file holds only its rows, and a filtered list's file exactly the rows that list counts; formula cells, quotes, line breaks and accents survive.
11. JSON holds no credential, and a gmoney file opened as a new household has the same rows, balances and history.
12. A file with a trigger, a damaged file and a file of another kind are refused with nothing left behind. One holding a bank connection and an AI provider opens without either, and neither reaches `users.db`.

## Out of scope

- **Restore from a backup on the first-run screen** of a new server: the natural next step, but it changes sign-in, so it gets its own spec.
- Copying backups to S3-compatible storage, locked with a password first: the next item after this one in `BACKLOG.md`.
- Excel and QIF files, choosing dates for a CSV, and restoring a household that has been removed.
