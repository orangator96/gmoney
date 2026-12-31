# apps/web: the screens

React 19 + Vite. Talks to the server over HTTP only, through `src/api.ts` and `src/auth.ts`, and never imports a package's
code. Tests: `pnpm test apps/web`. `test/screens.test.tsx` renders the main screens and the sidebar against canned server answers; add an answer
there when a screen makes a new request.

What this module is and why: [DESIGN.md](DESIGN.md).

Before building a screen, read its board in `docs/mockups/` (rules in the README there). New screens need an approved mockup; additions copy the patterns
already in the app. When it's done, look at it in a browser at desktop and phone width, and take screenshots (sample data: `docs/agents/running.md`).

Small helpers are easy, well-tested work. Screens are harder. Put a new shared piece in its own file, never inside a screen.

Moving, renaming or adding something people use? Update its help topic in `packages/mcp/src/help.ts`, which Glen answers from.

## Where things are

- `src/transactions/` is the Transactions screen; its files are listed in `transactions.md`.
- `src/budget/` is the Budget screen: `BudgetPage.tsx` fetches and lays out, `BudgetList.tsx` is the tree and cards,
  `Alerts.tsx` the banner and over-on-a-card notes (`notices.ts` says which are unanswered), shared with Today, whose card is `TodayCard.tsx` (`today.ts` fetches for it), `Details.tsx` the docked panel (a full-screen dialog below 1200px), `MoveForm.tsx` every move of money, Cover included, `GoalForm.tsx` a goal in the details (`goals.ts` words it), `useDistribute.ts` the suggested amounts being changed before they are saved, `plan.ts` their lines and what each takes from To distribute (a sum the screen works out itself, as Today does for its card's total; `test/budget-plan.test.ts` checks this one against the core), `AboveRows.tsx` the rows filed above the envelopes,
  and `windows.ts` the Show by periods. Every number is the server's. What a person opened, answered or chose to show by
  is kept by `/budget/settings` (`useBudgetSettings.ts`).
- `CategoryChanges.tsx` is the category changes an assistant suggested (`GET /categories/changes?leaveOut=`), above the
  tree in Settings, Categories (words in `categoryChanges.ts`). The server says what each touches and which can't be used
  with the others unticked; a step with a `problem` is sent in `leaveOut` too. Today's line reads
  `reviewCounts.categoryChanges`. The list itself is `ReviewList.tsx` (sections of rows with ticks, Apply, Dismiss),
  which knows nothing about categories: another kind of suggested change feeds it rows.
- `ReconcilePanel.tsx` is the Reconcile panel: it shows what `/accounts/:id/reconcile` says and runs the commands. Whether an
  account agrees is the server's `bank_check`; no screen compares balances itself. The sidebar and Today warn only when its
  `difference` isn't zero (`offFromBank`): rows not yet marked cleared matter only to reconciling, which the panel says. `StatementCheck.tsx` in it checks a
  typed statement (`/accounts/:id/statement-check`), and is all the panel shows for an account with no `bank_check`. It also reconciles (ticks on uncleared rows, then `reconcileStatement`, or `adjustToStatement` first), as far as the server's `canReconcile` and `adjustment` allow.
  `ReconcileFixes.tsx` is the fixes assistants suggested (`/accounts/:id/fixes`, asked only when `account.fixes`): the
  server says what "after" is for the ticked ids, and `applyFixes` sends those totals back. A cause or typed pair about a
  row in a fix that can be applied is left out. **Dismiss** takes the ticked ones; an out-of-date fix can't be ticked,
  so when all that are left are out of date it takes those, or they could never be cleared away. Someone who can only
  view gets the account's link only while fixes wait, and the panel without ticks or buttons.
- `src/reports/` is the reports: a page each (`InAndOut.tsx`, `MoneyFlow.tsx`, which fetch), what they share (`common.tsx`: the
  header with a tab per report, figures, the ways into a category and out), the chart, the table, the pickers (dates,
  accounts, interval) and `labels.ts`. Every number is the server's (`GET /reports/in-and-out`): no screen adds up rows. A
  number opens Transactions through `openList`, whose filter carries the report's `counted`, shown as the "In this report" chip.
  What moves between states says where it is with `glide()` (`glide.ts`: a key, and its attributes, figure or ring arc),
  and `useGlide` on the page moves it there by changing the DOM, so a new moving shape needs only that mark. Ring arcs are
  drawn by `sector.ts`. It does nothing with reduced motion, and tiles (`still` charts) aren't marked.
  The player is `Player.tsx` (the position, outside React), with its arithmetic in `play.ts`. Each page gives it a
  `paint` that writes a position over what React drew (`paint.ts`, by glide keys; Money flow's streams are `playFlow.ts`),
  and `paintRest` puts everything back. While `data-playing` is on the page, the glide stands still. A new figure or shape
  on these two reports needs painting, or it keeps the whole range's value.
  Year in review is `YearInReview.tsx`; which cards it tells and their numbers are plain functions in `yearCards.ts`. It isn't in
  `registry.ts`, since it can't be pinned: the header adds its tab once `useYears.ts` finds a year, which is a request of its
  own on every report page, so a test that mocks `api` for one answers `inAndOut`.
  A chart takes the report's periods and nothing about the page, so tiles can use it. `InOutChart` measures its own width
  and `axisLabels` thins the labels to fit, so a count alone never decides how many are written.
  `registry.ts` is the list of reports that Today and pinning know, `Tiles.tsx` draws the pinned ones and their settings
  (`InOutChart` with `still` for Over time, `RunningChart` for Running total, which asks the report with `before=1`),
  and `useSavedReports.ts` holds the saved tiles and last settings. It writes nothing until the saved ones have arrived, so
  a failed load never overwrites them. Loads and saves go one at a time, and a load's answer is dropped if a save was asked for after it. A
  test that renders `App` has to answer `/reports/settings`. A tile spans Today's
  four columns by the room there is (container queries), not the window's width. `AnswerTile` in the same file is the
  tile under one of Glen's answers: it loads its own numbers, names the preset while that still means the days asked
  about and shows those days after, and pins the preset. A report about one category (`categoryId`) is named for it,
  draws money out alone, and every list behind its numbers is filtered to it.
  What changed is `WhatChanged.tsx` (from `GET /reports/what-changed`, through `useChanges.ts`), with `StepsChart.tsx`,
  `ChangeTile.tsx` and the words and chart arithmetic in `changes.ts`. It takes no "By" or category. On a phone a category's
  payees are a page of their own (`inside=` in the address, a history entry, ignored on a wide screen). A tile answering
  for Glen is counted as of the day asked (`asked`), so an old answer keeps both ranges, an average's too; once its preset
  means other days it names them and, except against an average, opens them.
  The page asks for `detail`. `ring.ts` is what the ring draws (slices, percentages, the payees around them, months
  counted) as plain functions, and `Ring.tsx` draws it, small beside the bars or large (`view=ring`). What is pointed at
  lives in `InAndOut`, since the chart and the table show it too. Going inside a category and opening the large ring add a
  history entry; `WayBack`, Escape and the ring's middle go Back when `cameFrom` says the entry before is that page, and
  replace otherwise. The six slice colors (`--slice-1`…) are for slices only.
  `StackedChart.tsx` is the Spending bars (`chart=spending`, a tile's visual `stacked`): its pieces are `stackPieces` over
  the whole range, so a category keeps its place and color in every bar.
  Money flow is `flow.ts` (which streams there are and where they go, plain functions) and `FlowChart.tsx` (SVG, no chart
  library). With All levels, `allFlow` and `layoutTree` give each branch its own band and column, and the chart draws every
  ribbon before any name. It asks the In and out endpoint with `detail`, without "By" (there is no time axis). Every stream's amount is
  above zero: a line below zero crosses to the other side. A still chart, and `RunningChart`'s, takes no clicks
  (`tw:pointer-events-none`): a tile's link covers it, and anything positioned would otherwise sit above the link.
- `src/orders/` is the list of imported store orders (`/orders`), filtered in the browser. A row names its
  first item and counts the rest ("+2 more items"), since a long name fills the room by itself; a phone lists them on tap.
  A row opens the order (`OrderDetails.tsx`): docked beside the list only where the screen itself (the
  window less the sidebar) is 1100px wide or more, else over it. Its changes are answering a
  closest match (`ClosestMatch.tsx`: `attachOrder` or `dismissOrderMatch`, also used by the transaction's details panel),
  attaching a transaction (`FindTransaction.tsx`: `matchOrder`; offered until the order has an accepted or hand-made charge)
  and **Not this order**. A closest match is never counted or searched as a match. The buttons stay off until new data arrives; a refused
  command asks for it again, since `run` reloads nothing after a 404. `Charge.tsx` and `AccountName.tsx` draw a charge: the
  account's digits are never cut. The items are the list's flexible column, so the others give up room first: under 1280px
  every row shows the digits alone and compact rows drop the Order column (its link moves beside the items), and compact
  rows under 1400px show the digits alone too. Look at both row heights at 1024, 1280 and 1440.
- `src/table/` is what every data table shares: search (desktop and phone), row height, the shortcuts button, the phone's
  filter dialog, the drawn-rows window, the heading style and which keys to leave alone. With `Filters.tsx` (the column
  pickers and chips), that is the register's look: a new table uses these rather than drawing its own.
- `src/payees/` is Settings → Payees (`PayeesView.tsx`, its details and merge dialog), plus the suggestion list every payee
  field shares (`PayeeOptions.tsx`) and the field a row's and the details' payee is changed in (`PayeeInput.tsx`). The address
  `/settings/payees/<id>` names the open payee. Hidden payees are never suggested, but typing one's exact name uses it.
- Shared with other screens: `CategoryPicker.tsx` (the picker and its new-category step), `dates.ts`, where every date on screen
  is written and typed ones are read, and `DateField.tsx`, the box they're typed into. `num` and `money` are in `api.ts`.

- Settings → AI is `AISettings.tsx` (models, the feature rows, Activity) with its parts in `src/settings/`: `TestResults.tsx`
  (the one place a model is tested), `evalRun.ts` (follows the test running on the server from outside any component),
  `ModelPicker.tsx` and `aiText.tsx`. Category guesses follows Ask Glen when `follows`, so read `uses` for what it runs on;
  Allow on a follower sends back the provider and consent epoch the dialog showed. The page polls only while the job is
  `running` or `due`, never because rows are waiting (they stay waiting after Stop or a failure). A model change on a
  feature that's on sends `enabled: true`, so the server asks about a Not recommended model. The rows sit in a
  `fieldset` disabled for non-owners, so anything they may open must not be a `<button>`.
- `settings/Assistants.tsx` is "Connect your own assistant" on that page. The token dialogs it shares with Sign-in and
  tokens are `TokenDialogs.tsx`; they stay locked until Done, since a token is shown once.
- `src/settings/` is the Settings page: `SettingsPage.tsx` (the strip of sections), a file per section that had none of its own, and the parts
  they're built from. A section is one or more `Block`s (a heading with its actions over one bordered box of `Row`s, `Block.tsx`); a row's extra
  actions go in `RowMenu.tsx`. The Imports table (`Imports.tsx`) reuses the register's parts in `src/table/` and `Filters.tsx`.

## Styles: two systems while screens move over

The sidebar, the phone's bar, Today, the Transactions screen, Store orders, Reports and Settings use Tailwind with shadcn/ui components; everything else still uses `styles.css`. Settings' dialogs and forms inside them, the
Transactions add row, add form, filter popovers and picker still take their look from `styles.css` too. Don't convert another screen unless asked.

- `tailwind.css` is the entry. Utilities carry the `tw:` prefix (`tw:flex`, `tw:hover:bg-accent`), so they can't collide with old class names.
  `styles.css` sits in a layer below them, so a utility beats an old rule. There's no preflight (base reset): an element keeps the browser's and
  the old stylesheet's look until a utility overrides it (a `<button>` needs `tw:border-0 tw:bg-transparent`, which `ui/button.tsx` does).
- shadcn/ui components live in `src/ui/`, copied by hand from ui.shadcn.com and edited there: add the `tw:` prefix, relative imports, and join
  classes with `cn` (`ui/cn.ts`). The `shadcn` command isn't set up. Menus and dialogs use the
  browser's `popover` and `<dialog>`, not Radix or Base UI.
- Colors are shadcn's names pointed at the variables in `styles.css` (`tailwind.css`), so dark mode needs no `dark:` classes.
- Sizes, spacing, color and which component to use when: `docs/agents/ui.md`. Read it before moving or adding a screen.

## Layouts and dialogs

- The end of `styles.css` has the rules for a finger (`pointer: coarse`): every field's text is 16px there, with `!important`, so no class or
  utility can bring back iOS's zoom; and the old stylesheet's buttons, menu items and picker options are 44px. A Tailwind control sets its own
  `tw:pointer-coarse:` size. A table or select inside a dialog must be able to shrink to the screen: a wide one pushes the dialog's buttons off it.
- Every window-width limit is in `layout.ts`. Up to 1023px the app has the phone's bar (`PhoneBar.tsx`), the sidebar as a menu and, on
  Transactions, a list. The stylesheet doesn't repeat that limit: it styles under `.shell.phone`. A media query for it would drift.
- A screen puts its own buttons in the phone's bar with `createPortal` into the two slots of `PhoneBarContext` (`phoneBar.ts`): one takes the
  title's place, one follows Undo.
- A dialog is `ui/modal.tsx` (the browser's `<dialog>`), or `Dialog.tsx` for a titled box. Something inside that uses Escape itself calls
  `preventDefault`, or the dialog closes too. Everything outside a modal dialog is inert, so `App.tsx` renders the toast into the dialog on top
  (`useTopModal`), and the signed-out screen is a locked `Modal`, over whatever was open.

## Read when the job touches it

| Job | Read |
| --- | --- |
| A new page, a link, redirects, the address bar, sign out or crash reload | `routing.md` |
| The Transactions screen: the table, phone list, add row, details panel, category picker, guesses | `transactions.md` |
| Joining, invites, sign-in reset links, the QR code, `Gate.tsx` | `invites.md` |
| Glen, colors, or new wording on screen | `docs/brand/README.md`, and `docs/brand/mascot.md` for Glen |

## Rules and traps

- A dropped `.zip` or `.csv` is offered to the order reader first (`api.uploadOrders`; null means read it as a bank file),
  and order files dropped together make one import (`RetailImportDialog.tsx`).
- A pasted Amazon page is read in the browser (`orders/amazonPage.ts`, by labels and link shapes, never class names) and
  sent as CSV rows: keep its columns in step with `PASTE_COLUMNS` in `packages/fileimport`. The copied page, names,
  addresses and card digits never leave the browser. The paste handler in `App.tsx` asks it before the bank-table path,
  and it also takes pastes while the order preview or the dialog of pages is open. Each preview keeps its pages and sends
  them all as one upload. `test/paste-pages.test.ts` holds the made-up pages. Traps the reader guards against: "Buy it
  again" is a button on each item as well as a suggestions heading, a quantity is only worked out when no other price stands
  among the items, and only real delivery headings split an order.
- A pasted Costco receipt or Costco.com order page is read by `orders/costcoPage.ts`, asked before the Amazon reader. It
  refuses anything that doesn't add up, never sends member or card numbers, reads only the one order layout seen (any line
  it doesn't know among the payment, totals or above the items refuses the copy), and `costcoCsv`'s columns match
  `packages/fileimport`. One purchase that passed its checks is committed at once, in an upload of its own, so an open
  Amazon preview is left alone. `test/paste-costco.test.ts` (repo root) holds the made-up copies.
- A dropped or chosen `.pdf` is only ever a Costco warehouse receipt, read in the browser (`orders/pdfText.ts`); it must
  never be uploaded.
- A pasted Sam's Club page or receipt text is read by `orders/samsPage.ts`, asked after Costco's and before Amazon's. It
  takes a copy only when it names the club and adds up to the cent, sends no address, card digits or link, and is
  committed at once like a Costco receipt. Purchase history and an order with its items closed only get a message.
  `test/paste-sams.test.ts` holds the made-up copies. Both stores' rows are written by `pasteRows` in
  `orders/pageText.ts`.
- What the screens call a store, and what stands for a receipt where an order number goes, are in `orders/stores.ts`.
  The list's Store column shows only once there are two stores.
- `SplitEditor` picks the editor: a suggested order match whose detail has `byItem` gets `ItemSplit.tsx` (saves
  `splitByItem`), anything else is split by amount.
- A picker changing a row ends in a way to its Settings page ("Manage payees", "Manage categories"), passed as `manage` to
  `CategoryPicker`. The bulk bar and the add row don't pass it, nor do the split
  editors, where following it would drop the unsaved split.
- A toast's Undo takes an action id, or a function for what isn't an action (an order import).

- Every date shows as mm/dd/yyyy through `showDate` (`showMoment` adds the time) and is typed into `DateField`, never a bare
  `<input type="date">` or `toLocaleDateString`. Stored days stay YYYY-MM-DD and are never read with `new Date()`, which shifts them a day
  west of Greenwich. Text a date box can't read is `BAD_DATE` and isn't saved.
- Every Copy button is `CopyButton.tsx`. `navigator.clipboard` doesn't exist on plain HTTP, which is how a home server is often reached.
- The sidebar shows an account's bank and last four digits under its name, and drops them from the name only when they match (`accountLabel.ts`).
  The account itself is never renamed.
- `api.ts` and `auth.ts` keep their own copies of what the server sends. `test/web-types.test.ts` (in the repo's root) checks the ones it
  lists during `pnpm typecheck`; add a line for a new one that has a matching core type. `Tx`, `TxPage` and `TransactionDetail` aren't
  covered, so check those by hand.
- Give an effect a body in braces unless it returns a clean-up. `useEffect(() => el.scrollIntoView())` crashed the screen: Chrome
  150 and later return a Promise from scrolling, and React calls whatever an effect returns.
- The bank's original is always visible next to the user's version.
- Today asks `POST /today/visit` when shown in a visible tab. The ids it returns go into `NewRowsContext`, which is what
  tags rows "New" in the lists; a reload on another page shows no tags.
- A row in a tracking-only account (`Tx.tracking`) shows no category, picker, split or guess mark, and being new doesn't make it wait
  (`needsApprove` in `rowState.ts`). Its one split control is "Remove split", when the stored split stops adding up. The add row has no
  category field there, and its account's list has no Uncategorized tab.
- The household cookie is shared by all tabs. `api.ts` keeps the household the page was loaded for (the first one
  `GET /households` names) and sends it as `x-gmoney-household` with every request (`forgetHousehold` drops it on a sign-out without a reload), so a new `fetch` there goes through
  `withHousehold` and `refused`. A 409 `household_switched`, or another `current` on focus, starts the page over.
  `EventSource` can't send headers.
- Send the row's version with every change and show a 409 instead of overwriting. One user motion shares one `x-gmoney-action` id, so one
  undo takes it all back. The undo stack is per tab in `sessionStorage`, never on the server.
- The top bar holds what belongs to every screen (sync, undo and redo, household, user; search later). Anything for one screen stays in that
  screen's header.
- Account kinds: labels in `AccountDetailsDialog` (`SUBTYPES`) match the core's `ACCOUNT_SUBTYPES`. `src/network.ts` is a copy of the server's
  `auth/network.ts`. Keep both in step.
- Where passkeys can't work, don't offer one; say why in one line (`noPasskeysReason`). No warning about plain HTTP on a home network:
  "Passkeys need HTTPS." shows in Settings only, never on the screens before the app.
- What a role can't do is hidden, not just refused: `useCanEdit`/`useIsOwner` (`access.ts`) from the role App reads from
  `GET /households`, and again after a 403 `view_only`/`owner_only` and on window focus. A new way to change the household
  from a main screen checks `useCanEdit`, including its keyboard shortcut. Only the main entry points are hidden; the
  server refuses the rest.
- A restored household's sequence numbers start over, so `subscribe` reloads on a `restored` event, or when a new
  connection starts below what the tab has drawn. Don't go back to ignoring every lower number.
- A bold screen name in Ask Glen's answer is a link (`askPlaces.ts`). Addresses come from that table only, never from the
  model's text. A new page that help topics name goes in it.
- Ask Glen's conversation is kept per tab in `sessionStorage` (`askConversation.ts`).
