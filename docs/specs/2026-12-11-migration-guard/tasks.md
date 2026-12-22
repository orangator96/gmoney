# Tasks: migration guard

- [x] `packages/core/src/build.ts`: `BUILD` from esbuild defines, falling back to `dev` / `local`
- [x] `scripts/bundle.mjs`: `define` `__GMONEY_CHANNEL__` / `__GMONEY_COMMIT__` from the env
- [x] `Dockerfile`: `ARG GMONEY_CHANNEL=dev` and `GMONEY_COMMIT` after `pnpm install`, passed to `pnpm build`
- [x] `.github/workflows/docker.yml`: pass the channel (release only on the default branch) and the commit to both builds
- [x] `packages/core/src/migrate.ts`: `checkMigrations`, `migrate` (checksum and channel columns, backfill, issues,
      accept and env overrides, one `.pre-migration` copy), `MigrationGuardError`, `isDestructive`
- [x] `packages/core/src/db.ts`: `openDbRaw`; `openDb` goes through `migrate`; remove the old inline migrate
- [x] `packages/core/src/households.ts`: `open(id)` / `accept(id, kinds)`; `ledger(id)` throws on issues; clones and
      bundles marked dev data; `openBundle` admits guarded bundles but still rejects non-databases
- [x] `packages/core/src/config.ts`: `openHouseholdsFromEnv()` for the server (doesn't open a ledger); CLI keeps `openFromEnv()`
- [x] `packages/core/src/index.ts`: exports
- [x] `packages/fileimport/src/bundle.ts`: `checksum` and `channel` rules (keep)
- [x] `apps/server/src/households.ts`: per-household gate (503, `GET`/`POST /api/migration`, health ok, households routes
      open), `syncDue` skips blocked households and logs once
- [x] `apps/server/src/index.ts`: use `openHouseholdsFromEnv`, log the build, open auto-sync households at boot
- [x] `apps/web`: `MigrationGate` screen (heading, one button per issue, back-out line, household switcher; no Glen),
      `api.migration` / `api.acceptMigration`
- [x] `mise.toml`: `GMONEY_ALLOW_DEV_MIGRATION = "1"`
- [x] Tests: `packages/core/test/migrate.test.ts` (criteria 1–7, 10), households (8), `apps/server/test/migration-gate.test.ts` (9)
- [x] Docs: CLAUDE.md (a guard bullet under "Decisions already made": channels, issues, overrides, every open goes through
      it), README (what the gate means, and how to recover with `.pre-migration`), docs/DESIGN.md (a short note under
      deployment/upgrades)
- [x] Checks: `pnpm typecheck` and targeted tests locally; full suite and scorecard in CI; manual release/dev run (criterion 11)
