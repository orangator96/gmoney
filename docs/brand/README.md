# Brand

The name is a nod to the Florida Gators, in the name and the green only. All branding is original.

- **Colors:** green #1f4d3f, gold #e3b341, cream #f3ead2. Never orange and blue, never the Gators' marks, and no
  "Gators" or "Gator Nation" in app or README copy.
- **Tagline:** "Your money. Your way." It's about choice at every level: where it runs, how exposed it is, how it reaches the
  banks, how you budget. It deliberately avoids the word "server". The welcome screen's heading is "Keeping an eye on your money".
- **The idea:** the eye in the "g" suggests a gator while staying simple enough for a browser tab. The splash gator lies low,
  watching patiently, a coin on its nose. It smiles and is never menacing: no snarl, no bared teeth.

## Wording

- Sentence case everywhere: titles, buttons, tabs, labels. Only the first word and names take a capital ("Start your own household",
  "Copy link"). Names are people, households, banks, products, and Ready to Assign, which people know from YNAB and which starting a
  budget renames To distribute. "gmoney" is
  always lower case. The small all-caps group labels (ACCOUNTS) are the one exception.
- Keep on-screen text short: say what the person needs for this step, and leave out what they just chose or will see next.

## Files (`apps/web/public/`)

| File | What it is |
| --- | --- |
| `logo.svg` | cream "g" on a green rounded square with a gold gator eye |
| `favicon.svg` | the same mark redrawn on a 16px grid: the whole bowl is the gold eye |
| `apple-touch-icon.png` | `logo.svg` at 180px with square corners (iOS rounds them), for an iPhone's home screen |
| `loading.svg` | the "g" rising from ripples, shown while the app loads |
| `splash.svg` | an alligator at the surface, only its head above water, a gold "g" coin on its nose; on the welcome screen and in the README |
| `glen-books.svg`, `glen-wave.svg`, `glen-doze.svg`, `glen-puzzled.svg`, `glen-invite.svg` | Glen, from `scripts/brand/mascot.py --app` |

`loading.svg` and `splash.svg` carry the wordmark and tagline. Every "g" (logo, coin, wordmark) uses the logo's construction, never a font glyph, with the
same loop-to-tail gap: about 12% of the loop's height. The wordmark is outlined Nunito ExtraBold "money" plus that "g", from
`scripts/brand/wordmark.py`.

## Glen

The mascot, an upright bookkeeper gator. How he looks and where he may appear: [mascot.md](mascot.md). In the app today he:

- dozes on an empty To review list, and waves on the connect card before the first bank is connected;
- is puzzled on a bank connection that needs attention (its last sync failed, or reported trouble);
- greets at the top of Today, waving, or puzzled when a connection needs attention (hidden while the Ask Glen panel is open);
- waves on the first card of Year in review (hidden while the Ask Glen panel is open);
- is the face of Ask Glen: the welcome and no-model states, then small in the panel's header during a conversation (puzzled
  after a problem, hidden on short windows).
