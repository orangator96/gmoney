# Migration guard

## Goal

If a developer accidentally deploys a dev image (a branch image such as `:<branch>`, or a local build) against their
real data, gmoney must not quietly apply that build's unreleased schema changes. Once those changes are applied, the
released image can't safely open the data. Released builds keep upgrading data automatically, because that is what an
upgrade is, so regular users never see a prompt. The check runs every time a household's database is opened. A
household that needs a decision is blocked on its own, with a decision screen in the web app, while the other
households keep working.

## Behaviour

**Build channel.** Each build carries a channel, baked in at bundle time and not settable at runtime:
- `release`: CI builds of the default branch only, which covers both `:latest` and `:debug`.
- `dev`: everything else. That means branch images, local `docker build` / `docker compose --build`, `tsx` and vitest.

Each build also carries its short commit, which is shown in messages and in the startup log line.

**What gets recorded.** Each `schema_migrations` row records:
- `checksum`: the first 16 hex characters of the SHA-256 of the migration's SQL.
- `channel`: the channel of the build that applied it.

Rows from before this feature get their checksum filled in on the next open. Their channel stays NULL.

**Release data.** A database is release data when its version-1 row's channel is not `'dev'`. NULL counts as release,
because an existing database is almost certainly someone's real ledger.

**What each open checks.** The check is read-only. It reports at most these issues:

| Issue | When | Override for headless use |
|---|---|---|
| `unreleased` | dev build, release data, migrations pending | `GMONEY_ALLOW_DEV_MIGRATION=1` |
| `newer` | the database has applied versions this build doesn't know (any build) | `GMONEY_ALLOW_DOWNGRADE=1` |
| `diverged` | an applied row's checksum differs from this build's SQL (any build) | `GMONEY_ALLOW_DOWNGRADE=1` |

The following combinations raise no issue and migrate silently:
- a release build on release data
- a dev build on dev data
- an empty database

Destructive migrations don't prompt on their own.

**After accepting `unreleased`.** The pending migrations are applied and recorded as `dev`. The database stays release
data, so the next dev migration asks again.

**One copy.** A copy is made before either of these runs on an existing file:
- an accepted `unreleased` upgrade
- any destructive migration (marked `destructive: true` on the migration, or detected by a regex for DROP, DELETE FROM,
  RENAME or TRUNCATE)

The copy is a `VACUUM INTO` of `<file>.pre-migration`, replacing any earlier copy. There is no backups folder, because
users run their own backups.

## Affected files

- `packages/core/src/build.ts` (new): `BUILD = { channel, commit }`, read from esbuild-defined `__GMONEY_CHANNEL__` /
  `__GMONEY_COMMIT__`. It falls back to `dev` / `local`.
- `packages/core/src/migrate.ts` (new):
  - `checkMigrations(db, migrations?, channel?)` returns `{ existing, pending, issues }`.
  - `migrate(db, migrations?, { path, accept, env, channel })`.
  - Also exports `MigrationGuardError` (with `issues`), the `MigrationIssue` type, `isDestructive`, and the copy logic.
- `packages/core/src/db.ts`: `openDbRaw(path)` applies the pragmas only. `openDb(path)` is `openDbRaw` plus `migrate`,
  so it throws when there are issues. The old inline `migrate` is removed.
- `packages/core/src/migrations.ts`: the type becomes `Migration` (with optional `destructive`).
- `packages/core/src/households.ts`:
  - `ledger(id)` keeps throwing `MigrationGuardError` for callers that can't ask.
  - New `open(id)` returns `{ ledger } | { issues }` and changes nothing until it is ready.
  - New `accept(id, kinds)` applies the migrations and returns the same shape.
  - Clones and bundles: see Edge cases.
- `packages/core/src/config.ts`:
  - `openFromEnv()` stops opening the default ledger eagerly for the server.
  - Split it into `openHouseholdsFromEnv()` (households, secrets, dataDir) for the server, plus the existing `openFromEnv()`
    for the CLI, which still opens and throws.
- `packages/core/src/index.ts`: exports for the above.
- `apps/server/src/households.ts`: per-household gate. If `open(id)` reports issues, that household's `/api/*` routes
  answer from a small blocked app (see API). `syncDue` skips blocked households and logs it once.
- `apps/server/src/index.ts`: uses `openHouseholdsFromEnv`. Logs the build channel and commit at startup. Opens each
  auto-sync household at boot, so problems show in the log.
- `apps/web/src/api.ts`, `apps/web/src/App.tsx`: the `MigrationGate` screen, plus `api.migration()` /
  `api.acceptMigration(kinds)`.
- `scripts/bundle.mjs`: an esbuild `define` from `GMONEY_CHANNEL` / `GMONEY_COMMIT`.
- `Dockerfile`: `ARG GMONEY_CHANNEL=dev` and `ARG GMONEY_COMMIT`, declared after `pnpm install` so the install layer
  stays cached, then passed to `pnpm build`.
- `.github/workflows/docker.yml`: passes `GMONEY_CHANNEL` (`release` when the ref is the default branch, else `dev`)
  and `GMONEY_COMMIT=${{ github.sha }}` to every build, both distroless and debug.
- `mise.toml`: `GMONEY_ALLOW_DEV_MIGRATION = "1"` under `[env]`, so running from source isn't prompted about `./data`.
- `packages/fileimport/src/bundle.ts`: `RULES.schema_migrations` gains `checksum: "keep"`, `channel: "keep"`. Neither
  is personal.
- Tests: `packages/core/test/migrate.test.ts` (new), `packages/core/test/households.test.ts` (new or extended),
  `apps/server/test/migration-gate.test.ts` (new).
- Reference only, not to merge: the local branch `wip/migration-guard-stale`. It was built 52 commits behind, before
  households existed. Its `migrate.ts`, `build.ts`, tests, `bundle.mjs`, Dockerfile, workflow and `MigrationGate` can
  be reused. Its server wiring is obsolete.

## Schema and API changes

- **Schema.** No numbered migration. The guard owns `schema_migrations`, so `migrate()` adds the `checksum` and
  `channel` columns with `ALTER TABLE ... ADD COLUMN` when they're missing. A numbered migration would itself be
  pending on old builds and would muddle the check.
- **`GET /api/migration`** returns `{ issues, build }` for the current household (chosen by the household cookie).
- **`POST /api/migration { accept: ("unreleased" | "newer" | "diverged")[] }`** returns `{ ok: true }` when the
  household is now open. It returns `409 { code: "migration_blocked", issues, build }` if issues remain.
- **Any other route** of a blocked household returns `503 { code: "migration_blocked", error, issues, build }`. The
  exceptions are `GET /api/health`, which returns `{ ok: true, blocked: true }` so the container stays healthy, and the
  `/api/households*` routes, which keep working so the user can switch away.

## Edge cases

- **Clones** (`origin: "clone:<id>"`): a clone is a disposable copy. After `VACUUM INTO`, mark the copy as dev data by
  setting `channel = 'dev'` on its version-1 row, so dev builds migrate it freely. The source must open cleanly first,
  because cloning goes through `ledger()`.
- **Debug bundles** (`origin: "bundle"`): also disposable, so mark them dev data the same way. They may come from a
  newer or different server, so `newer` and `diverged` still apply. Today `openBundle` rejects a bundle that won't open.
  With the guard, such a bundle is added and shows the decision screen. The rejection is kept for files that aren't
  gmoney databases at all.
- **Startup with a blocked default household:** the server still starts, and the health check passes. The web app shows
  the gate, and the log names the household and its issues.
- **The sync loop meets a blocked household:** it is skipped, logged once per process rather than every hour, and no
  bank data is written.
- **Accepting surfaces another issue** (for example both `newer` and `unreleased`): the reply is 409 with the remaining
  issues, and the screen updates.
- **Two browsers accept at once:** `migrate` runs each migration in `BEGIN IMMEDIATE`, and the household open is
  cached after the first success. The second accept finds nothing pending and returns `ok`.
- **Back on the release image after accepting `unreleased`:** that image sees `newer` and asks. This is intended, and
  `<file>.pre-migration` is there to roll back by hand.
- **CLI on blocked data:** it throws, with the message and the env var to set. Nothing is changed.
- **`:memory:` and new households:** they have no applied rows, so no issues and no copy.
- **The copy fails** (disk full): the migration is not run, and the error is surfaced.

## Acceptance criteria

1. A release build on release data with migrations pending migrates without asking. (unit)
2. A dev build on dev data migrates without asking. (unit)
3. A dev build on release data with migrations pending raises `unreleased` and changes nothing until accepted. After
   accepting, the database is still release data, so the next migration asks again. (unit)
4. Data from before this feature (no `checksum` / `channel` columns) counts as release data and gets its checksums
   filled in. (unit)
5. Unknown applied versions raise `newer`, and a changed SQL checksum raises `diverged`, for any build. (unit)
6. `checkMigrations` doesn't modify the database. (unit)
7. An accepted `unreleased` upgrade leaves exactly one `<file>.pre-migration` holding the old data. A routine release
   upgrade leaves none. (unit)
8. Clones and bundles are dev data, and a dev build migrates them without asking. (households test)
9. With household A blocked: A's routes return 503, `/api/health` is ok, and household B's routes work. Accepting opens
   A, and the daily sync skips A until then. (server test)
10. The env overrides let `openDb` proceed. Without them, `openDb` throws `MigrationGuardError`. (unit)
11. Manual check: build a release bundle (`GMONEY_CHANNEL=release`) and a dev bundle with one extra migration, then run
    them in turn on one data folder. Release creates the data. Dev shows the gate, and accepting writes
    `.pre-migration`. Release then shows `newer`. The gate is checked in the browser.
12. `pnpm typecheck`, the tests and CI pass, and the scorecard is unchanged (no matching changes).

## Out of scope

- Undoing a migration automatically. Rollback is by hand from `.pre-migration` or the user's own backups.
- Login and roles. Anyone who can reach the app can accept. That is acceptable while the app stays off the public
  internet, and when login lands, accepting should need the owner role.
- Showing the build or channel in the app chrome. It appears only on the gate and in the logs.

## Settled questions

- (Settled: no special case.) Should a dev build's prompt for a household cloned *from* production also appear when the clone was made by an old
  build, before clones were marked dev? The proposal is no special case: such a clone has NULL channel, so it counts as
  release and asks once per migration, which is harmless.
- (Settled: yes, release.) Should `:debug` count as `release`? The proposal is yes, since it's built from `main` with the same code. Only branch
  builds and local builds are `dev`.
