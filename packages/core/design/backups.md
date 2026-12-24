# core: backups, downloads and opening a file

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## Rules and traps

**Backups** (`backups.ts`, `docs/specs/2026-12-22-backups-and-downloads`)
- Each database is copied by `copyDatabase` on its own connection holding a read snapshot, so writes made meanwhile don't
  restart it. Don't copy through a household's live connection, which may be closed under it.
- Restore takes the household offline with `Households.hold` before it first waits: its ledger is closed and opening it
  throws `restoring`. Anything cached around that ledger must be dropped afterwards.
- The restored copy is sanitized before the swap (`sanitize`). A feature that follows Ask Glen is compared by the provider
  it resolves to, not its own empty one. A new table or column that holds a credential, a link or a
  permission to share needs its rule there.
- The swap is checkpoint, check no `-wal` is left (another process has it open), hard link, rename over. A `-wal` of the old
  file must never meet the new one.
- A listed household whose file is missing or empty is refused (`missing`), never created: `Households` makes the file, with
  a database header in it, only when it makes the household.
- A file that may be damaged is read with `openDbReadOnly`, after checking it isn't empty: a normal connection writes the
  `-wal` into it on close, and SQLite deletes the `-wal` beside an empty file.
- Unpacking reads the archive to its end: gzip's checksum is what catches a flipped bit, which `quick_check` doesn't.
- A damaged or missing household is left out (`manifest.missing`), never a reason to fail; a damaged `users.db` or a full
  disk still fails the whole backup. Pruning keeps the last backup holding any listed household. Restoring over a damaged
  file keeps it as `<file>.damaged-<backup id>`; nothing deletes those.
- Errors stored for the screen (`lastError`) never name a household or a path.

**Downloads and opening a file** (`export.ts`)
- `csvExport` and `jsonExport` are synchronous generators: drain one without awaiting and it holds one moment. They are
  also where a new column of a transaction, account or category goes if people should get it (adding a JSON field keeps
  `JSON_VERSION`).
- `writeGmoneyFile` and `cleanOutsideDatabase` share one stripping step (`EMPTIED`, which includes the `ai_asked` log; AI features off; `VACUUM`). A new table
  or column that holds a credential, a link or a permission to share needs its rule there, as well as in backups' `sanitize`.
- A file from outside, or a debug bundle, is checked and stripped before `Households` lists it: tables and indexes only,
  judged by each schema row's SQL, not its `type`; and every one written exactly as the file's recorded migrations write
  it, with no extras. Anything looser was got past in review (names differing in case, constraints that skip an update).
  A newer version's file or bundle is held to that only for the stripped tables. So a bundle from a branch whose schema
  differs is refused, and a release that changes a stripped table's shape can't be opened by an older one.

## Why it's built this way

| Choice | Why |
|---|---|
| A downloaded gmoney file is the household's database with bank links, models and the AI call log taken out and AI off, rewritten so nothing deleted stays in it. A file opened here is stripped the same way before it is listed, and refused if it holds a trigger, view or virtual table | The file travels between people and servers. It must not carry a way to someone's bank, and one made to do harm could otherwise sync a stranger's link or plant a model address on this server |
| A backup holds every household and the key, and only the server owner can download it; each download is logged first and shown to every household owner, even after the backup is deleted | A backup that left private households out would fail the people in them, and the server owner can already copy the files from disk. Making it visible keeps the app's promise honest. |
| A household whose database is damaged or missing is left out of new backups, which say so; its file is never changed, and cleanup keeps the last backup that holds it | Failing the whole backup left every other household with no backups and no restores. |
| Restore is per household, by that household's owner, and never turns on anything that shares data or reconnects a removed bank | Rolling back someone else's money isn't the server owner's to do, and an old file must not undo a later choice to share less. `users.db` is never restored, so removed people and old passwords don't come back. |
