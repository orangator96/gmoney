# UX mockups

The designs for gmoney's screens, one `.dc.html` file per board, plus `canvas.json`, which says where each board sits
and what it's called. **These files are the source of truth.** The owner reviews and comments on them on a design
canvas that is published from this folder. Never change the
canvas without changing the files here.

| Board | What it shows |
| --- | --- |
| `Main.dc.html` | Today: the home screen, with the sidebar of accounts grouped by type, on budget and tracking only |
| `TodayInvestments.dc.html` | Today in the new look with the "New in your investment accounts" card, and the account's list after clicking it. Approved; spec in `docs/specs/2026-12-22-today` |
| `SidebarSpacing.dc.html` | The sidebar as built now (sizes, the bank line under an account's name) next to the earlier one, and the six-step spacing scale. The sidebar on the other boards is the earlier drawing |
| `Transactions.dc.html` | *Replaced by `TransactionsNew`.* The transaction table: fast categorizing, approving, the review queue |
| `TransactionsNew.dc.html`, `TransactionsNewDark.dc.html` | **Built** (`docs/specs/2026-12-22-transactions-look/`). The Transactions screen with the sidebar's spacing and components: the list with the details panel docked. A box means something is waiting for you: a dashed one is a guess, with the small icon the app already uses for where it came from, a solid one needs a category. A row entered by hand carries no "Entered by hand" line; the details panel says it. Since changed, on these and the `Add` and `Phone` boards: Add sits at the right of the tabs row, the Bank column follows `ClearedMarks`, and typing + or - in the add amount flips Out and In |
| `TransactionsNewAdd.dc.html`, `TransactionsNewAddDark.dc.html` | The same screen's review tab at full width: the add row, a question under its row, and the bar for selected rows |
| `TransactionsNewPhone.dc.html` | The list, details and adding on a phone, light and dark |
| `GuessCompare.dc.html` | **Built** (`docs/specs/2026-12-22-compare-guessers/`). "Compare guesses" in the details panel: what each way of guessing picks for this row and which one was used, closed and open. Ask on Glen's line came with category guesses from a model (`GuessModel`) |
| `GuessModel.dc.html` | **Built** (`docs/specs/2026-12-23-model-category-guesses/`). Settings, AI: category guesses from a model, following Ask Glen's model or its own; testing and comparing models; Ask in Compare guesses; the phone. The scores are made up |
| `ConnectAssistant.dc.html` | **Built** (`docs/specs/2026-12-23-connect-assistant/`). Settings, AI: the switch that lets outside assistants connect, making a token and what to copy, what other people on the server see, the link from Sign-in and tokens, and the phone |
| `PayeeQuestion.dc.html` | **Built** (`docs/specs/2026-12-22-payee-learning/`). Renaming one of several rows that share a bank description: the toast's words, on a phone too, what changing one back does, and how later rows arrive |
| `TransactionsRail.dc.html` | *Replaced by `TransactionsNew`.* The same with the sidebar collapsed to icons |
| `TransactionsAdd.dc.html` | *Replaced by `TransactionsNew`.* Adding a transaction as a row in the table, editing a hand-entered row, and the cleared column |
| `ClearedMarks.dc.html` | **Built.** The Bank column: a letter in a circle on every row (outlined C uncleared, dashed P pending, filled C cleared), a lock when reconciled. Replaces the words and circles drawn on the other boards |
| `TransactionDetail.dc.html` | *Replaced by `TransactionsNew`.* One transaction: the user's version next to what the bank sent, and its history |
| `FindMatch.dc.html` | **Built.** Finding the other side of a transfer that didn't pair on its own. A near amount is listed but can't be linked |
| `MoveTransactions.dc.html` | **Approved, not built** (`docs/specs/2026-12-23-move-transactions/`). Moving rows to another account: the bar for selected rows, the dialog, what follows, a phone, and Account in the details panel |
| `Reconcile.dc.html` | Reconciling, and finding out why an account doesn't match the bank |
| `ReconcileFixes.dc.html` | Built (`docs/specs/2026-12-29-assistant-fixes/`). Fixes an assistant suggests, in the Reconcile panel: what each account comes to after them, one unticked or out of date, after Apply, a phone, and the ways in from the account and Today. Its list is replaced by `AssistantSuggestions.dc.html` |
| `ReconcileStatement.dc.html` | **Built** (`docs/specs/2026-12-30-reconcile-statement/`). Reconciling against a typed statement: adding up, off with an adjustment, about to add it, reconciled, a past statement on an account with a bank balance, and a phone |
| `CategoryChanges.dc.html` | **Built** (`docs/specs/2026-12-30-assistant-category-changes/`). Category changes an assistant suggests: the lines in Settings → Categories and Today, the list with one unticked, and a phone. Its list is replaced by `AssistantSuggestions.dc.html` |
| `AssistantSuggestions.dc.html` | **Built** (`docs/specs/2026-12-31-assistant-suggestions/`). The one screen for everything assistants suggested: grouped and ticked, what applying comes to, a phone, out of date, view only and empty |
| `YnabImport.dc.html` | Importing history from YNAB: pairing accounts, what is added and matched, leftovers, categories, on a phone (`docs/specs/2026-12-22-ynab-import/`) |
| `AmazonImport.dc.html` | **Built**, but for the gift card account offer (`docs/specs/2026-12-16-retail-orders/`). The preview of an Amazon order import and the message afterwards |
| `AmazonReview.dc.html`, `AmazonSplit.dc.html` | **Built.** Order suggestions in To review, and the split editor already filled in, with a part that has no category yet |
| `AmazonDetails.dc.html` | **Built**, with "Not this order" under it. The Order section in the details panel. Since changed: an order only offered for an approved charge shows as a dashed "Possible order" box, and its row is marked "Order?" (`docs/specs/2026-12-23-closest-match/`) |
| `AmazonPhone.dc.html` | **Built.** The same three on a phone |
| `OrderDetails.dc.html`, `OrderDetailsPhone.dc.html` | **Built.** An order opened from Store orders, **Find transaction** with the difference in amount said before attaching, and the order once attached |
| `AmazonOrders.dc.html`, `AmazonOrdersCompact.dc.html`, `AmazonOrdersMore.dc.html` | Built. The list of imported orders in comfortable and compact rows, how to reach it, and the phone. Since changed: Store orders is also in the sidebar and the phone's menu, so its phone bar has the menu button, not Back. Since changed: each charge names its account, and an order can show a "Closest match" with Attach and Not this one (`docs/specs/2026-12-23-closest-match/`) |
| `AmazonPaste.dc.html` | **Approved, not built** (`docs/specs/2026-12-23-paste-store-orders/`). Pasting Amazon's pages: the import dialog, the preview, adding prices to an order, a charge for part of an order |
| `CostcoReceipts.dc.html` | **Built** (`docs/specs/2026-12-23-costco-receipts/`). A pasted Costco receipt, choosing categories item by item, and the list of orders with two stores |
| `Payees.dc.html`, `PayeesMerge.dc.html`, `PayeesPhone.dc.html` | **Built** (`docs/specs/2026-12-23-payees/`). Settings, Payees: the list with details beside it, merging, look-alikes, renaming to a name that exists, and the phone |
| `PayeesLinks.dc.html` | **Built** (same spec). "Manage payees" and "Manage categories" at the end of the lists that open from a transaction |
| `Reports.dc.html`, `ReportsStates.dc.html`, `ReportsPhone.dc.html` | **Built** (`docs/specs/2026-12-23-reports/`). In and out, the first report: the chart by week with the table by month, one month, choosing dates and accounts, and the phone with Today and tile settings. Since changed: the table's columns follow "By", which sits beside Dates and Accounts, and Uncategorized is violet |
| `ReportsToday.dc.html`, `ReportsTiles.dc.html` | **Built** (same spec). Reports pinned to Today; the tile's three visuals, its widths, the intervals and its settings |
| `ReportsGlen.dc.html` | **Built** (same spec, step 5). A report's tile inside Ask Glen's answers |
| `ReportsRing.dc.html`, `ReportsRingHover.dc.html`, `ReportsRingFood.dc.html`, `ReportsRingLarge.dc.html`, `ReportsRingPhone.dc.html`, `ReportsRingPayees.dc.html`, `ReportsRingPayeesPhone.dc.html` | **Built** (`ring.md` in the same folder). The ring of spending by category on In and out: pointing at a category, going inside it and back out, the large page, the phone, and payees as an outer ring. Since changed: Uncategorized is violet, not hollow |
| `ReportsStacked.dc.html`, `ReportsStackedPhone.dc.html` | **Built** (`stacked-bars.md` in the same folder). Spending over time as stacked bars: the report, the phone, the tile. Since changed: Uncategorized is violet, not hollow |
| `ReportsFlow.dc.html`, `ReportsFlowPayees.dc.html`, `ReportsFlowFood.dc.html`, `ReportsFlowShort.dc.html`, `ReportsFlowPhone.dc.html` | **Built** (`money-flow.md` in the same folder; the third column of subcategories in `ReportsFlowShort` was dropped for top-level categories only). Money flow, the second report: a usual range, with payees, inside a category, a month with more out than in (its own example, before the second paycheck), the phone and the tile. Since changed: Uncategorized is violet, and the Payees switch shows from a 600px chart |
| `ReportsChange.dc.html`, `ReportsChangePhone.dc.html` | **Built** (`what-changed.md` in the same folder). What changed, the third report: the steps chart and the reasons, the phone, the tile, choosing what to compare with |
| `reports-motion.html` | **Approved, not built** (`play.md`, `year-in-review.md`). Not a board but a page that works: open it in a browser to see how the charts move, Play and Year in review. It isn't on the canvas |
| `ReportsArrange.dc.html` | *A later step, not specified in detail.* Moving, removing and adding Today's cards |
| `TopBar.dc.html` | The bar above every screen: undo and redo, sync status, the household and the View only chip, later search; the signed-in user's menu |
| `SignIn.dc.html` | Getting in: securing the connection first, claiming a new server, creating the owner, signing in, and the plain-HTTP banner |
| `People.dc.html` | Settings, People (only whoever runs the server): who can sign in, inviting someone, handing the invite over by QR code, link or code, removing someone, resetting someone's sign-in |
| `Households.dc.html` | Settings, Households: members and roles, adding people, leaving and removing, and the privacy line |
| `Join.dc.html` | Opening an invite: a new person, opened while signed in, an invite that no longer works, typing a code, and "Start your own household" |
| `SharingPhone.dc.html` | Handing over an invite, joining, members and starting a household at phone width |
| `Backups.dc.html`, `BackupsStates.dc.html` | **Approved, not built yet** (`docs/specs/2026-12-22-backups-and-downloads/`). Settings, Backups and data: the list of backups, the schedule, downloading a household; the dialogs, a failed backup, what other people see, and the phone |
| `SettingsBanks.dc.html`, `SettingsSections.dc.html`, `SettingsPhone.dc.html` | **Built** (`docs/specs/2026-12-23-settings-look/`). Settings in the new look: Banks and files with the imports table, the other sections, and the phone. They replace the look of the older Settings boards below, which still say how each section behaves |
| `ApiTokens.dc.html` | Settings, API tokens: the list, making a token (access, households, expiry) and the copy-it-now dialog |
| `Categories.dc.html` | Settings, Categories: the category tree, any depth, rename, hide, move and delete with a merge |
| `AISettings.dc.html` | Settings, AI: connect a model (on your network or cloud), this computer and a local model download, a switch per feature with what it shares, the cloud consent dialog, the call log. Since changed: the built-in guessers are always on and have no switches |
| `AskGlen.dc.html` | Ask Glen: the right-hand panel opened from the top bar (welcome, an answer with a table, cited transactions and what Glen looked at, thinking, no model connected, a Not recommended model) |
| `BudgetOne.dc.html`, `BudgetStart.dc.html`, `BudgetEnvelopes.dc.html`, `BudgetShowBy.dc.html`, `BudgetDeep.dc.html`, `BudgetMoneyIn.dc.html`, `BudgetMonth.dc.html` | **Redrawn for the revised spec, not built** (`docs/specs/2026-12-24-envelopes/`). The user approved an earlier version and settled the new rules from drawings; show this set before building its screen. Envelope budgeting on the category tree: someone who doesn't budget, the first time, the list with details, choosing the period, an envelope with several levels under it, distributing money in the list, and an earlier month |
| `BudgetOver.dc.html`, `BudgetOverCard.dc.html`, `BudgetOverAllocated.dc.html`, `BudgetOther.dc.html`, `BudgetOtherNew.dc.html` | **Redrawn, not built** (same). Going wrong: a negative category being covered, one that went over on a card, more given out than there is, and spending filed above the envelopes with its choices |
| `BudgetCards.dc.html`, `BudgetManyCards.dc.html`, `BudgetEdit.dc.html`, `BudgetToday.dc.html` | **Redrawn** (same; what of these is built is in the next row). A card's details in five situations; many cards in the list; goals with automatic filling, the settings and choosing the envelope level; the Available to spend card on Today |
| | Built from these (`apps/web/src/budget/`): the screen with its list, cards, periods, details, moving money, Cover, and the flag on spending above the envelopes with its three choices. Also built: goals with automatic filling (`BudgetEdit`; the goal saves with a Save button) and their lines in the list, and distributing in the list (`BudgetMoneyIn`), the card list and details (`BudgetCards`, `BudgetManyCards`; no ⋯ button), and Today's banner, notices and card (`BudgetToday`). The phone has no board of its own: typed amounts stay in the list, and details open full screen |
| `Budget.dc.html` | *Replaced by the boards above.* The older envelope budget by month |
| `Phone.dc.html` | The phone layout. *Its transaction list is replaced by `TransactionsNewPhone`.* |
| `NetWorth.dc.html` | Net worth and investments |
| `Rebalance.dc.html` | The rebalancing module |
| `Plan.dc.html` | Planning and forecasting |

## Reading them

Each file is an ordinary HTML page with inline styles, so its layout and words can be read as text. The files only
render properly inside the design canvas (they load the canvas's own `support.js`), so there are no screenshots here
yet.

Glen's pictures are uploads on the canvas, so the files point at `/_blob/<id>` rather than at the repo:

| Upload | Glen |
| --- | --- |
| `/_blob/71512361cd57790b5fdefe5c3360b31a` | waving (`apps/web/public/glen-wave.svg`) |
| `/_blob/c293088b7a72f9f7adbb7ce5a06bc205` | with his books (`glen-books.svg`) |
| `/_blob/ea34f1eefe1e4caa18a7936b6425e66e` | puzzled (`glen-puzzled.svg`) |

Bank and account names are made up (Northwind, Riverstone, Riverbend, as in the test files): never put a real person's
banks or accounts in these files.

## Changing them

1. Edit the files here, in a pull request like any other change, ideally together with the code that builds the
   screen.
2. Before publishing, check the canvas hasn't been edited by hand since the last publish: its files' sha256 (from the
   canvas's file list) must match this folder's last published commit. If they differ, copy those edits into this
   folder first, so a publish never overwrites them.
3. Publish the changed files to the canvas as `project/<file name>` (a patch publish of just those files).

Comments on the canvas come to Claude; the answer is a change here, then a publish.
