# Roadmap

gmoney is a self-hosted, open-source personal finance app. It starts with what every money app depends on, your
accounts and transactions arriving cleanly and automatically, and builds outward from there: reports, then a budget,
then investments, then long-term planning.

Each stage stands on the one before it, so they come in this order. There are no dates: a stage is done when it's good
enough to rely on every day.

## 1. Accounts and transactions (now)

Your banks' transactions arrive on their own, cleaned up, deduplicated and with transfers paired, and checking them
takes a minute a day.

- Automatic import through SimpleFIN, with file import (OFX, QFX, QBO, CSV and more) for banks that can't connect safely
- A daily review: everything new in one list, categories already guessed, approved from the keyboard
- The bank's original data always visible next to your cleaned-up version, with each transaction's history
- Accounts you add and manage yourself, your own categories, and transfers that pair across accounts
- Reconciling in one click when the totals agree, and help finding out why when they don't

## 2. Reports

Where the money went, over any period, by category, payee, account or person, and how this year compares with last.

## 3. Budgeting

Budget the way you like: envelopes first (all your money or just a few of them, monthly or not), then a plan that compares
expected income and spending with what happened, with a sensible model for credit cards. Bring your history from other budgeting apps.

## 4. Investments and net worth

Holdings, balances over time and net worth across every account, with tools for keeping a portfolio on target.

## 5. Long-term planning

Cash flow forecasts, goals and retirement projections built on your real numbers.

## Along the way

- **Run it your way:** on your own hardware, a managed host, and later a desktop app and a phone app, all sharing one
  data format, so moving between them is copying one file
- **Sign-in and households:** passkeys first, with roles for the people you share a household with
- **Receipts:** attached to transactions, including from email

Ideas and design decisions live in [docs/DESIGN.md](docs/DESIGN.md); the screens being built toward are in
[docs/mockups](docs/mockups/README.md).
