# Local category guess ("like 12 similar rows")

## Goal

When rules, the inflow rule and the payee's history have nothing to say, gmoney guesses a category from the user's
own approved rows with a small statistical model, with no LLM involved. It runs inside the server process, retrains from
the database in milliseconds whenever approved rows change, and shows up in To review as Glen's guess with a reason
("like 12 similar rows you approved"). The LLM only sees the rows that are still uncategorized after this (new
merchants with nothing like them in the user's history). The guesser can be called on its own, so the later "compare
the category guessers" item can reuse it.

## Decisions

- **Algorithm: multinomial naive Bayes** with Laplace smoothing (alpha = 1), not nearest neighbours. It is a count
  table: one pass over the rows to train, rows can be added one at a time (the eval replays a year row by row), each
  guess costs the same no matter how big the history is (k-NN scans every row on every guess, which matters on a
  500-row import), it is deterministic, and there is no distance function or k to tune. The one thing k-NN gives for
  free, a count of similar rows, is computed separately for the winning category only (below).
- **No migration.** The model lives in memory, built from the database on demand and cached per `Db` (a `WeakMap`).
  The cache key is one aggregate query:
  `SELECT COUNT(*), COALESCE(SUM(version),0), COALESCE(MAX(updated_at),'') FROM transactions WHERE approved = 1 OR category_source = 'user'`
  plus `SELECT COALESCE(SUM(version),0) FROM accounts` (on-budget and type changes move rows in or out of the training
  set). Approving, recategorizing, splitting, linking a transfer or deleting bumps a row's version, so the key moves;
  importing new unapproved rows doesn't, so an import doesn't retrain. The reason's count is written into the event
  data (`similar_count`), which the history panel already reads, so no column is needed. Trade-off accepted: the To
  review mark's tooltip gives the reason without the number; the count is in the details panel (D).
- **`category_source` value: `similar`.** Shown as Glen's guess: the gold ✦ mark (the same glyph as `model`, since
  gold ✦ means Glen whatever produced it) with its own CSS class `similar` and label.
- **Guess order** (`categorize`): rule → inflow → history → **similar** → nothing. LLM proposals come after: the
  proposal path already refuses a row that has a category (`has_category` in `proposals.ts`), so the LLM is only asked
  about what is left.

## The guesser (`packages/core/src/similar.ts`, new)

**Training rows**: exactly the rows `countedHistory` in `categorize.ts` counts (approved or categorized by the user, not
deleted, category set, no splits, not a transfer, not a starting balance, not an inflow to an on-budget
checking/savings/cash account). Refactor `countedHistory` so both use one SQL filter (export the WHERE fragment or a
`trainingRows(db)` reader; don't copy it). Text is `bank_description`, else the payee's name (hand-entered rows). At most
the 50,000 most recent rows (by date, created_at, rowid).

**Features** of a row (training and guessing alike), each counted once per row:
- `w:<TOKEN>` for each description word: uppercase, every run of characters other than A–Z and 0–9 becomes a space,
  split; drop tokens containing a digit, tokens shorter than 3 characters, and the stoplist `POS DEBIT CREDIT PURCHASE
  CARD CHECKCARD VISA ACH WWW COM THE AND INC LLC`; deduplicate.
- `p:<payeeId>` when the row has a payee (for a guess: the alias payee if any, else the payee the importer resolved).
- `a:<accountId>`.
- `s:-` or `s:+` for the sign of the amount.
- `b:<n>` for the size of the amount in cents: 0 under 500, 1 under 1,500, 2 under 4,000, 3 under 10,000, 4 under
  25,000, 5 under 100,000, 6 otherwise.

**Scoring**: for each category c with training rows,
`log((rows_c + 1) / (N + C)) + Σ_f log((count_{c,f} + 1) / (total_c + V))` over the input's features, where N is the
training row count, C the number of categories seen, total_c the feature count in c, V the number of distinct features.
Posterior is the softmax over those scores. Only visible categories (`categoryVisible`) can win; ties go to the
lower category id. Features are summed in sorted order so results are bit-for-bit repeatable.

**Abstain** (return no guess) unless all of these hold, with the constants in one exported `SIMILAR` object:
- `minTraining: 30` training rows in the household;
- `minSimilar: 3` similar rows (below);
- `minConfidence: 0.8` posterior for the winner.

**Similar rows**: training rows in the winning category that share at least one `w:` feature or the `p:` feature with
the input. This keeps account, sign and amount from guessing on their own: a new merchant whose words match nothing
abstains and is left for the LLM. The model keeps each row's feature set per category to count these.

**API** (exported from `@gmoney/core`):
- `SimilarModel` with `add(row: TrainingRow)` and `guess(input, isVisible): { categoryId, confidence, similarCount } | null`
  (pure, no database; the eval uses it directly).
- `featuresOf(input: { text: string; payeeId: string | null; accountId: string | null; amount: number }): string[]`.
- `similarModel(ledger): SimilarModel`: the cached model for this household (rebuilds when the key moves).
- `guessSimilar(ledger, input)`: the stand-alone call for the comparison item.

## Affected files

- `packages/core/src/similar.ts` (new), `packages/core/src/index.ts` (exports).
- `packages/core/src/categorize.ts`: `CategoryGuess.source` gains `"similar"` and a `similarCount: number | null`;
  `categorize` takes an optional `similar?: SimilarModel` (else uses `similarModel(ledger)`) and tries it after
  history; `countedHistory` shares its filter; `reguessWaiting` builds the model once per call and never lets a
  `similar` guess replace a `model` guess (rule and history still supersede an LLM proposal as today).
- `packages/core/src/importer.ts`: `Ctx` gets a lazily built `similar` model (once per batch); `createTransaction` and
  the bank-update re-guess pass it to `categorize` and add `similar_count` to the event data when the source is
  `similar` (`transaction.imported` data, `transaction.bank_updated` extra).
- `packages/core/src/history.ts`: `categoryLine` and `rebuildInitial` accept `similar`; the entry carries
  `similarCount` from the event's `similar_count`.
- `packages/core/src/types.ts` and `apps/web/src/api.ts`: `category_guessed.how` gains `"similar"`, plus
  `similarCount?: number`.
- `apps/web/src/Transactions.tsx`: `MARKS.similar = { glyph: "✦", label: "Guessed by Glen from rows like this one you approved. Approve to keep it, or pick another category." }`.
- `apps/web/src/styles.css`: `.source-mark.similar` styled like `.source-mark.model`.
- `apps/web/src/TransactionDetail.tsx`: "Category guessed by Glen: Groceries, like 12 similar rows you approved"
  (without a count: "…from similar rows you approved").
- `packages/fileimport/src/bundle.ts`: `similar_count` added to `SAFE_KEYS` (a count). No new columns.
- `packages/eval/src/ai/categorize.ts` (new), `packages/eval/src/ai/index.ts`, `apps/cli/src/index.ts` (eval).
- Docs: `docs/DESIGN.md` ("The bar to meet", category guesses), `CLAUDE.md`, `README.md`, the Transactions board's
  marks legend in `docs/mockups/` if it lists the marks.

## Schema and API changes

- No migration, no new table or column, no new command or route. New `category_source` value `similar`; new event
  data key `similar_count` on `transaction.imported`, `transaction.bank_updated` and `transaction.reguessed`.
- CLI: `gmoney ai eval --feature categorize [--source builtin|history]` runs without a provider (below).

## Eval

`packages/eval/src/ai/categorize.ts`:
- `categorizeRows(seed = 20261217)`: a deterministic made-up year of about 600 labelled bank rows on the starter
  categories, built with the same seeded generator as `household.ts`: about 30 merchants, each with 2–3 bank-style
  description variants (processor prefixes like `SQ *` and `TST*`, store numbers, city and state suffixes) so the
  importer's naming (`payeeNameFromDescription`) sometimes makes different payees for one merchant, and about 10
  merchants first seen in the last quarter, half of them sharing a word with a known kind ("… COFFEE", "… FUEL",
  "… MARKET") and half sharing nothing. Income and transfers are left out (the inflow rule and transfer matching cover
  them).
- `replayCategorize(rows)`: walks the rows in date order; for each, asks each guesser using only the rows before it,
  then adds the row as approved with its true category. Guessers: `history` (the payee default via `defaultOf` over
  earlier rows with the same payee, the payee named by `payeeNameFromDescription`, or the row's payee id for
  `--source history`) and `history+similar` (history, else `SimilarModel.guess`). Metrics per guesser: `cases`,
  `right`, `wrong`, `none`, `accuracy` = right / cases, `precision` = right / (right + wrong).
- `--source history` replays the household's own training rows in date order: read-only, in memory, nothing stored
  and nothing leaves the machine. The CLI prints both guessers side by side.
- Results are **not** written to `ai-benchmarks.json`: that file is per LLM model class and feeds `rateModel`, and this
  suite is deterministic and free to rerun, so the numbers are pinned by the test instead.

## Edge cases

- **Fewer than 30 training rows, or a new merchant with no shared word or payee**: abstain; the row stays
  uncategorized (and open to an LLM proposal).
- **Winner is a hidden category**: the best visible category wins if it clears the threshold, else abstain.
- **Transfer-like rows**: the importer already drops any non-rule guess for them (`transfer_like && source !== "rule"`);
  unchanged. Linked transfers, split rows and user or system categories are never touched (`guessOnly` in
  `reguessWaiting`, the existing checks in the bank-update path).
- **Approved rows**: never re-guessed (`reguessWaiting` reads `approved = 0` only; the import path only guesses new
  rows and un-touched bank updates).
- **A row already holding Glen's LLM guess (`model`)**: a `similar` guess never replaces it or supersedes its proposal.
- **Approving more rows**: the cache key moves and the next guess retrains. Rows already waiting keep their guesses until
  something re-guesses them (a new rule, a rename, a bank update); no re-guess on every approval.
- **Big histories**: training capped at 50,000 rows; one build per import batch or re-guess pass, not per row.
- **Undo**: guesses are written through `insertRow`/`updateRow` as today; nothing new to reverse.
- **Scorecard**: the mock-bank corpus approves nothing, so the guesser abstains (fewer than 30 training rows) and
  `pnpm eval` is unchanged; a test asserts this.
- **Determinism**: sorted feature order, tie on lower category id, confidence rounded to 2 decimals.

## Acceptance criteria

1. With 30+ approved Groceries/Coffee/Dining rows, importing `"SQ *HILLTOP COFFEE 0412"` (unseen payee, shares
   `COFFEE`) gets Coffee with `category_source = 'similar'`, a confidence ≥ 0.8 and `similar_count` in the event
   (`packages/core/test/similar.test.ts`).
2. A rule, the inflow rule or payee history wins over `similar` whenever it applies (same test file).
3. Fewer than 30 training rows, fewer than 3 similar rows, or a posterior under 0.8: no guess (same).
4. Approved, split, transfer-linked, user- or system-categorized rows and rows holding a `model` guess are unchanged by
   `reguessWaiting` (same).
5. The model is rebuilt after an approval and not during an import of unapproved rows (spy on the build; same).
6. The history panel shows "Category guessed by Glen: Coffee, like N similar rows you approved"
   (`packages/core/test/detail.test.ts`, plus a manual check in the details panel).
7. The To review row shows the gold ✦ with the `similar` label (manual check).
8. `replayCategorize(categorizeRows())` is identical on two runs; `history+similar` has higher accuracy than
   `history`, its precision is at least 0.9, and its wrong count exceeds history's by at most 2% of cases
   (`packages/eval/test/ai.test.ts`).
9. `pnpm eval` stays at zero errors at `--every 1/2/3/5` (CI), and a debug bundle of a household with `similar`
   guesses builds (`packages/fileimport` bundle test).

## Out of scope

- Showing guessers side by side in transaction details ("compare the category guessers", a later item); this spec only
  keeps `guessSimilar` callable on its own.
- Guessing for the add row (it keeps the payee default), guessing splits, and guessing payees.
- Re-guessing waiting rows after each approval; a setting to turn the guesser off; showing the count in the To review
  tooltip (would need a column).
- Recording results in `ai-benchmarks.json`, and any UI for the eval in Settings → AI.
