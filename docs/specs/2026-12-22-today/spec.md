# Today in the new look, with what's new in investment accounts

Designed-by: Claude Opus 5.6 (the card's decisions). Approved by the owner on 12/22/2026. Board: `docs/mockups/TodayInvestments.dc.html`.

Two pull requests: the restyle, then the card.

## 1. Restyle (`apps/web` only)

Today moves to Tailwind and `src/ui/`; it does nothing new. Where the board and `docs/agents/ui.md` differ, the board wins for
type: a 32px heading, 40px figures in the two top cards, uppercase 13px labels on them, 16px titles on the others.

- 16px between cards and between the header and the cards. A card is `ui/card.tsx`: 12px corners, one border, no shadow,
  16px 24px padding, 8px between its parts.
- List rows are a 20px line with 5px above and below, a border between rows. Paragraphs have line height 1.35.
- "Needs your review" is dark green with a gold button in both themes.
- Below the two-column width the cards stack. Nothing scrolls sideways at 390px.
- Wording, dates (`showDate`) and what each card shows stay as they are.

## 2. "New in your investment accounts"

A card between the two top cards and Bank connections. One line per tracking-only investment account that received
transactions since the person's previous visit: the account's name, what arrived, and the money in. No card when there is
nothing new. There is no dismiss button and no review.

- **What arrived**: counts by kind read from the bank's description ("3 dividends · 1 purchase"). If any new row's kind
  isn't clear, the line is plain "4 transactions". The words are dividend or div, interest, contribution or contrib, purchase,
  buy or bought, sale, sell, sold or redemption, and fee; a reinvestment is a purchase; a description naming two kinds isn't clear.
- **Amount**: money in only, in the money-in color, empty when there is none. A reinvested dividend would net to zero.
- **A click** opens the account, with the new rows tagged "New".

### A visit

`users.db` gets a table with one row per person and household: `current_visit_at`, `previous_visit_at`, `last_seen_at`.
When Today loads and `last_seen_at` is more than 4 hours old, a new visit starts: `previous_visit_at` takes the old
`last_seen_at` and `current_visit_at` becomes now. Every load updates `last_seen_at`, so reloading doesn't clear the card.

- Only a person signed in through the browser records a visit, never an API token.
- **New** means gmoney first received the row after `previous_visit_at`, whatever the bank's date is. Rows from file or
  history imports don't count. On a first visit there is no previous one, so there is no card.
- The server works out the visit and passes the time to a read helper in the core. The core never reads `users.db` for this.
- Removing a person or a household removes their visit rows.

Needs an Opus review (it migrates `users.db`).
