/**
 * How to use gmoney, one short topic per task, for the `app_help` tool: a model reads the one it needs instead of
 * carrying all of them in every question. Plain text with no user data.
 *
 * Written from the screens as they are. **Bold** is only for a screen, button or field name spelled as the web app
 * spells it: test/help.test.ts fails when one is gone. A change that moves, renames or adds a feature updates its topic.
 */
export const HELP_TOPICS = {
  "import-files": {
    title: "Import a file from a bank",
    text: [
      "Download transactions from the bank's website, then drop the file anywhere in gmoney or choose **Import a file** at the bottom of the sidebar. QFX, OFX, QBO and CSV work. A table copied from a bank site can be pasted too.",
      "The first file from a bank shows a preview and asks which account it belongs to; later files like it import without asking. Overlapping files are fine: nothing is imported twice.",
      "Undo an import in **Settings** → **Banks and files**, under **Imports**. Each file account's **Import settings** button there changes how its files are read.",
      "Not read yet: QIF, Excel files, loan statements, investment trades and holdings.",
    ],
  },
  "connect-bank": {
    title: "Connect a bank and sync",
    text: [
      "gmoney connects to banks through SimpleFIN Bridge, a paid service you sign up for yourself. Connect your banks there and create a setup token. Then paste it in **Settings** → **Banks and files**, under **Connect SimpleFIN**, and press **Connect**. Only a household owner can.",
      "It syncs once a day. The sync button in the top bar, or **Sync now** under **Bank connections**, syncs right away. Banks are added, fixed or removed in your SimpleFIN account.",
      "gmoney never asks for a bank password and can't move money. A SimpleFIN connection can't be removed from gmoney yet.",
    ],
  },
  accounts: {
    title: "Add, change, close or delete an account",
    text: [
      "**Add** next to **Accounts** in the sidebar makes an account kept by hand: name, type, on budget or tracking only, and starting balance.",
      "For bank, name, type, terms and notes, open the account and press **Account details**, or press **Edit** next to **Accounts** and then the ⋯ button.",
      "**Tracking only** accounts (investments, loans) count toward their balance but take no categories.",
      "In the details, **Close account** hides it and keeps its history (reopen it under **Closed accounts** in **Settings** → **Banks and files**). **Delete account** removes it and its transactions, after you type its name, and can be undone. One a bank connection still shares comes back at the next sync.",
    ],
  },
  "add-transactions": {
    title: "Add, edit or delete a transaction by hand",
    text: [
      "On **Transactions**, press **Add** or the N key, fill in the row and press Enter.",
      "A row you typed can have its date and amount edited (click them, or press E) and can be deleted from its details with **Delete transaction**. For rows from the bank, date and amount belong to the bank, and they can be deleted too: from the details, or **Delete…** for checked rows. A later sync leaves them deleted unless the charge posts or changes. For a transfer, the confirmation offers to delete the other side too.",
    ],
  },
  "review-and-approve": {
    title: "Review and approve",
    text: [
      "New transactions wait on **Transactions** in the **To review** tab. Guessed categories are marked, and an assistant you connected can replace gmoney's guess with its own (a gold ✦ mark). Choosing a category doesn't approve: select a row and press A or Enter, or use **Approve** in its details. To take an approval back, press U, the gray check or **Unapprove**. Until a transaction is approved, reports and the budget count it as uncategorized. Click a column heading to sort the list (on a phone, **Filter**).",
      "To do many at once, check the rows (X key), then use **Approve** or **Set category** in the bar that appears (not on a phone).",
      "Rows in the wrong account (typed or from a file, not from a bank connection) can be moved: check them and use **Move…** in the bar, or select one row and press **Account** in its details. A row that can't move says why.",
      "A row saying the bank changed its date has **Keep old date** beside **Approve**. For all of them in an account (on a computer): open it, tick the box at the top of the list, press the button that selects all matching ones if it shows, then **Keep old date**; only rows with a changed date are touched. Reconciled rows are left as they are.",
      "A row asking \"Same as …?\" may be a duplicate: **Merge** it or **Keep both**. For two rows gmoney didn't ask about, check both and choose **Merge…** (same account and amount, on a computer). An approved transaction can still be edited.",
    ],
  },
  reconcile: {
    title: "Reconcile an account with the bank",
    text: [
      "Open the account in the sidebar and press **Reconcile**. It shows for every account except investments. These steps are for one whose bank or file reports a balance.",
      "When gmoney agrees with the bank, press **Reconcile** to lock the cleared transactions: their amount and date can't change and they can't be deleted. Undo takes it back.",
      "When it doesn't, the panel shows when it went off and the most likely causes. ≠ bank under an account in the sidebar means the totals differ. When they match and only some transactions aren't marked cleared, just the Reconcile panel says so.",
      "An assistant you connected, or Glen, can suggest fixes for an account: remove a duplicate, mark a row cleared, add a missing one. A ✦ line with **Review** in that account's Reconcile panel opens them on **Suggestions**. Nothing changes until you apply.",
      "An assistant you connected can also suggest another payee or category for a transaction you already approved. It waits on **Suggestions**, and under that row as a ✦ question: **Change** takes it and **Keep** turns it down. The row doesn't join To review. Only that row is renamed.",
      "To change a locked transaction, open its details and press **Unlock** next to **Reconciled**. It goes back to cleared, so no total moves, and **Reconcile** locks it again. One at a time; a starting balance stays locked.",
      "To check a paper or PDF statement, press **Check a statement** at the bottom of the Reconcile panel, type the statement's date and ending balance (what you owe, for a card or loan) and press **Check**. It says whether your transactions up to that date add up to it. You can then untick any uncleared transaction that isn't on it and press **Reconcile** to lock the rest, or add a shown adjustment; both are offered only while the account would still agree with the bank.",
      "An account with no bank balance, such as one kept by hand, is reconciled from a statement: press **Reconcile**, type the statement's date and balance, press **Check**, untick any uncleared transaction that isn't on it, then press **Reconcile** to lock the rest. If it's off, **Add an adjustment** shows a transaction for the difference before you add it. Undo takes either step back.",
    ],
  },
  suggestions: {
    title: "Apply what an assistant suggested",
    text: [
      "An assistant you connected, or Glen, can only suggest changes. They wait on **Suggestions**: press **Review** on the ✦ line on **Today**, above the list on **Transactions**, in an account's **Reconcile** panel (that account's) or above the tree in **Settings** → **Categories**.",
      "Untick what you don't want; a group's box takes all of it. A bar at the bottom says what the ticked ones change in an account's difference from its bank and in To distribute. **Apply** takes the ticked ones in one step that **Undo** takes back. **Dismiss** drops everything listed, ticked or not.",
      "Applying never approves a transaction: one waiting in **To review** gets the change and goes on waiting. One that changed since it was suggested is dimmed, says why and is left out.",
      "A row can be suggested for a category that is only suggested too. It says \"Needs\" and the category's name while that change is unticked or left out, and can't be applied then.",
    ],
  },
  "find-transactions": {
    title: "Search and filter transactions",
    text: [
      "On **Transactions**, the search box (/ key) looks in payee, bank description, memo, category and amount. Its × or Escape clears it, and switching accounts clears it too. Each column header has a filter for dates, payee, category, account or amount (a range, or an exact figure under **Exactly**), and **Clear filters** removes them.",
      "The tabs are **To review**, **All**, **Uncategorized** and **Transfers**. Click an account in the sidebar to see only that account. **Today** shows what needs you, including, while you budget, a category below zero or one that went over on a card.",
    ],
  },
  split: {
    title: "Split a transaction",
    text: ["Select the row on **Transactions** and press S, or open its details and press **Split**. Give each part a category and an amount until it says **Adds up**, then **Save split**."],
  },
  transfers: {
    title: "Transfers between your accounts",
    text: [
      "gmoney suggests matching pairs: press **Confirm** on the row. To mark one yourself, open the category box on the row and choose \"Transfer to …\" or \"Transfer from …\" with the other account.",
      "For many rows at once, check them, press **Set category…** and pick **Transfer** (not on a phone). The bar says how many would link and how many are left (no match, several, or something to look at); nothing is written until you press **Link**. Up to 500 rows at a time.",
      "A transfer takes no category and isn't counted as income or spending. To undo a wrong pair, press **Unlink** in its details.",
      "A Venmo or Zelle payment, like a cash withdrawal, starts as ordinary spending: give it a category, or choose \"Transfer to …\" if the money moved to another of your accounts (add one by hand for a wallet or app balance gmoney doesn't import).",
      "A row marked **Transfer? waiting** has a **Find it** button: it lists likely other sides to link (only an equal amount can be linked), and lets you say the other account isn't in gmoney yet, the other side is older than its history, or it isn't a transfer.",
      "A transfer older than the other account's history is marked **Transfer, before history** on its own: it needs no category, and pairs if that history is imported later.",
    ],
  },
  categories: {
    title: "Categories",
    text: [
      "Set a row's category by clicking it, or press C, then type to filter. A new name can be created right there. For a subcategory, press Tab on its parent (on a phone, the + beside it), then type the name.",
      "Shape the tree in **Settings** → **Categories**: **New category**, **Rename**, **Move up**, **Move down**, **Hide** and **Delete**, nested as deep as you like. Deleting one that is in use asks where to move its transactions. **Manage categories** at the end of a row's category picker goes there.",
      "For income categories such as Salary or Interest, use **New inside** on Ready to Assign, which you can rename (to \"Money in\", say). What is filed there counts as money in and still goes to **To distribute**; it takes no budget. Money typed in by hand starts as Ready to Assign, so pick the category. After two paychecks from a payee are filed in one, the next is guessed there (after one, for a new payee).",
      "Moving a category that has transactions into or out of Ready to Assign changes past reports, so gmoney asks first.",
      "An assistant you connected can suggest changes to the tree: new categories, renames, moves, merges, deletes, hiding and showing. Nothing changes until you press **Review** above the tree, which opens **Suggestions**, untick what you don't want and apply the rest. **Undo** takes them all back, and **Dismiss** drops them.",
    ],
  },
  payees: {
    title: "Payee names",
    text: [
      "gmoney uses the bank's own payee when it says more than the description does. Cash from an ATM is named 'ATM Withdrawal'.",
      "A paper check the bank describes only by its number stays 'Check': naming one leaves the others alone. Once two reviewed checks of the same amount in an account agree, the next one of that amount gets their payee and category.",
      "Open a transaction's details (D key) and click the **Payee** to rename it. gmoney remembers the bank's description means that name and renames the other rows waiting for review. Changing one of them back splits the two names apart. A name given to a description that is only the bank's name reaches rows with a similar amount in the same account.",
      "When a new payee looks like one you have, the row asks \"Same as …?\": **Merge** them or keep them separate.",
      "**Settings** → **Payees** lists them all with their bank descriptions. Click one to rename it, see its transactions, **Merge…** it or **Hide** it; tick several to merge or hide them together. **Look-alikes** asks about names that seem to be one place, and **Hidden** holds those you put away. **Manage payees** at the end of a row's payee list goes there.",
    ],
  },
  "budget": {
    title: "Budget with envelopes",
    text: [
      "**Budget** in the sidebar shows what each category has. Nothing is budgeted until you press **Start budgeting** and type an amount under **Allocated** next to a category or a card; it saves when you press Enter or leave the box, and Undo takes it back.",
      "**To distribute** is the money you haven't given to anything. **Spent** counts the period shown and **Available** is what is left, red when a category you budget has gone below zero. A card's Available is what is set aside to pay it. The arrow beside a category shows what is under it; there, **By subcategory** budgets each subcategory on its own, and **One envelope** puts them back together.",
      "**Not in an envelope** flags spending filed on a category whose subcategories are the envelopes. Open the flagged line to **Reassign** the checked transactions, put them in a **New category** with money, or **Allocate** what the line is short by.",
      "A purchase comes out of its category once you approve it. Until then it comes out of **To distribute**, and the line under the top figures that says how many are not approved lists them.",
      "The period's name (the current month, to begin with) opens **Show by**: week, month, quarter and so on. The arrows beside it step to earlier periods, which you can't change. **+ Add** makes a category.",
      "**Move money** moves it between To distribute, categories and cards. A category below zero shows in a red banner with **Cover**. One that went over on a card shows a note with **Cover** and **OK**. Press a category or card's name for its details: a category's latest transactions, or what went into and out of a card's envelope (a line shows what changed what is set aside, and the transaction's own amount when that differs).",
      "To budget nothing again, press the gear and **Stop budgeting**: the money goes back to To distribute.",
      "**Set a goal**, in a category's details: an amount **Every** so many days, weeks or months or each paycheck, or an amount **By a date**, which you choose to hide or save again once spent. Press **Save**.",
      "**Fill automatically**, under a goal, puts the money in for you from To distribute, never more than it has, once a day and after a sync or import. Undo takes it back.",
      "While you budget, **Today** has **Available to spend**: what is left in the categories you buy from often. The button in its corner changes its width or removes it; **Pin to Today** on Budget puts it back. Today also shows the red banner and the over-on-a-card notes, each with **Cover**.",
      "**Distribute** fills suggested amounts into the list, bills and goals included, with the reason under each name. Change any of them, or **Make it last until** another day, then press **Distribute** with the total to save them all at once; one Undo takes them back. **Clear** puts the list back.",
      "**Ahead of usual** under a category you buy from often means more is spent by this day of the month than in any recent month, and it is heading over its goal or usual month; press the name to see by how much. **Today** shows it too.",
      "**Ask Glen** and connected assistants can read the budget and answer questions about it. They can't move money in it.",
    ],
  },
  "reports": {
    title: "See what came in and went out (reports)",
    text: [
      "**Reports** in the sidebar holds three reports, chosen by the tabs under its title: **In and out**, **Money flow** and **What changed**, and **Year in review** beside them once a year has six months of transactions. **In and out** is a chart of money in and out, and a table by category (with income categories, money in is listed by category too). Pick the dates, the accounts and the interval (the **By** menu: day, week, month and so on) above the chart; the chart and the table's columns both follow it. Uncategorized is violet. The address holds those choices, so it can be bookmarked.",
      "Above the bars, **Spending** draws money out alone, one bar for each interval split by category; click a piece to go inside that category. **Pin to Today** then pins that drawing.",
      "The ring shows money out by category. Press a slice, or its name, to go inside that category, down to its payees; **All categories** at the top comes back out. The arrow in the ring's corner opens it large, where the **Payees** switch adds each category's payees around it.",
      "**Money flow** draws who paid on the left and the top-level categories on the right, with **Not spent** or **More out than in** so both sides add up. Click a category to go inside it, and anything else to open its transactions. **All levels** shows every level of categories at once, with none grouped into Other; the chart gets as tall as it needs, and on a narrow screen you swipe it sideways. On a wide screen the **Payees** switch adds each category's payees as a last column; a phone leaves out who paid. A refunded category shows as \"refunded\" on the left. With All levels, a refunded subcategory does too, and the category above it is drawn before that refund.",
      "**Play**, above the charts of **In and out** and **Money flow**, runs through the report's own dates, up to today. **Adding up** fills the report as the days go by; **One at a time** shows each interval alone. Drag the bar to any moment, and press the speed button, which reads 1×, to change the speed. A short range plays by day.",
      "**What changed** compares money out in the dates with an earlier stretch of time, and says why: new, not this time, more or less often, costs more or less, or a refund. Choose what to compare with beside the dates: the period before, the same dates last year, an average, or your own. A month still running is compared with the same days. Open a category in the table for its payees; on a phone, tap it. A pinned tile shows the largest changes, and its button's **Against** changes the comparison.",
      "**Year in review** tells one year as cards: what you kept, the biggest month, a category that came mostly in one month, and another with its average a month. **Next**, **Back**, the arrow keys or a swipe turn them; press a number for its transactions. Pick another year from the menu, and the accounts beside it. It needs a year with six months of transactions, and can't be pinned to Today.",
      "**Pin to Today** adds a tile with what's on screen; Today starts with one for this month, and with **Available to spend** while you budget. The button in a tile's corner changes its dates, accounts and width, or removes it. **Show** there picks the two bars, **Over time** (bars for each interval) or **Running total** (money out adding up, with the period before in gray), and **By** picks the interval. **Reports** opens the report as you last left it.",
      "Any amount opens the transactions behind it, with the **Back** arrow in the bar at the top to return; **Clear filters** brings the whole list back. Transfers between your accounts don't count, and likely ones that aren't confirmed are left out and counted beside the dates. Transactions not approved count as uncategorized; the line beside the dates that says how many are not approved, and how much, opens them.",
    ],
  },
  "undo": {
    title: "Undo and redo",
    text: [
      "Changes to transactions, categories and accounts can be undone: the undo and redo buttons in the top bar, the **Undo** button on the message after a change, or Ctrl+Z / Cmd+Z (add Shift to redo). Each browser tab has its own list. On a phone, undo and redo are in the menu, and undo is in the bar at the top too.",
      "Undoing a move to another account can't be redone: move the rows again.",
      "A file import is undone in **Settings** → **Banks and files**, under **Imports**. Restoring a backup, sign-in and people changes, AI model settings and revoking a token can't be undone.",
    ],
  },
  shortcuts: {
    title: "Keyboard shortcuts",
    text: [
      "On **Transactions**: J and K move, N add, C category, A or Enter approve, U unapprove, S split, X select, D details, E edit a row you typed, / search, ? shows the list. G opens **Ask Glen** from anywhere.",
    ],
  },
  "export-and-backups": {
    title: "Download (export) your data, back up and restore",
    text: [
      "To export: **Settings** → **Backups and data**, then **Download** next to **gmoney file** (everything except bank links; owners only), **CSV** (transactions, all accounts or the ones you pick) or **JSON**. On **Transactions**, the download button above the list (not on a phone) saves just the rows shown as CSV.",
      "Backups are made every day and kept on the server. In the same section, whoever runs the server can change how often and press **Back up now**, and a household owner can **Restore** that household from one.",
    ],
  },
  households: {
    title: "Households, inviting people and sharing",
    text: [
      "A household is a separate set of accounts and data. **Settings** → **Households**: anyone can **Start a new household**. Owners of the open household can also clone it or **Open a file** (a downloaded gmoney file), and set who is in it. An owner can **Add someone** who already signs in.",
      "Whoever runs the server invites new people in **Settings** → **People** with **Invite someone**, and can **Reset sign-in** there.",
      "Roles: an owner can do everything; a member works with the money but can't connect banks or manage the household; view only just looks. Once you are in two households, a switcher appears in the top bar.",
    ],
  },
  "sign-in": {
    title: "Passwords, passkeys, recovery codes and assistant tokens",
    text: [
      "**Settings** → **Sign-in and tokens**: **Add a passkey**, **Change password** and recovery codes. **New token** there is for a script or an AI assistant such as Claude Code, with **Read only**, **Read and suggest** or **Read and write** access. Passkeys need gmoney to be reached over HTTPS.",
      "To connect an assistant: **Settings** → **AI** → **Connect your own assistant**. Whoever runs the server switches it on; then anyone signed in presses **Connect** to make their own token and copy the command. **Manage tokens** there lists and revokes them.",
      "Locked out: on the sign-in screen use a recovery or reset code.",
    ],
  },
  "store-orders": {
    title: "Amazon, Costco and Sam's Club orders",
    text: [
      "Request your data from Amazon, then drop the zip Amazon sends (or the two CSVs from the Order History Reporter extension) into gmoney, or use **Import a file**. Charges that match an order show what you bought and a suggested split by category. Nothing is filed until you approve; **Not this order** in the details removes a wrong match.",
      "Imported orders are listed on **Store orders**, in the sidebar (in the menu on a phone), with a **No match** tab for ones no charge matched.",
      "When an order's likely charge was already approved, it shows as a **Closest match** there, and the transaction is marked **Order?**: press **Attach** (nothing on the transaction changes) or **Not this one**.",
      "Open an order on **Store orders** to see its items and card charge. With no match, **Find transaction** lists likely transactions and searches by payee or amount; **Attach** works even if the amount differs, and the difference is shared across the items. **Not this order** takes it off.",
      "If a gift card paid all or part of an order, open it and press **Paid with gift card**. Paid in full, it needs no card charge; paid in part, the smaller card charge is what gets matched. **Change gift card amount** has **Remove**.",
      "To get recent orders in without waiting for Amazon, copy a whole page at Amazon and paste it into gmoney on a computer: the Orders page, one order's page, or Transactions (Payments, then Transactions). **Import** on Store orders has links to them. The Orders page gives items and what your card paid, an order's page adds prices, and Transactions adds each charge and refund.",
      "**Needs prices** on Store orders lists the orders a price would help split: open one, copy its page and paste it.",
      "Costco: on a computer, copy an in-warehouse receipt's text, or a Costco.com order's page with its details open, and paste it into gmoney. A receipt saved as a PDF can be dropped on gmoney instead; it's read in the browser and the file isn't uploaded. Either is imported at once, with **Undo**. One that doesn't add up is left out. Orders paid with a Shop Card or in more than one way aren't read yet.",
      "Sam's Club: on a computer, copy an order's page with its items open, or the text of the receipt shared from the phone app, and paste it into gmoney. It's imported at once, with **Undo**, and the driver tip is an item of its own. Paste it again if the final charge differs from the hold. Fuel and returns aren't read.",
      "While a match is still a suggestion, splitting the transaction lists its items: give each a category, or press **Split by amount**.",
      "An Amazon, Costco or Sam's Club charge isn't guessed from what you filed that store under before, since it could be anything (gas, memberships and Prime still are). Items take the category you gave that product before, or a rule on its name.",
      "gmoney never signs in to a store, and it reads only order numbers, dates, amounts and item names from what you paste. Other stores aren't supported yet.",
    ],
  },
  "from-other-apps": {
    title: "Bring history from YNAB or Empower",
    text: [
      "YNAB: connect banks and import bank files first. Then export your plan from YNAB's website and drop the zip it downloads into gmoney, as it is. You choose where each account and category goes before anything is added.",
      "Empower (Personal Capital): drop its transaction CSV into gmoney. Rows wait in **To review**.",
    ],
  },
  "ai-setup": {
    title: "Set up AI and Ask Glen",
    text: [
      "AI is optional. In **Settings** → **AI**, press **Add a model**, then a household owner chooses which model **Ask Glen** uses and switches it on. A model can run on your own computer or network, or in the cloud (which asks for your consent). If an update makes a feature send more than you allowed, it pauses until you press **Allow** on its row under **Features**. Category guesses, under the same **Features**, starts on the model Ask Glen uses and suggests categories for transactions that gmoney couldn't categorize (those already waiting, then new ones), and for new items on linked store orders, from their names; the guesses wait for your review. **Test results** shows how well each model does, and **Use** puts one on the feature. In a transaction's **Compare guesses**, **Ask** asks the model about that one row, and **Use** on a line gives the row that category without approving it.",
      "Open Glen with **Ask Glen** in the top bar (in the menu on a phone) or the G key. Glen only suggests: you apply any change yourself. Asked why an account doesn't match its bank, Glen can suggest fixes: press the button under the answer to see them on **Suggestions**.",
      "Ask about money in or out, or one category's spending, and a small chart of the report shows under the answer. Press it to open the report, or **Pin to Today** to keep it.",
      "Ask why you spent more or less than before, and Glen names what changed: the categories and payees, and whether each was new, more often, costlier or a refund.",
    ],
  },
  "problems": {
    title: "Report a problem",
    text: ["**Settings** → **Troubleshooting** → **Make a debug bundle** downloads a scrubbed copy of your data for reproducing a problem. A household owner can make one."],
  },
  "not-available": {
    title: "What gmoney can't do yet",
    text: [
      "Not built yet: reports other than In and out, Money flow, What changed and Year in review, locking transactions against a balance you type, bill reminders, investment holdings and performance, moving transactions to another account, removing a bank connection, and QIF or Excel import.",
      "gmoney never moves money, pays bills or stores a bank password. There is no separate phone app; it works in a phone's browser, where the sidebar is behind the menu button.",
    ],
  },
} as const satisfies Record<string, { title: string; text: readonly string[] }>;

export type HelpTopicId = keyof typeof HELP_TOPICS;

export const HELP_TOPIC_IDS = Object.keys(HELP_TOPICS) as HelpTopicId[];
