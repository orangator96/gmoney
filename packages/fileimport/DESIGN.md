# fileimport design

What this module is and why. Its interface and traps: [CLAUDE.md](CLAUDE.md). What all modules share: [docs/DESIGN.md](../../docs/DESIGN.md).

Parses OFX and CSV files, keeps import profiles, scrubs data and builds debug bundles. Rows are matched in [core](../core/design/matching.md).

## How it works

- A CSV status column decides which rows count: pending and scheduled ones are skipped until they post, and declined
  charges are skipped for good, since no money moved.
- An aggregator export (one file, many accounts, a name for each) says nothing about what kind each account is, so the
   preview guesses it for a new account (`packages/fileimport/src/account-type.ts`): words most banks use in the name
   first ("Visa", "Card", "401k", "Savings", "Loan"; "Debit", "Checking" and "Savings" win over "Card", and "Credit Union" is a bank, not a card; a name that could go either
   way, like "Cash Card", is left to the rows), then the rows (mostly trades and investment income; only loan payments
   coming in; mostly spending with the money in being card payments). It is a suggestion in the type menu with a note
   saying why. An account the file already goes to keeps its type; when the guess differs, the preview says so in a note
   and never asks. Each account in the file is remembered by a hash of its name (`import_profiles`), so the next export
   goes to the same accounts with no questions.
