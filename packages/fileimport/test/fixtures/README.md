# Shared bank-file corpus

Every file here is imported by the tests (`pnpm test`), and the scrubber is checked against each one. A file that
imports wrong is a test case waiting to be added.

## What's here now

YNAB registers are written inline in `../ynab.test.ts`, in the shape the YNAB import spec assumes. `pnpm gmoney scrub` handles a
real one; only a scrubbed copy its owner has read may become a file here.

Synthetic files, written by hand to match the formats and the quirks banks are known for. The bank names are invented.

| File | What it covers |
| --- | --- |
| `bank-sgml-102.ofx` | OFX 1.02 SGML in Windows-1252, empty leaf tags, time zones on dates, a generic NAME with the merchant in MEMO, a check with no name, a zero-amount row |
| `savings-xml-211.qfx` | OFX 2.11 XML, entities (`&amp;`), a masked account number |
| `card-sgml.qfx` | Credit card statement, everything on long lines |
| `all-positive-types.qbo` | QuickBooks file with every amount positive and the direction only in the row type |
| `brokerage-cash.ofx` | Investment statement: cash rows import, trades are left out |
| `two-accounts-repeated-ids.ofx` | Two accounts in one file; transaction ids that repeat |
| `checking-signed-posting-date.csv` | Signed amounts, posting date, running balance, newest first, every day 12 or less |
| `card-transaction-and-post-date.csv` | Two date columns, payments and returns positive |
| `card-positive-charges.csv` | Charges positive, payments negative |
| `debit-credit-columns.csv` | Separate money-out and money-in columns |
| `preamble-credit-union.csv` | Account details above the header, generic description with the merchant in a memo column |
| `no-header.csv` | No header row at all |
| `semicolon-decimal-comma.csv` | Semicolons, day-month-year, `1.234,56`, a Dutch Af/Bij direction column |
| `typed-dr-cr.csv` | Positive amounts with a Debit/Credit column |
| `aggregator-multi-account.csv` | Several accounts in one export, with an original bank description and the aggregator's own Category column |
| `empower-transactions.csv` | A made-up file in the layout of an Empower Personal Dashboard export: many accounts in one file, every text field quoted, Empower's own categories, investment rows (trades, contributions, income) with no share quantity, a zero amount, two identical rows on one day, account names ending in "- Ending in 1234" or "- 1234", a loan named after its model year ("2019 …", not card digits), and a description with an unescaped inch mark (`16" x 19", …`) that splits the row unless it's mended |
| `ambiguous-dates.csv` | Dates that read either way: gmoney has to ask |
| `pending-status.csv` | Pending rows to skip |
| `card-list-pasted.csv` | A card site's transaction list as the app turns a paste of it into CSV (labels repeated on every card, see `apps/web/src/pasteTable.ts`): `Mar 19, 2026` dates, pending and scheduled rows to skip, purchases positive and payments and refunds negative, extra description lines in a Memo column |
| `brokerage-activity-quantity.csv` | A brokerage's activity table (as pasted from its site): trades and reinvested dividends carry a quantity and are left out, cash dividends and transfers stay |

`retail/` holds made-up Amazon order exports for `../retail.test.ts`: the Order History Reporter extension's orders and
items files, and the three files read from the Request Your Data zip.

## Adding a real file

1. Run `pnpm gmoney scrub <your file>`. It writes a `.scrubbed` copy with account numbers, ids, names, merchants, dates and
   amounts changed, and the format and quirks kept.
2. Open the copy and read it. Remove anything personal the scrubber missed.
3. Name it after what it shows, not who you bank with if you'd rather not say (`credit-union-preamble-2.csv`), and add a row
   to the table above.
4. Add what it should import as to `../parse.test.ts`, then make the importer pass.
