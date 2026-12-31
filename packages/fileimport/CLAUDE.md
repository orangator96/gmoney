# packages/fileimport: bank files, scrubbing, debug bundle

OFX/QFX/QBO and CSV for any bank, import settings per account, the scrubber and the debug bundle. Depends on core only.
The parsers are ready for Sonnet. `service.ts` and `bundle.ts` read core tables with their own SQL: keep jobs there small, and don't
add more SQL. Tests: `pnpm test packages/fileimport`.

What this module is and why: [DESIGN.md](DESIGN.md).

## Interface (`src/index.ts`)

**Parsers** (`csv`, `ofx`, `values`, `account-type`, `scrub`)
- **In:** file text, plus a column mapping for CSV. **Out:** `parseOfx` and `applyCsvMapping` return statements, their rows, and
  what was skipped with the reason; `detectCsv` proposes a mapping.
- **Errors:** a plain `Error` when the file can't be read. **Changes:** nothing.
- No full account number in the result.

**`FileImports`** (`service.ts`): preview with a dry run, import, and applying a corrected mapping again. Throws `ImportError`.

**YNAB's register** (`ynab.ts`, `ynab-service.ts`; `docs/specs/2026-12-22-ynab-import`)
- `parseYnab(text, dateFormat?)`: **out** accounts, rows, categories and notes; null when the header isn't a register, so the file
  is read as a CSV. **Errors:** the plan file and a zip. **Changes:** nothing.
- `FileImports` hands a register to `ynab-service.ts`: `Preview.ynab` (with `format: "ynab"` and no statements), answered by
  `Choices.ynab`; commit returns `history`. It writes through the core's commands, `planHistory` and `importHistory`.
- Commit has no transaction around it: `importHistory` opens its own, and nested in another its events would get no batch,
  so it couldn't be undone. The preview it runs first is what rejects bad rows.
- YNAB doesn't document the export. Report what breaks an assumption (a note), never guess.

**`parseRetailFile`** (`retail.ts`, `zip.ts`; `docs/specs/2026-12-16-retail-orders`): Amazon's order exports, and the
rows of pasted pages (`source: "paste"`, one CSV the browser writes; `PASTE_COLUMNS` in `retail.ts` is the contract).
  A `store` column says whose (blank is Amazon); Costco's copies add `store`, `whse`, `trm`, `trn`, `subtotal` and `taxed`. One CSV, and one upload, holds one
  store. Sam's Club uses them too, with `tc`. A new store is an entry in the core's `RETAILERS`, a `store` value and a
  reader in the web app.
- A Sam's Club purchase in the club is `T` and a hash of its `TC` number, which is never kept. Its driver tip is an item
  that takes no share of tax and fees.
- A Costco receipt's order number is `W` and a hash of its date, warehouse, register and transaction number. Those are
  never kept, in `raw` or anywhere: together they may be what the receipt's barcode holds. A copy that doesn't add up is
  left out whole, payments and all: the core keeps payments for orders it doesn't have. The parser only says which items
  share the tax (`spread`); the core does the sharing and refuses a receipt that doesn't add up.
- **In:** one file's bytes and the user's time zone. **Out:** orders with their items, refunds and skipped rows, in cents
  and local days; null when it isn't an order file, so it can be read as a bank file. **Errors:** a plain `Error` for a zip
  that can't be read, has no order files, holds two of one kind or lost a column amounts depend on, and for a file past
  the size limits. **Changes:** nothing.
- A zip with no Amazon files but a YNAB register is null too; `FileImports.stage` then keeps only the register
  (`isRegisterEntry`), so the rest of the service never sees a zip.
- It reports what one file says. The extension's two files are halves of the same orders (totals in one, items in the
  other); joining them belongs to whoever stores them.
- A paste's CSV holds every page of its preview, so it replaces the upload's earlier one; pages that overlap are
  counted once by the browser.
- `raw` keeps only the columns read: the exports also hold names and addresses, which must never be stored.
- An order with a row that can't be read is left out whole and listed in `skipped`: a partial total would be matched as
  if it were the charge.
- A zip is untrusted: only the named files (Amazon's three, or YNAB's register) are unpacked, one of each, within one size limit (`zip.ts`).
- Memory: a CSV is held to 30 MB and a cell to 20,000 characters, and `parseCsvRows` takes cells as slices (adding a
  character at a time cost about 40 bytes of memory for each). One order number may have 1,000 rows and 100 refunds:
  storing them costs time with the square of the count, and the whole server waits. A paste may hold 20 pages of one
  order, for the same reason.
- `giftCard: null` means the amount isn't known, which is different from 0.

**`RetailImports`** (`retail-service.ts`): `add` reads an order file into an upload and previews it, `commit` imports
it. Null for a file that isn't an order file; throws `ImportError`. Files are parsed as they arrive and their bytes
dropped, at most 5 uploads of 6 files each, for 30 minutes.

**`makeDebugBundle`** (`bundle.ts`): a scrubbed, gzipped copy of a household's database. Throws `BundleError`.

## Rules and traps

- A file source is `file:<format>:<account>` (`fileSource`, core). Rows can be moved to another account, so a preview
  whose account comes from a profile isn't `ready` when a file row of that format was moved out of it since
  `last_import_at` (`movedOutTo`), and applying a corrected mapping skips moved records (`recordWasMoved`).

- A CSV line is left out of `rows` only when it is a footer: a summary cell ("Total debits", "Closing balance"; see
  `TOTAL_CELL` and `BALANCE_CELL`) first, or anywhere in a short line (two or more cells missing); or no date, and short
  or starting "Total". Anything else is read or counted in `skipped`, so shops named "Total Something" and "Balance 360"
  are kept (a bare "Balance" counts only alone, or before a colon and figure, "as of" or "as at"). A row that can't be
  read never makes an account of its own.
  Columns are judged on whole rows only. A quote that is never closed is an ordinary character, and so is
  one whose cell would cross a line end without closing right before a separator, line end or the end of the file.
- An "Extended details" column loses to a plain description: it repeats it with receipt lines and ids around it. A
  mapping already saved for an account keeps its column until the person changes it in the preview.
- **Never special-case one bank.** Fix the general rule and add the file to the corpus.
- Every file in `test/fixtures` keeps importing as its test says. `pnpm gmoney scrub <file>` makes a real file safe to add; the README
  there has the steps.
- `scrub.ts` scrubs a register by column (`Scrubber.ynabCell`), and the debug bundle uses the same on the lines kept in a record's `raw`.
- File rows use the source `file:<format>:<accountId>`. In `import_profiles` the account key is a hash, never an account number.
- A CSV row's `raw.layout` is read by matching: rows of another layout count as another source's.
- A CSV's own Category column is found by its header (`CsvMapping.category`) and kept on the record. It is only ever a guess: map or
  ignore is asked once per source (`packages/core/design/categories.md`).
- **Every column of every table needs a rule in `RULES`** (`bundle.ts`). One without a rule stops the bundle, so a migration that adds a column
  adds its rule. Category names are `text`, since users write them. New event data keys need covering too.
- `ai_asked` (which rows a model was asked about) keeps its ids; it holds no text.
- The bundle never records its scale factor or date shift, and never contains credentials or `users.db`.
- Bundles are made with `gmoney debug-bundle`, in Settings → Troubleshooting, or with `POST /api/debug-bundle`, then
  `GET /api/debug-bundle/:id` (whole) or `/part/:n` (base64 JSON pieces a browser script can fetch).
