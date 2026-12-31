# Addresses and links

- Every page has an address, and `src/route.ts` is the only file that reads or writes it. Screens get a parsed `Route` and `navigate`.
  A new page is a case in `parseRoute` and `formatRoute`; the server needs nothing.
- A move the user makes adds a history entry. A correction or redirect passes `replace`, so Back never bounces.
- A page someone can't open (gone, or later not allowed for their role) goes to the nearest one with `replace`. The server still enforces access.
- What takes you to a page is a real link (`linkProps`): a plain click stays in the app, modified and middle clicks are the browser's.
  With an `href`, `ui/button.tsx` draws an `<a>`, so hover styles use `not-disabled:`, not `enabled:`.
- Somewhere too deep to be handed `navigate` calls `go(route)`, which writes the address and has `useRoute` read it.
- The fragment belongs to one-time codes (`#join=`, `#reset=`): corrections keep it, and it never goes into a title or a log.
- `/settings/payees/<id>` names the payee whose details are open (choosing another one passes `replace`), and
  `/settings/categories/<id>` the category to show. An id that's gone shows the plain section.
- A report's settings are its query (`/reports/in-and-out?dates=last-6-months&by=week`), the one page where the query is
  part of the address. Defaults are left out, a value `route.ts` can't read falls back to its default, and a change passes
  `replace`, so Back leaves the report. Two moves add an entry instead: choosing a category, and `view=ring` (the ring
  opened large). Such an entry keeps the address it came from in `history.state`, which `cameFrom` reads.
  A third: on a phone, choosing a category on What changed (`/reports/what-changed?inside=<id>`), which a change of tab drops.
- Year in review is `/reports/year-in-review?year=2025`, the year left out for the latest. Changing it or the accounts is a `replace`.
  Its address carries the other reports' settings for the other tabs; only the accounts count on it.
- The top bar and the phone's bar show **Back** once a move in the app has added an entry (`canGoBack`, a count kept in
  `history.state`), since an app on a phone's Home Screen has no Back button. It is the browser's Back, so a new page needs
  nothing. On a phone with Ask Glen open it closes the panel instead, which covers the page. App also keeps the address of the
  page that filtered a list (a report, Budget, Payees) and takes the filters off on getting back there, by any route; a new
  way to open such a list goes through `openReportList`.
- Search, filters, the Transactions details panel, dialogs and Ask Glen aren't in the address. Back and Forward do what a sidebar click does:
  half-typed edits on the page are dropped without asking. A dialog that is open stays open over the new page.
- Changing household, signing out and reloading after a crash go through `restartAtHome()`: an account's address belongs to one
  household, and a page that crashes must not be the one that reloads.
