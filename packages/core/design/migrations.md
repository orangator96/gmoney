# core: migrations and the upgrade guard

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

### Upgrades and the migration guard

Released builds upgrade data silently. Dev builds (branch images, local builds) ask before applying unreleased
migrations to data a release created, and any build asks before opening data from a newer or rewritten schema. Each
household decides on its own; an accepted risky upgrade leaves one `.pre-migration` copy. See `packages/core/src/migrate.ts`
and the README ("Is this the build you meant to run?").

## Rules and traps

- No index, trigger or stored column may use the `activity_kind` SQL function ([reports.md](reports.md)).

**Migrations** (`migrate.ts`, `migrations.ts`, `users-migrations.ts`)
- Every open of a database goes through `migrate()` (`openDb`). `schema_migrations` records each one's checksum and channel, so a
  released migration is never edited.
- Builds are `release` (CI on the default branch) or `dev` (everything else). It blocks on `unreleased` (a dev build on release data,
  `GMONEY_ALLOW_DEV_MIGRATION=1`), `newer` and `diverged` (any build, `GMONEY_ALLOW_DOWNGRADE=1`). Release builds on release
  data migrate silently.
- An accepted unreleased or destructive upgrade keeps one `<file>.pre-migration` copy. Clones and debug bundles count as dev data.
- mise sets the dev override for `./data`; tests pass their own env explicitly.
