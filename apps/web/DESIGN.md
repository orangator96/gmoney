# web design

What this module is and why. Its interface and traps: [CLAUDE.md](CLAUDE.md). What all modules share: [docs/DESIGN.md](../../docs/DESIGN.md).

The screens. It talks to the server over HTTP and imports no other module. Screens are built from [the mockups](../../docs/mockups/README.md); sizes and components are in [the UI guide](../../docs/agents/ui.md). More on single areas: [routing](routing.md), [transactions](transactions.md), [invites](invites.md).

## How it works

- **The top bar.** One bar above every screen for what isn't about one screen: sync status (click to sync, amber with
  Retry when a connection failed), Undo and Redo, the household switcher, and the signed-in user on the right (name with
  initial; Sign-in settings and Sign out); later search on the left. A screen's own controls (the budget's period, a register's filters) stay in that screen's header.

## Why it's built this way

| Choice | Why |
|---|---|
| The other screens follow the sidebar to Tailwind, one at a time, and `styles.css` is deleted at the end | The sidebar trial worked. Order: Transactions, Today, Settings. The look is in `docs/agents/ui.md`. |
| Menus and dialogs use the browser's own `popover` and `<dialog>` | They bring focus, Escape and layering without a library. |
| Tailwind with shadcn/ui, tried on the sidebar first (`tw:` prefix, no preflight, old stylesheet in a lower layer) | One spacing scale, styles on the element they affect, and components copied into the repo so they can be changed. The cost is two ways of styling until the move is finished; the prefix and the missing reset keep the screens that haven't moved exactly as they were. |
| Every page has a path (`/accounts/<id>`, `/settings/ai`), from a small router of our own (`apps/web/src/route.ts`) | Back, Forward, reload and bookmarks work. There are a dozen pages and no nested data loading, so a routing library would add more than it saves. Paths leave the fragment free for invite codes. |
| An address names a page within the open household, never the household | Switching households stays an explicit choice: following a bookmark can't move you to another one. Account ids are random but copied by Clone and by opening a debug bundle, so an old account bookmark can open that same account in the copy; the household picker says which you're in. |
| Every date is mm/dd/yyyy, typed into one box that also takes shorter forms (no year means the closest one) and rewrites them in full | Shown and typed dates match, nobody has to guess the form, and the person sees how theirs was read. The browser's own date box can't do either, so it only supplies the calendar. |
| The Bank column marks every row with a letter in a circle: outlined C uncleared, filled C cleared, dashed P pending, a lock when reconciled | Words only for open rows left the column mostly blank, which read as missing information. Hover text and labels say what each letter means. With nothing blank, a first tap on touch now clears or unclears right away. |
| Store orders is in the sidebar, beside Settings | Reached only from a matched transaction or the import preview, people couldn't find their imported orders again. |
| Adding by hand keeps the Out and In buttons, starting on Out, and typing + or - in the amount flips them | Most rows typed by hand are spending. The buttons show which way it will go and work on a phone's number pad, which has no + key; the keys save reaching for them. |
| The details panel can be pinned beside the table from 1200px | On a window a little short of 1400px the floating panel covers the list being worked through. The panel and table get tighter and the Bank column goes, since the panel shows it. |
| While adding by hand, details float over the table instead of sitting beside it, and adding again closes them | The add row needs the table's full width. One value in the code decides beside or over; three separate style rules had drifted apart. |
| In the category picker, Tab first completes the highlighted category, and a second Tab picks and moves on | A subcategory can be typed straight after its parent. Enter stays the one-key pick. |
| A chart opened large is a page with its own address, not a dialog | Back, reload, bookmarks and a new tab work, and a phone gets the whole screen. Pop-ups are for small choices such as dates. |
| Charts are drawn by hand as SVG, without a chart library | The few shapes needed (bars, a ring, streams in fixed columns) are small functions that can be tested, follow the app's colors and add nothing to download. |
| Charts move between states, but at rest every number is a real one | Movement shows what turned into what. A figure from halfway between two months would be made up. |
| The sidebar and Today warn only when an account's total differs from the bank's, not when rows just aren't marked cleared | A "≠ bank" beside two identical amounts read as a mistake. Reconcile still says "Not marked cleared" and lists the rows. |
| An account's header gives posted and pending apart, then the bank's figure | A total with pending in it beside the bank's figure never matches while anything is pending, and reads as a mistake. "Posted", not "cleared": the bank counts a posted row whether or not it is marked cleared. |

## Decided against

| Idea | Why not |
|---|---|
| Circles or pictures for the cleared state | Not intuitive; words were (`docs/mockups/ClearedMarks.dc.html` has the options). |
| Approving a row as a side effect of choosing its category | Payee, memo or a split may still need doing, and an approved row leaves To review. |
| Words such as "last time" beside a guessed category | The small icons are enough; the words are in their hover text. |
| Radix or Base UI under the shadcn/ui components | One more dependency for things the browser now does. |
| A Pending chip beside the category | The Bank column already says it. |
| The household in the address (`/h/<id>/accounts/<id>`) | A link would switch households by itself, and the choice would have to reach the server and the cookie. It could be revisited if people work in two households side by side. |
| Red bars for money out | Green beside red can't be told apart by some people, so money out is ochre in charts. Amounts in text keep their colors and their minus. |
