# core: import and matching

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

- A source's own rows are recognized by its ids. Each row also gets a fingerprint (account, day, amount, cleaned
   description, pending, occurrence) so the same row is recognized when a source has no stable ids. A bank feed can give
   rows it already sent new ids, so there a posted row with an unknown id that says exactly the same (day, amount,
   description as sent) as a posted one whose id the feed stopped sending is that row. A pending row never counts as
   another: one that drops out goes away by itself (or is flagged, if the person worked on it), and taking it over could
   lose a second real charge. A posted row that also differs a little (another day, a
   slightly different description) may be a second purchase, so it is asked about. Merging two real, identical charges
   without a word is worse than a duplicate that is flagged: whenever gmoney can't tell, both rows stay and it asks.
- Pending rows are matched to their posted versions even when the amount or description changes (tips, holds).
   **Bought and posted:** a file can date a charge when it was bought and the bank when it posted, further apart than
   two sources are matched by date. A posted row is matched by its day of purchase when a pending copy or the source says
   it, and the transaction ends dated when it posted. With no purchase day known, the same amount a few days apart may be
   one purchase or two, so it is asked about and never merged. When a file could be
   dated either way, it asks. A row only an imported history knows is asked about whatever it is called, since its name
   is the person's own.

- Every matching change is measured against a scorecard over a corpus of simulated banks, replayed at several sync
   intervals; the scorecard must stay at zero errors.
- Cards on one account (authorized users, replacement cards) are one account, never one account per card: one bill,
   one balance, one payment. Any issuer can do it and it reaches gmoney in several shapes: a CSV whose account or card
   column holds several numbers, a card member column, an OFX statement per card, or a bank connection that lists a
   card as its own account. The rule is the same for all of them: each card number is mapped to an account (several
   cards to one), the mapping is remembered, and every transaction keeps which card it was on (bank-owned, from the
   imported record) so it can be filtered and totalled by card or person. When a file holds several card or account
   numbers, the import asks once whether they're cards on one account or separate accounts. A new number in a file
   whose other numbers all map to one account (a replaced card) goes to that account, with a note in the preview.
   Nothing about this is specific to one issuer.

- A source without ids (a CSV export) re-sent with a row changed (a tip added, a date moved) brings the changed row in
   as new, since its fingerprint changed. After a file is read, a new row that looks like an earlier record of that source
   the file didn't return again (inside the dates the file spans, same sign, same amount or a similar description) is
   suggested as a duplicate of it, never merged. A row missing from a newer file stays as it was: file rows are never
   marked gone, because an aggregator can drop rows for its own reasons. Flagging them is left for later.

## Which text a row keeps

Several exports can report one row (an export is a source plus, for a CSV, its column layout). The first good text stands
(`takesText` in `bank-text.ts`). Another export's text replaces it only when no bank record says the held one, the held
one names nobody (generic words or a bank's name) or is cut off mid-word, or it is the new one with more than three extra
words. A text that names nobody, or loses transfer wording, never replaces a better one. An export restating its own row
(pending to posted, a corrected column) always wins. Merging follows the same rule. The payee and category are derived
again only when the text was taken, and never on a touched, approved or history row
(`docs/specs/2026-12-31-matched-row-text/`).

## Which date a row keeps

A source restating its own row moves the date when its date for it changed. Another bank connection's date is the bank's word and
moves it too. A file moves it only when that is
news: the charge posting, the purchase's posting day (below), or a row no bank or file has dated (`movesDate`). Before,
any match moved the date, so a file dated a day apart flagged every approved row.

An approved row whose date did change can have the old one put back (`keepDate`), read from the events
(`bank-date.ts`). Nothing else is stored: the record still holds the declined date, so the same source saying it again
changes nothing, and a different date is asked about. A changed amount stays flagged, and a reconciled row is refused.

What the row shows and what counts toward the opening balance are separate: see the counting date in
[accounts.md](accounts.md). A connected bank that matches a file's record by fingerprint also dates the row.

Rows that weren't approved had their dates moved without a question. The old date is in each
`transaction.bank_updated` event; nothing repairs them.

## Exports, and what is asked

An **export** is a source plus, for a CSV, its column layout (`exportOf`). "Has this source already got the row" means the
export, so two layouts of one card match each other as two sources do; finding a row again by id or fingerprint stays on
the source. A match with another export's bank row is made without asking only when the wording is alike (similarity 0.5
or more; hand-typed, pending and history-only rows keep their rules). Otherwise the new row is asked about once the whole
account has been read, so a row a later line matches is never asked about, and each row and transaction is in one
question at most per import.

## Merging by hand

`mergeTransactions` (`merge.ts`) folds one row into another of the same account and amount when the person says they are
one, asked about or not. The person picks the row that stays. Its bank facts stand, unless it is pending and the bank says
the other has posted. An open duplicate question on the pair closes as answered, and
"Keep both" earlier doesn't block it. Answering a "Same as…?" question with Merge goes through the same steps (`mergeRows`).

The kept row only gains: memo, payee (when blank, or when it neither typed nor approved one and the other row did), category or split (when
the kept one has none the person chose) and approval (only when the kept row ends up filed as the approved one was, with no
category or split suggestion still open on it). Each is written as the event a person's own change writes, so a later
rename or rule leaves it alone. A guess is copied as a guess, never onto a row that waits or may be a transfer, and alone
doesn't make the row the person's.

Refused, because something would be lost: different accounts or amounts, two pending rows, a starting balance, an open
change on a reconciled row, removing a reconciled row, removing a linked transfer when both are linked or the kept row is
approved or filed by the person, keeping a linked transfer when the other row has a category or split of the person's,
keeping a typed row over a bank's, or over one the starting balance allows for (it wouldn't stand in for it in the balance), removing the row with an accepted store
order, and a typed row that is part of the starting balance.

A sync doesn't bring the removed row back, since its record now stands on the kept one. When a feed later gives both new
ids, or a new source lists both charges, two rows can come in again.

## Deleting by hand

`deleteTransactions` hides rows that aren't reconciled or starting balances. The row keeps its bank records standing, so
the same source recognizes it and leaves it hidden. `deletedByPerson` (`delete.ts`) reads this from the event log. No
column records it.

A deleted row comes back, unapproved and with its category and split, only when there is news: its pending charge posts,
its posted amount changes, or a source with no standing record of it reports it (a live twin is matched first). A feed
that gives it a new id keeps it hidden only if the old id was in the previous answer, so that an identical second charge
months later comes in. A corrected file setting is not news.

Undoing a delete or a put back keeps their rules: a reconciled row is not hidden, and a pending charge the bank has
dropped is not shown again.

In the balance, a row the starting balance was worked out from goes back into it, so deleting it moves nothing. A row
that counted on top of it leaves the total. Undoing an import leaves a deleted row deleted, and takes away one that
import brought back.

Known limits: a pending charge that posts under a new id comes in as a new row. Undoing the only import that brought a
deleted row and importing the file again brings it back.

## Rules and traps

- `match.ts` holds the thresholds (`MATCH`) and date and score helpers, `transfers.ts` pairs and links transfers, and
  `starting-balance.ts` creates, adjusts and recomputes starting balances.
- Keep per-row work free of table scans (30,000 rows import in about 7 seconds): an import holds payee names and history
  defaults for its batch (`categorizeMemo`; empty `history` wherever a batch changes an existing row), a query on
  `imported_records` with `external_id IS NULL` names its index (`INDEXED BY`), or SQLite reads every record of the source
  (`test/import-speed.test.ts`), and a subscriber can name the event types it wants.

- A duplicate question that closed because a row went away (`superseded`) can be asked again, an answered one can't.
  Asking runs after the pending cleanup.
- Merging a duplicate into a reconciled row (`acceptSuggestion`) keeps the row's facts, and raises a bank conflict when
  the amount differs. When only the row that goes away was reconciled, the kept one becomes reconciled if it ends up
  with that amount.
- Known leftover: when a file with purchase dates is loaded before the bank and someone often pays the same amount at
  the same shop, matches can chain, so the spare row ends more than six days from its twin and nobody is asked. Asking
  that far apart would question ordinary repeat purchases, so it's left to Reconcile.
- Merging two real, identical charges without a word is worse than a duplicate that is flagged, so a row takes over a
  record only when nothing else is possible; when gmoney can't tell, both rows stay and it asks.
- A source's own row is found by its id. A feed (an account that came with a `window`) also hands out new ids for rows
  it already sent, so a posted row with an id no record has takes over a posted record there with the same date, amount
  and description, exactly as sent (not only the same description key: check numbers tell rows apart), whose id the
  response no longer has (`unlistedRecord`, event `record.reissued`), one record per row. Of two posted records on a row,
  only the newest can be taken over. A pending row never takes one over: one that drops out goes away by itself, so a new
  id makes no double (a row the person worked on stays, flagged `pending_disappeared`), while taking it over lost the
  second of two identical charges for good. Files never do this: one that lacks an id says nothing about it.
  A dropped row's open questions close as the sync's (`by: "sync"`, so History says nothing), and are asked again if the
  row comes back under its id (`reopenDropped`), except a same payee question answered or gone stale meanwhile.
  The records are read once per account and batch, not found by fingerprint, which keeps what the row said when first
  seen. Undoing an import leaves the new id.
- A posted row of a feed that is new, or posted in this sync, and is a little off from a record the feed stopped listing
  (up to 3 days, a like description) is asked about, never merged (`reissuedRows`).
- Known limit: when an answer leaves out the first of two identical posted charges just as the second arrives, gmoney takes
  the second for the first under a new id and has one; once the first is listed again it adds the second row, without a
  question, since both are listed.
- Rows without ids that a newer file restates get a duplicate suggestion, never a merge (`restatedRows`). Rows a newer file no
  longer has stay.
- A file may date a charge when it was bought and a bank when it posted. A posted row is matched, in this order: on the
  same date, then by purchase day (`purchaseDayMatch`), then on a date only near (`findCandidates`). A purchase day is a
  pending copy's date (from the event log if the id was kept) or a stated day, and counts only when it is at least two
  days before the posting. With none known it only asks (`askAcrossSources`, also for a row that just posted).
- A purchase fit is *blocked* when another row of the batch is dated like that transaction, and *taken* when this source
  already has a row on it that fits it less well (`takenFit`). Neither is matched: a new row asks about it.
  A claimed transaction still counts as a rival for a date match, so an unclear one isn't made silently.
- A purchase-day match ends dated the day it posted, whichever source came first. A plain date match within 3 days still
  takes the later import's date. Stage B must not stop at another source's row the batch already matched, or a real
  purchase is lost.
- A pending copy seen for the first time can turn a file's posted row pending, since a feed may lag a file; one seen again
  never takes a posted row back (`refreshRecord`). A posted row that then joins the file's record by fingerprint posts that
  row (stage B).
- A row whose posted amount the bank corrects is asked about like one that just posted (`ctx.posted`).
- A row only another app's history knows needn't sound like a posted row to be asked about (up to 3 days apart): its
  names are the person's own words.
- A file's own categories are a per-source setting, map or ignore (`import-categories.ts`); a mapped one is only a guess, source `imported`.

## Why it's built this way

| Choice | Why |
|---|---|
| The first good text stands | The newest file isn't the best one: an export may say only the bank's name, or pad the text with ids. |
| Matching is measured by a scorecard over made-up banks | Matching bugs lose or duplicate money and are hard to spot by eye; the scorecard shows them before a merge. |

## Decided against

| Idea | Why not |
|---|---|
| The newest text wins, or the longest | Both let a padded or bare export overwrite a good text. A list of banks can't keep up either. |
| Merging unlike wording on one shared word | A town is in common between two shops; a silent merge is worse than a flagged duplicate. |
| A stored source for each CSV layout | It would change how rows are found again, and profiles and undo keep the source. |
| A wider date window between sources | It would merge two real purchases of one amount. The day of purchase says which it is, and without it the person is asked. |
