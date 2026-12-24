# gmoney: rules for working on this repo

Self-hosted, open-source personal finance app: a YNAB alternative on automatically imported bank transactions, growing
into net worth, investments and planning. TypeScript monorepo (pnpm 12 workspaces, Node 26, mise), SQLite through
`node:sqlite`, Hono, React 19 + Vite, vitest.

This file holds only what every task needs. Each module has its own `CLAUDE.md` with its interface and traps: read it
before changing anything in that folder, and the notes it lists for your job. Everything else is under "Where to look".
Each module also has a `DESIGN.md`: what it is, why, and feature designs in its `design/` folder.
`README.md` is long: search for the heading you need and read that section.

## Never break these

- **Money.** Amounts are whole cents. No transaction is lost, duplicated or silently changed. Matching changes keep the
  scorecard (`pnpm eval`) at zero errors at `--every 1/2/3/5`.
- **Field ownership.** The bank owns date, amount, description, pending; the user owns payee, category, splits, memo,
  approved; the core owns transfer and duplicate links. A sync never overwrites a user's field, and `imported_records`
  keeps what the bank sent, never edited.
- **Writes** go through commands with a version check per row (409 on a stale one) and the append-only event log, using
  `insertRow`/`updateRow`/`deleteRow` and never raw SQL, or they can't be undone. AI only ever suggests; the user applies.
- **Schema.** One database format for every edition. A change is a new migration (never an edit to a released one),
  and every new column gets a debug-bundle rule and stays covered by export, backup and migrations.
- **Sign-in.** Every `/api` route needs a session, apart from the sign-in routes and a bare `/api/health`. Households are
  private from each other.
- **Secrets.** gmoney never moves money and never stores a bank password. Keys, tokens and bank links never reach the
  event log, a log line, a debug bundle or an AI model.
- **Privacy.** The repo will be public: files, commit messages and pull requests never include real payees, amounts, bank
  names, accounts, personal setup, family details or anyone's quoted words. Use made-up ones, and say what was asked in
  your own words.

## Stay inside your module

- A job works in one module: a package or an app. Dependencies only run downward (`docs/agents/modules.md`), and
  packages use each other only through the public entry (`src/index.ts`, plus the few others listed there).
- Stop and ask for Opus, with what you found, instead of guessing, when: the job needs a change to a module's interface
  or to a second module; it touches one of the areas marked Opus in `docs/agents/modules.md`; it needs a design
  decision; or two attempts have failed.
- Only the ledger core touches the database. Known exceptions are listed in `docs/agents/modules.md`; don't add more.

## Who does what

- Sonnet writes the code, small fixes and routine mockups included. Opus coordinates, designs new layouts and anything
  needing a design decision, takes escalations and reviews risky changes. Details and sizes: `docs/agents/workflow.md`.
- Before starting, say in one line if a request is bigger than it sounds (a migration, matching, sync or ledger logic,
  several modules, or a design choice the user hasn't made).
- Build only what was asked. `docs/agents/not-built-yet.md` lists what waits for the user; an item in `BACKLOG.md` counts
  as asked for.

## Checks

- While coding, run `pnpm typecheck` and only the affected tests (`pnpm test:affected`, or `pnpm test <path>` for one
  package). The full suite and the scorecard run once before a merge (the reviewer does it), and Actions runs them again
  on `main`.
- A behavior change comes with a test. A bug fix starts with a test that fails (`docs/agents/debugging.md`).
- When adding or bumping a dependency, base image or GitHub Action, look up its current version first (`npm view`, the
  release page). Keep pnpm's `minimumReleaseAge` protection on.

## Pull requests

- Nothing reaches `main` except through a pull request that passed the local checks and a review by an agent that didn't write it.
  Then it is merged without waiting for the user, unless it comes from outside the project. How: `docs/agents/pull-requests.md`.
- The pull request body and the commit that lands on `main` say which model did what: `Designed-by:`, `Built-by:`,
  `Reviewed-by:`.

## Write it down

Someone who only clones this repo should be able to work the way we do. So anything another developer would need goes into the
repo's docs, in the same pull request as the change. A chat, a pull request comment or an agent's memory doesn't count. The review
fails a change that skips this.

| What changed | Where it goes |
| --- | --- |
| A module's interface, or a trap any change there can hit | the module's `CLAUDE.md`; a trap in one area, its feature design |
| How a feature works now | the feature's design in its module's `design/` folder |
| A design decision, and why; an idea turned down, and why | that feature design ("Why it's built this way", "Decided against"), else the module's `DESIGN.md`; `docs/DESIGN.md` only if modules share it |
| How we work | `docs/agents/`, or this file if every task needs it |
| What people see or run | `README.md`; where a feature is or how to use it, also `packages/mcp/src/help.ts` |

## Where to look

| When | Read |
| --- | --- |
| Working in a module | that folder's `CLAUDE.md` |
| Fixing a bug | `docs/agents/debugging.md` |
| Running the app, screenshots with sample data, Node in a cloud session | `docs/agents/running.md` |
| Sizing, handing over or batching work, specs, mockups | `docs/agents/workflow.md` |
| Opening, reviewing or merging a pull request | `docs/agents/pull-requests.md` |
| Which modules may use which, and which are ready for Sonnet | `docs/agents/modules.md` |
| How a feature works, why, or an idea that may have been turned down | the module's `DESIGN.md` and the feature design it lists |
| What modules share: the product, architecture, data model, security | `docs/DESIGN.md` |
| A screen | its board in `docs/mockups/` (start with the README there), then `docs/agents/ui.md` for sizes, colors and components |
| Logo, colors, Glen the mascot, app wording | `docs/brand/README.md` |
| Images, deploying, debugging a running server | `docs/agents/images-and-deploy.md` |
| What comes next | `BACKLOG.md` (this phase), `ROADMAP.md` (the order), `docs/agents/not-built-yet.md` |
| How one finished feature was specified | its folder in `docs/specs/`, only when working on that feature |

Keep this file to about a page: rules and pointers only. What was built when belongs in git history. README command blocks hold commands only, no `#` comments (zsh passes them as arguments); explain
them beside the block and put long-running commands last.
