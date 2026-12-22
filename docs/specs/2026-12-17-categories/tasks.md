# Tasks: user-defined categories as a tree

Spec: `spec.md` in this folder. Work top to bottom.

## Mockup first

- [x] Read `docs/mockups/README.md` and one existing board (`TopBar.dc.html`) for the format. Then add
      `docs/mockups/Categories.dc.html`, the Settings → Categories screen, using made-up data.
      The board shows:
      - a tree of mixed depth (for example "Food › Dining out › Coffee", "Home › Utilities › Water", a top-level
        "Gifts" with no children);
      - a parent that holds its own transactions, its own count shown beside its children;
      - a hidden category, dimmed with "hidden";
      - Ready to Assign, with delete and hide disabled;
      - inline rename;
      - the delete dialog with the merge picker (any category outside the subtree, by path);
      - a long path truncated in the middle in a picker row, with its tooltip;
      - a key legend: ↑/↓ move, ←/→ collapse and expand, Enter rename, N new after, Shift+N new inside, H hide or
        show, Delete, Alt+↑/↓ reorder, Alt+←/→ outdent and indent;
      - a narrow layout where a row menu replaces drag and drop.

      No Glen: this is a dense working view. Add the board to `canvas.json` (row 1, after `TopBar.dc.html`) and to
      the README table.

## Core

- [x] `migrate.ts`: add `Migration.foreignKeysOff`. Turn foreign keys off before `BEGIN`, run
      `PRAGMA foreign_key_check` before `COMMIT` (throw if it returns rows), and restore the setting in `finally`.
- [x] `migrations.ts`: migration 12, as written in the spec, with `foreignKeysOff: true`.
- [x] `ledger.ts`:
      - add `categories` to `updateRow`'s versioned tables;
      - change `seedCategories` to seed the tree and mark Ready to Assign's `role`.
- [x] `categories.ts`:
      - the tree read (`path`, `depth`, `leaf`, `visible`) and `listCategories()`, which `ledger.ts` then calls;
      - `subtreeIds(id)`;
      - name and cycle checks (no depth check);
      - `CATEGORY_REFS`;
      - `moveReferences(from, to)`.
- [x] `types.ts` and `commands.ts`: `createCategory` and `renameCategory`, with sibling renumbering.
- [x] `moveCategory`: reorder, reparent, cycle check.
- [x] `setCategoryHidden` and `deleteCategory`: merge into any category outside the subtree, then delete the
      subtree children first.
- [x] Wire in the Ready to Assign locks: no delete, no hide, no children.
- [x] `txquery.ts`: expand picked category ids to their subtrees with a recursive CTE.
- [x] `importer.ts`: `startingBalanceCategory` looks up by `role`.
- [x] `categorize.ts`: rule and history guesses ignore hidden categories.
- [x] `ledger.ts` `listPayees`: return no `lastCategoryId` for a hidden category.
- [x] `history.ts`:
      - category names as paths, with the deleted-category fallback;
      - map `transaction.category_moved`.
- [x] `index.ts`: export what the server and web need.

## Server and bundle

- [x] `app.ts`: `GET /api/categories?usage=1`.
- [x] `bundle.ts`:
      - the `categories` rules;
      - remove `category_groups`;
      - add `role` to `SAFE_KEYS`;
      - update the report line.

## Web

- [x] `api.ts`: the new `Category` type, `categoryLabel(c)` and `shortCategoryLabel(c)` (middle truncation).
- [x] Replace every `group_name` use with the labels in:
      - `Transactions.tsx` (cell, picker, bulk picker, split editor);
      - `Filters.tsx` (chip says "Food and below" for a parent);
      - `AddRow.tsx`;
      - `TransactionDetail.tsx`.

      Pickers list every visible category by path, filter on any part of it, and put the full path in `title`.
      Rows that use a hidden category show it dimmed with "hidden".
- [x] `App.tsx`: refresh `state.categories` when a `category.*` event comes in over SSE.
- [x] `Categories.tsx` and the Settings section in `App.tsx`, built from the board:
      - tree, inline rename, add;
      - drag and drop plus Alt+arrow reorder and reparent (descendants disabled as targets);
      - hide toggle;
      - delete with the merge picker.

      Every write sends one `x-gmoney-action`, so one undo reverses it. Show 409 and refusal messages inline.
- [x] `undo.ts`: `LABELS` for the five new commands.

## Tests

- [x] `packages/core/test/migrate-categories.test.ts` (acceptance 1 and 2).
- [x] `packages/core/test/categories.test.ts` (acceptance 3 to 8).
- [x] `packages/core/test/txfilters.test.ts`: a parent filter includes its subtree and split rows (acceptance 9).
- [x] `apps/server/test/categories.test.ts`: the routes, 409, and `usage=1`.
- [x] Fix tests that use `group_name` (`packages/fileimport/test/bundle.test.ts` and any the type check finds).
- [x] Extend `detail.test.ts` (history lines) and `bundle.test.ts` (scrubbed names, Ready to Assign found by
      `role`).

## Docs

- [x] `docs/DESIGN.md`:
      - data model row: `categories` is a tree with `parent_id`, `role` and `version`; any category can hold
        transactions;
      - Budgeting, in these words: "Categories nest to any depth. With the budget engine the user picks one budget
        level per branch (different depths in different branches); spending filed at or below that level rolls up
        into it. Spending filed above a budget level (on an ancestor of a budgeted category) has no budget home, so
        choosing a budget level below a category that holds transactions will ask to move them down. Reports show a
        parent's own transactions as an extra line beside its children." Replace any "up to three levels" wording;
        note the tree is built while budget levels and labels are still planned.
- [x] `CLAUDE.md`:
      - replace "First gap: users can't define their own categories yet..." and "up to three levels shown" with
        what's built and the budget-level-per-branch model above (short);
      - the debug bundle note: category names are now `text`.
- [x] `README.md`: add Categories to the feature list, if it has one.
- [x] Don't check anything off in `BACKLOG.md`.
- [x] Note in `docs/specs/2026-12-16-retail-orders` that `retail_product_categories` joins `CATEGORY_REFS` (done: it obviously must).

## Checks

- [ ] `pnpm typecheck` and the targeted tests locally: `packages/core`, `packages/fileimport` and
      `apps/server` category tests.
- [ ] Manual check (acceptance 13) with `pnpm dev`, using two tabs.
- [ ] Push, then read CI's `test` run for the full suite and `pnpm eval` at `--every 1/2/3/5`, which must have zero
      errors.

## Added after the first build (the owner's asks)

- [x] Board: add the template picker (scheme list, tree preview, replace or add) and the picker's "+ New category" with its "Under:" step to `docs/mockups/Categories.dc.html` (or Transactions.dc.html for the picker), made-up data.
- [x] `packages/core/src/category-schemes.ts`: the four schemes as data; `seedCategories` uses Envelope starter.
- [x] `applyCategoryScheme { schemeId, mode: 'replace' | 'add' }` through the row helpers, one action; replace refused once anything uses a category other than Ready to Assign. `GET /api/category-schemes` lists them. Tests: replace on fresh data, replace refused when in use, add skips existing paths (any case), undo restores.
- [x] Settings → Categories: "Start from a template" with preview and the right mode, and the nudge while the tree is the untouched seed.
- [x] Pickers: "+ New category" with the "Under:" step, path typing, create plus apply as one undoable action, everywhere a category is picked. Web test for path parsing and the default parent.
- [x] DESIGN.md: a line each for starter schemes and creating from the picker.
