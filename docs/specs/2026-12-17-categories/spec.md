# User-defined categories as a tree

BACKLOG item: "User-defined categories as a tree: create, rename, reorder, hide and group, with parents up to three
levels shown (comes before the budget engine; see docs/DESIGN.md "Budgeting")". The owner has since widened it: no
depth limit, and subcategories are optional detail under whatever level gets budgeted (see decision 2).

## Goal

People shape their own categories instead of living with the seeded list: add, rename, reorder, move under another
category, hide and delete (merging what used it), in a keyboard-friendly tree under Settings → Categories, nested as
deep as they like. Every category label in the app becomes its path ("Food › Dining out › Coffee"). Every change is
one undoable action that other tabs see straight away.

The budget engine comes later. This spec only records the model it will build (decision 3) and leaves room for it:
no budget data on `categories` yet.

## Decisions (the owner's defaults)

Each is written as decided.

1. **One tree table, any depth.** `categories` gets `parent_id`. Today's `category_groups` rows become top-level
   categories with the same ids, every existing category keeps its id, and `category_groups` is dropped. There is no
   depth limit; the only structural check is that a category can't go inside itself. Labels that cut across the tree
   are out of scope (budget engine). (Decided.)
2. **Any category can hold money.** Transactions, splits and rules can use any category, parent or not.
   Subcategories are optional detail: adding "Coffee" under "Dining out" leaves Dining out's existing transactions
   where they are. (Decided by the owner: subcategories are optional detail.)
3. **Budget level per branch (recorded now, built with the budget engine).** Categories nest to any depth. With the
   budget engine the user picks one budget level per branch, and different branches can budget at different depths
   ("Food" in one branch, "Dining out" in another). Spending filed at or below a budget level rolls up into it.
   Spending filed above a budget level (on an ancestor of a budgeted category) has no budget home, so choosing a
   budget level below a category that holds transactions will ask to move them down. Reports show a parent's own
   transactions as an extra line beside its children ("Dining out (other)"). No column is added now: nothing reads it
   until the engine exists, and the engine may express it as the category-to-bucket mapping table from
   docs/budget-engine-review.md §2, so a column today would guess that shape.
   *Kept on 12/24/2026, with one change: spending filed above the level gets an "other" envelope, so nothing has to be moved down (`docs/specs/2026-12-24-envelopes/`).*
4. **Delete merges, hide keeps.** A category nobody uses is deleted right away. A category in use asks for a merge
   target: any category outside the deleted subtree. Transactions, splits and rules move there, then the category is
   removed, all as one undoable action. Deleting a parent removes its whole subtree, with one merge target for
   everything in it. Hiding keeps the history: a hidden category leaves the pickers and the guesses but still shows
   on the rows that use it. Hiding a parent hides its subtree. (Decided by the owner: delete offers to move
   its transactions to another category.)
5. **UI.** Settings → Categories is a tree you can drive from the keyboard. Every label shows the full path, and
   pickers list every visible category by path. Long paths: table cells and picker rows truncate from the middle,
   keeping the first and last names ("Food › … › Coffee"), with the full path in a `title` tooltip; type-to-filter
   matches any part of the path. Pickers can create a category in place (decision 11). (Decided.)
6. **Ready to Assign is protected.** Today it's found by its name (`importer.ts` `startingBalanceCategory`). Once
   names can be edited, and debug bundles scrub them, a name lookup breaks. A `role` column marks it instead
   (`'ready_to_assign'`). It can be renamed and moved, but it can't be deleted or hidden and can't get children.
 (Decided.)
7. **Guesses skip hidden categories.** A rule or a payee history that points at a hidden category gives no guess.
   The rule itself stays as it is. (Decided.)
8. **Sibling names are unique**, ignoring case, after trimming. A name can't be empty and is at most 60 characters.
   The commands enforce this; there's no database index for it (see Edge cases).
9. **A parent in the category filter includes its subtree.** Picking "Food" in the Transactions category filter
   shows rows filed on Food or anything under it. An "only this category" option isn't needed now.
10. **Starter schemes (the owner's ask).** A small set of ready-made category trees for getting started, defined as
   data in `packages/core/src/category-schemes.ts` (original names, nothing tied to a product): **Simple** (about a
   dozen top-level categories, no subcategories), **Everyday detail** (two to three levels, e.g. Food › Groceries,
   Food › Dining out › Coffee, Home › Utilities › Electric), **Envelope starter** (today's seeded groups, which stays
   the seed for a new database) and **Needs, wants, savings** (three top-level categories with subcategories). Every
   scheme includes Ready to Assign (role kept). Settings → Categories has "Start from a template": pick one, see its
   tree as a preview, then apply. Command `applyCategoryScheme { schemeId, mode }`:
   - `replace`: allowed only while no transaction, split or rule uses a category other than Ready to Assign
     (a fresh start); deletes the other categories and inserts the scheme.
   - `add`: inserts only the scheme's categories whose path isn't there yet (case-insensitive path match), keeping
     everything that exists. Offered instead of replace once categories are in use.
   One undoable action either way. While the tree is still exactly the seed and nothing is categorized, the Categories
   screen shows a one-line nudge to pick a template.
11. **Create a category from the picker (the owner's ask).** Every category picker (row C, Enter/Tab, the add row,
   the split editor, bulk categorize, the details panel) ends with "+ New category “<typed text>”" when the typed
   text matches no existing path exactly. Choosing it opens a small "Under:" step in the same popover: "Top level"
   plus every visible category by path, type-to-filter, defaulting to the row's current category (so the usual move
   is making a subcategory of what's there) or, with none, Top level. Typing a path ("Dining out › Lunch", `>` works
   too) resolves the part before the last separator as the parent and skips the step when it matches one category.
   Enter creates it and applies it with the key's usual meaning (Enter picks and approves, Tab picks and moves on),
   create plus apply sent as one undoable action (one `x-gmoney-action`). Name rules as in decision 8; a refusal shows
   inline in the popover.

## Affected files

Change:
- `packages/core/src/migrations.ts`: migration 12.
- `packages/core/src/migrate.ts`: `Migration.foreignKeysOff` (see below).
- `packages/core/src/types.ts`: the new `Command` variants.
- `packages/core/src/commands.ts`: dispatch to the category commands. `categorize`, `split`, `addTransaction` and
  `createRule` keep their plain `categoryExists` check (hidden categories accepted).
- `packages/core/src/ledger.ts`:
  - `listCategories()` returns the tree;
  - `updateRow` versions `categories` (add it to `versioned`);
  - `seedCategories` seeds the tree;
  - `listPayees` returns no `lastCategoryId` when that category is hidden.
- `packages/core/src/txquery.ts`: the category filter expands each picked id to its subtree (recursive CTE over
  `parent_id`), for both `t.category_id` and the splits `EXISTS`.
- `packages/core/src/importer.ts`: `startingBalanceCategory` looks the category up by `role`, not by name.
- `packages/core/src/categorize.ts`: rule and history guesses ignore hidden categories.
- `packages/core/src/history.ts`:
  - category names become paths, with a fallback for deleted categories;
  - map `transaction.category_moved`.
- `packages/core/src/index.ts`: export the new helpers.
- `packages/fileimport/src/bundle.ts`:
  - `RULES`: `categories` gets its new columns, names become `text`, `category_groups` goes;
  - `SAFE_KEYS` gets `role`;
  - the report line "Category names kept" changes to "Category names replaced".
- `apps/server/src/app.ts`: `GET /api/categories?usage=1`.
- `apps/web/src/api.ts`: the `Category` type (drop `group_name`; add `parent_id`, `path`, `depth`, `leaf`, `visible`,
  `role`, `version`), plus `categoryLabel(c)` (full path) and `shortCategoryLabel(c)` (middle-truncated).
- Use the labels and list visible categories in:
  - `apps/web/src/Transactions.tsx` (picker, cell, bulk picker, split editor `<select>`);
  - `apps/web/src/Filters.tsx` (also: the filter chip names a picked parent as "Food and below");
  - `apps/web/src/AddRow.tsx`;
  - `apps/web/src/TransactionDetail.tsx`.
- `apps/web/src/App.tsx`: a Categories section in Settings, and refresh `state.categories` on `category.*` events.
- `apps/web/src/undo.ts`: `LABELS` for the new commands.
- Tests that use `group_name`: `packages/fileimport/test/bundle.test.ts`, and any others the type check finds.

Add:
- `docs/mockups/Categories.dc.html`, plus its entry in `docs/mockups/canvas.json` and the README table.
- `packages/core/src/categories.ts`: the tree read (paths, depth, visibility), validation, `CATEGORY_REFS`,
  `subtreeIds`, and the category commands' bodies.
- `apps/web/src/Categories.tsx`: the Settings screen.
- `packages/core/test/categories.test.ts`, `packages/core/test/migrate-categories.test.ts`,
  `apps/server/test/categories.test.ts`.

## Schema and API changes

### Migration 12 (`foreignKeysOff: true`)

`categories.group_id` is a foreign-key column, and SQLite can't drop it in place. The table is rebuilt with SQLite's
documented procedure, which needs foreign keys off. `PRAGMA foreign_keys` can't change inside a transaction, so
`migrate()` gets an opt-in flag for it:

1. Before `BEGIN IMMEDIATE`: `PRAGMA foreign_keys = OFF`.
2. Run the migration's SQL.
3. Run `PRAGMA foreign_key_check`. Any row it returns throws, which rolls the migration back.
4. `COMMIT`.
5. In a `finally`: restore the previous `foreign_keys` setting.

The SQL contains `DROP TABLE`, so the guard already treats it as destructive and keeps a `.pre-migration` copy.

```sql
CREATE TABLE categories_new (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  role TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
INSERT INTO categories_new (id, parent_id, name, sort, hidden, role, created_at, updated_at)
  SELECT id, NULL, name, sort, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM category_groups;
INSERT INTO categories_new (id, parent_id, name, sort, hidden, role, created_at, updated_at)
  SELECT c.id, c.group_id, c.name, c.sort, c.hidden,
         CASE WHEN c.id = (SELECT MIN(id) FROM categories WHERE name = 'Ready to Assign') THEN 'ready_to_assign' END,
         strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM categories c;
DROP TABLE categories;
DROP TABLE category_groups;
ALTER TABLE categories_new RENAME TO categories;
CREATE INDEX idx_categories_parent ON categories(parent_id);
```

`hidden` is the category's own flag. Whether it's visible is computed: it isn't when it or any ancestor is hidden.
So showing a parent again brings back its children as they were.

### Reads

`ledger.listCategories()` returns the categories depth-first by `sort` then `name`. Each one has:
- `id`, `name`, `parent_id`, `sort`, `hidden` (its own flag), `visible`, `depth` (1 for top level, no upper bound);
- `path` (its names from the top, as `string[]`);
- `leaf` (no children; for display only, it limits nothing), `role`, `version`.

`GET /api/categories` and `/api/state` return the same list. `GET /api/categories?usage=1` adds
`usage: { transactions, splits, rules }` to each category (its own, not its subtree's). `transactions` counts rows
that aren't deleted, so the delete dialog can say "214 transactions".

`categories.ts` exports `CATEGORY_REFS`: the columns that point at a category. Each entry has a table, a column, and
the event type used when that column is moved to another category. Merging on delete walks this list:

| Table | Column | Event |
|---|---|---|
| `transactions` | `category_id` | `transaction.category_moved`, every row including deleted ones, so the foreign key holds |
| `splits` | `category_id` | `split.category_moved` |
| `rules` | `set_category_id` | `rule.category_moved` |

Retail orders' `retail_product_categories.category_id` joins this list when that table lands. The payee guesses
("categorize learning") come from transaction history, so they follow the transactions without any extra step.

### Commands (`POST /api/commands`, all through `insertRow`/`updateRow`/`deleteRow`)

| Command | Fields | Does | Events |
|---|---|---|---|
| `createCategory` | `parentId: string \| null`, `name`, `index?` | Inserts the category at `index` among its siblings (the end when left out) and renumbers the siblings' `sort`. The parent's own transactions stay on the parent. Returns the category. | `category.created`, `category.reordered` |
| `renameCategory` | `id`, `version`, `name` | Validates the name and renames. | `category.renamed` |
| `moveCategory` | `id`, `version`, `parentId`, `index` | Reorders and reparents. Refuses a cycle. Nothing it uses moves. | `category.moved`, `category.reordered` |
| `setCategoryHidden` | `id`, `version`, `hidden: boolean` | Sets the category's own flag. | `category.hidden` / `category.shown` |
| `deleteCategory` | `id`, `version`, `mergeInto?` | If any category in the subtree is in use, `mergeInto` is required and must be an existing category outside the subtree. References move there, then the subtree's rows are deleted children first, so undo puts parents back first. | `*.category_moved`, `category.deleted` |

Every command does these checks:
- version check on the target row (409 with the current row on a stale version);
- names are trimmed, 1 to 60 characters, and unique among siblings ignoring case ("There's already a Groceries
  under Food");
- the parent exists and isn't the category or one of its descendants;
- the `role` locks from decision 6.

Siblings' `sort` changes go through `updateRow` without a version check, like `reorderAccounts`. A reference that
already points at its target is skipped. Undo reverses the whole action through `undoAction`. Field-level
conflicts refuse it, as everywhere else.

`categorize`, `split`, `addTransaction` and `createRule` keep `categoryExists` ("Unknown category"). Any category is
accepted, parent or leaf, hidden or not, so undo, bulk actions on old rows and re-applying a rule still work.

### Transactions filter

`txquery.ts` expands the picked category ids with `WITH RECURSIVE sub(id) AS (SELECT id FROM categories WHERE id IN
(...) UNION SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id)` and matches `t.category_id IN sub` or a
split in `sub`. The facet counts for the category column stay per category (own rows only).

### History

`transaction.category_moved` shows as "Category moved from Coffee to Dining out › Coffee (categories reorganized)".
Category names in history are paths. For a category that has since been deleted, the name comes from the `row.name`
of the `category.deleted` event's `undo` data.

### Debug bundle

```ts
categories: { id: "keep", parent_id: "keep", name: "text", sort: "keep", hidden: "keep", role: "keep",
  created_at: "stamp", updated_at: "stamp", version: "keep" },
```

`role` is added to `SAFE_KEYS`. Category events keep `name` in their data, and the JSON walker scrubs it as text.

### Seeding

New databases are seeded as a tree: the five groups become top-level parents with today's children, and Ready to
Assign gets `role = 'ready_to_assign'`. Seeding runs only when `categories` is empty. That can't happen after the
first seed, because Ready to Assign can't be deleted.

## Edge cases

- **Two tabs rename or move the same category:** the second one gets a 409 and the screen reloads that row.
- **Moving a category under itself or its own descendant:** refused ("A category can't go inside itself"). The UI
  disables those drop targets and the indent.
- **Very deep or long paths:** allowed. Cells and pickers truncate from the middle with the full path in a tooltip;
  the Settings tree indents each level by a fixed step and stops adding indent past the sixth level (a depth number
  shows instead), so a narrow screen stays readable.
- **Adding a child to a category in use:** nothing moves. The parent keeps its own transactions; the Settings row
  shows its own count beside the children so it's visible.
- **Merge target inside the subtree being deleted, or missing:** refused. A parent is a valid target. A hidden
  target is allowed but isn't offered in the picker.
- **A transfer row:** it has no category, so a merge never touches it.
- **Rows that are pending, reconciled or approved:** they move too. A category is the user's field, and the move
  changes nothing the bank owns. `approved` and `category_source` stay as they are.
- **A split whose parts end up in the same category after a merge:** it stays split. Parts aren't combined
  automatically.
- **Filtering by a parent whose subtree has hidden categories:** they're included; hiding is about pickers, not
  about what a filter finds.
- **Undo after another change touched a moved row:** undo refuses as a whole and names the rows, as for every action.
- **Undoing a delete after a sibling with the same name was created:** the old category comes back next to it, so
  two siblings share a name. This is allowed (there's no unique index), and the next rename asks for a different
  name. This is also why a unique index isn't used: scrubbed bundle names could collide.
- **A group with no categories in an existing database:** it becomes a top-level category like any other.
- **A guess or the add row's "last time" category is hidden:** no guess is made. Rows already guessed stay as they are.
- **Hiding a parent:** its subtree leaves the pickers. Rows that use any of those categories still show their
  path, dimmed and marked "hidden".
- **Ready to Assign:** delete and hide are disabled in the UI, and the commands refuse them ("Ready to Assign is
  needed for starting balances"). It can't get children.
- **A large merge** (thousands of rows): it's one action of per-row events, well under undo's 100,000-event cap.
- **A database opened from a debug bundle:** names are scrubbed, but Ready to Assign is still found through `role`.
- **Debug bundles from before migration 12** still open, because they go through `migrate()`.

## Acceptance criteria

1. Migrating a v11 database with data: groups become top-level categories with the same ids, and every category
   keeps its id, parent, sort and hidden flag. Transactions, splits and rules still resolve, `foreign_key_check` is
   empty, a `.pre-migration` copy exists, and `category_groups` is gone.
   (`migrate-categories.test.ts`)
2. A migration that leaves a foreign-key violation rolls back, and `foreign_keys` is on again afterwards.
   (`migrate-categories.test.ts`)
3. Create, rename, move, hide/show and delete each work, each writes its events, and each is undone and redone by
   `undoAction`. A five-level tree can be built and moved around. (`categories.test.ts`)
4. The checks refuse what they should: an empty name, a duplicate sibling (any case), a cycle, or a stale version
   (409). (`categories.test.ts`, `apps/server/test/categories.test.ts`)
5. Adding a child to a category with transactions, splits and rules leaves all of them on the parent.
   (`categories.test.ts`)
6. Deleting a used subtree without `mergeInto` is refused, and a `mergeInto` inside the subtree is refused. With a
   valid target (a parent included), every reference moves and the subtree is gone. One undo brings the categories
   and their references back. (`categories.test.ts`)
7. `categorize`, `split`, `addTransaction` and `createRule` accept a parent and a hidden category, and refuse an
   unknown id. (`categories.test.ts`)
8. Guesses skip hidden categories, and `startingBalanceCategory` works after Ready to Assign is renamed.
   (`categories.test.ts`, `manual.test.ts`)
9. Filtering Transactions by a parent returns rows filed on it and on every descendant, including split rows.
   (`txfilters.test.ts`)
10. Transaction history shows the move line and the paths, including the name of a deleted category.
    (`detail.test.ts`)
11. The debug bundle covers every new column, scrubs category names, and a bundle opened as a household still finds
    Ready to Assign. (`bundle.test.ts`)
12. `pnpm eval` stays at zero errors at `--every 1/2/3/5` (CI).
13. Manual check: Settings → Categories matches the board, and every action works from the keyboard (see
    `tasks.md`). Labels show paths in the table, the picker, the filters, the add row, the split editor and the
    detail panel; a long path truncates in the middle with the full path on hover. Renaming in one tab updates
    another tab without a reload.

## Out of scope

- Choosing the budget level per branch, the move-down prompt, labels across the tree, category-to-bucket mapping,
  targets: these come with the budget engine (decision 3 records the model).
- Reports, including the parent's "(other)" line for its own transactions.
- An "only this category" option in the filter.
- Revisiting the seeded Emergency Fund (the budget-engine review calls it a reserve, not a spending category).
- Importing YNAB's category groups: that's the YNAB import item, which maps them onto this tree.
- A payees page and payee merges.
