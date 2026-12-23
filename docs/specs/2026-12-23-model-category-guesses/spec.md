# Category guesses from a model

## Goal

A model the person picked guesses categories for the rows no built-in way could answer, and a test shows how well each model does it.
It starts on the model Ask Glen uses. Phase D of `docs/specs/2026-12-17-ai-features`, categories only.

Board: `docs/mockups/GuessModel.dc.html`, approved.

The switches for similar rows and "Same payee?" are removed separately. Here those two are always on and aren't AI features.

## The feature

`FEATURES` gains `categorize`: "Category guesses", trigger `auto`, manifest version 1, data classes `categories`, `descriptions`, `payees`,
`amounts`. No dates, memos, accounts or balances. Off until switched on.

### Same as Ask Glen

- A feature row with **no provider and no model** follows Ask Glen: provider and model are looked up at each call, by one function in
  `packages/ai` that the runner, the ratings and the settings view all use. No migration. It follows Ask Glen's choice even when Ask Glen is off.
- `setAiFeature` refuses to switch on a feature without a provider. It gets a `follow` flag, allowed for `categorize` only; the route then passes the
  followed provider's location and epoch, and consent is stored for that provider. Allow sends the provider id and consent epoch the dialog showed; if either
  has changed since, the route answers 409 and stores nothing, and the page asks again with the current one.
- Following isn't consent. Consent stays per feature and provider. When Ask Glen moves to a cloud provider that category guesses
  may not use yet, guessing pauses and the row says "Paused: OpenRouter isn't allowed yet" with Allow. A model on the network needs none.
- Ask Glen has no model: the row shows "Same as Ask Glen" with its switch disabled, "Choose a model for Ask Glen first" in the `title`.

## Guessing

Order stays: rule, inflow, history, imported, similar, then the model. `categorize` never calls a model. The model's guess is a **proposal**
(origin `feature`, name "Glen", the model and the call id), so review, undo, dismissal and history work as they do for an assistant's.

### Which rows

A core read helper, `ledger.rowsForModel(limit)`, returns waiting rows with no category that `proposeOne` would accept: not approved, split, a transfer or
possible transfer, a starting balance, tracking only, cleared on purpose, or already holding an open or dismissed suggestion. It shares those checks with `proposeOne`
instead of copying them. It leaves out two more kinds: pending rows, which wait until they post since their description can change, and rows
with no bank description, which a person entered.

Rows with the same payee, the same description key and the same sign of amount are one question, sent with the newest row's amount; the answer goes on each. The
payee counts because one description can cover several payees (`payee-split.ts`). Newest first.

### What is sent

One request holds up to 20 questions: description, payee, amount. It also has the visible categories as full paths, and up to 40 examples
("payee, category") from the person's own approved payees: those that share a word with a question first, then the most used. Categories and examples get
short numbers, never ids from the database. The answer is JSON checked against a schema: for each question a category number, or none. The prompt says to
answer none when unsure. `maxTokens` is 4,096, since thinking models spend part of it first. An unknown number counts as none. There is no confidence number: models state it badly, and no setting is needed without it.

Descriptions and payees are text from outside. They go in as data, no tools are offered, and an answer can only be one of the listed categories.

### When

Five things start a job: the end of a sync, imported rows, switching on, giving permission (Allow on a paused row), and a change of model (Ask Glen's too, when followed). It starts five seconds after the last
of these, never inside the request, one per household at a time. Imported rows are recognized in the event log: on `ledger.onCommit` the server
looks at the events since the last one it saw for `transaction.imported`, `transaction.reimported` or `transaction.restored`, so a new way to import needs no call of its own. Any other
commit (an edit, an approval, the job's own writes) starts nothing.

- **Switching on covers the rows already waiting**; the consent dialog says how many.
- The row shows "Guessing 140 of 412" with Stop, which ends this job; the next of the five starts a new one.
- Every row is checked again when its answer is written: one the person changed meanwhile is skipped by `proposeOne`.
- An unreachable provider, a refused call or a used-up limit ends the job and shows one line on the row. The next sync tries again, never an edit. A rate limit is waited out as in
  `runSuite`; move that wait to one shared helper.
- Never for a clone or an opened debug bundle (their features are off already).

### Not asking twice

A question answered "none" must not be paid for at every sync. A new table, `ai_asked (transaction_id, feature, provider_id, model, asked_at, call_id)`, is a log like `ai_calls`:
written directly, outside undo. A row already asked with the same provider and model is left out; another model asks again. It's written with the answers, for
every row of every question in a batch that came back: with a guess, none, an unknown number, a missing answer or broken JSON, and also when `proposeOne` then skipped
the row. Only a call that failed writes nothing. The migration takes the next free number and needs the debug-bundle rule, export and backup coverage.

### Limits

`PROPOSAL_LIMITS` caps an origin at 200 open and 500 a day, meant for outside assistants. The `feature` origin gets its own: 2,000 open, no daily cap, not
counted toward the household's 1,000. The job reads the room left before each request and asks only what fits; at none it stops, and the row says "2,000 guesses are waiting
for review". `proposeItems` takes 50 at a time, so the answers are written in chunks of 50. The provider's own limits still apply.

## Testing models

`runSuite` learns the feature `categorize`, in the same batches of 20 as real use, through the same request builder.

| Test on | Rows | Leaves the machine |
| --- | --- | --- |
| Your transactions | up to 100: the newest approved row of each of the 100 payees used last | yes, to the model tested |
| Made-up transactions | 60 fixed rows over a starter category scheme | made-up data only |

- **Your transactions** is the default once 20 payees have an approved, categorized row. Below that it's listed as "Your transactions (12 of 20)" and can't be picked.
- The rows are the training rows (`trainingRows`: no transfers, splits or starting balances), filtered further to approved ones whose category is visible. None of the 20 payees in a
  batch is among that batch's examples. Ask on a row leaves out that row's payee the same way.
- The made-up test takes its categories, examples and Without a model from the made-up ledger only.
- The right answer is the category on the row. An answer in a parent or sibling category is wrong.
- A cloud provider that category guesses may not use yet is asked about before each such test. That yes covers one run and is not stored as consent. The runner checks it on the
  server, with the provider id and epoch the dialog showed as above. In the CLI, `--source history` with a cloud provider needs `--allow-cloud` for that run and refuses without it. An eval call with real rows needs either the stored consent or this run's, at the current manifest version and provider epoch. The existing rule, that an
  eval without consent takes only a ledger marked as made up, stays.
- **Without a model** is the similar-rows guess on the same rows, each payee left out of what it learns from. It's worked out on the spot, not stored.
- Results per row are kept: the transaction id, the guess and the right category's id, no text. For your own transactions the debug bundle drops
  them, and a deleted transaction's line is left out when shown.
- "None" is not `invalid`: metrics gain `noGuess`. `confidentWrong` holds the wrong guesses. Time and cost are for the whole run, scaled to 100 rows.

**Rating.** Good: 75% right or more, and 15% wrong or less. Okay: 55% right or more. Else Not recommended. `THRESHOLDS` gains the limit on wrong guesses. A run on
your transactions beats one on made-up rows, then benchmarks as today. `gmoney ai benchmark` includes the made-up set. The limits are a first guess: check them against real runs
in step 2.

## The screen

- **Features.** Two rows alike. "Same as Ask Glen" is the first choice in the provider list, with the model it means beside it in quiet text. The line below has the
  rating, "86% right", Test models and What it shares. Ask Glen's row takes the same shape; its longer sentence moves to the badge's `title`. "Good" is only shown with its percentage.
- **Test models** opens Test results on that feature and moves the focus there. "Run the built-in test" goes away: running is done in one place.
- **Test results.** Tabs per feature. Category guesses has its own columns: Right, Wrong, No guess, Time, Cost. Best first; "Without a model" always last. One line for each model:
  its newest run for the chosen "Test on". Ask Glen keeps its columns.
- **Wrong** opens the list of misses: the bank's description, the guess, yours. Three at first, then Show all.
- **Use** puts that model on the feature through the same path as the picker, so consent and Not recommended still ask. The one in use reads "In use".
- **Running.** Its row fills in at the top, Stop takes the place of Run test. It goes on when Settings is closed, as now.
- **On a transaction.** Compare guesses gets Ask on Glen's line when the feature is on and the row can have a category. The answer shows there with the model's name.
  It changes nothing, isn't kept, and the question goes in Activity. A row that was asked and got none reads "No guess"; `compareGuesses` gains `not_asked`, `no_guess` for that.
- In To review a guess looks as it does today: gold mark, dashed box. History says "Guessed by Glen" with the model.
- Only the household's owners change settings, run tests or stop a job. Ask is `POST /api/transactions/:id/ask-guess`, for owners and members, since it spends money; view-only people don't see it.
- Both dialogs name the examples too: "Up to 40 payees you've categorized, as examples".
- Phone: as on the board. The tabs become a list, the table becomes rows.

## Decided against

- **Copying Ask Glen's model when switching on.** The two would drift apart as soon as one is changed.
- **One consent for both features.** They send different data at different times, one of them by itself.
- **A confidence limit to set.** See above; "no guess" does the job.
- **The model checking or replacing built-in guesses.** They come from the person's own choices, are free and stay at home. Comparing is what the test and Ask are for.
- **Asking about each row.** The same shop fifty times would cost fifty questions.

## Later

Automatic choice of model per request (in the backlog), order items, payee names, rule ideas.

## Tests

1. Following: Ask Glen's model changes and the next call uses it; a cloud provider without consent refuses and sends nothing; Allow after Ask Glen moved answers 409; switching on without Ask Glen's model is refused.
2. A request holds only the four declared classes and no database id; long digit runs are scrubbed; a description that gives orders changes nothing but, at worst, its own guess.
3. `rowsForModel` and `proposeOne` agree on every kind of row but pending and hand-entered ones. A user's category, an approved row, an open suggestion and a transfer are never touched.
4. One question for rows with one key; the answer lands on each; a refund and a purchase are asked apart, and so are two payees that share a description. Over 50 rows for one answer all get it. With no room left, nothing is sent.
5. None, an unknown number, broken JSON, a missing question: no guess, and the others in the batch still count.
6. A row edited while the model thinks keeps the edit. Undo of a guess works. An asked row isn't asked again by the same model, and is by another.
7. An import in one go makes one job. An edit or approval starts none, also after Stop or a failure. Allow on a paused row starts one. Stop, a failure and a used-up limit each end it, and the next sync starts again.
8. A test on your own rows: refused without consent, one run's yes doesn't allow a second, the payee is never in its own examples, hidden categories and unapproved rows are left out, nothing in the ledger changes.
9. Rating limits at their edges, and your own run before the made-up one.
10. Export, backup, clone and bundle with the new table and the results of a test on your own rows.
11. Web: every state on the board, Use asking for consent, and the phone.
12. The scorecard is unchanged at `--every 1/2/3/5`.
