# The gmoney mascot: Glen, the bookkeeper gator

Glen is an upright, friendly alligator dressed as an old-time bookkeeper. He keeps an eye on your money, the same idea as the
gold eye in the logo and the gator watching from the swamp on the splash.

![Poses: keeping the books, hi with the coin, puzzled, nothing to review](mascot/sheet.png)

This is the house style: flat colors, one outline weight, one soft shading tone, drawn in code by `scripts/brand/mascot.py`
(`--app` writes the transparent versions the web app uses). An illustrator could later redraw Glen from this brief.

## Look

| Part | What it is |
| --- | --- |
| Head | Three-quarter view, turned toward the viewer. Two eye bumps on a compact skull, a clear step down to a long, flat-topped snout with near-parallel top and bottom, ending in a broad rounded tip with a raised nostril knob. |
| Eyes | Gold with a vertical slit and a small highlight: the logo's eye. |
| Mouth | A closed smile that curls up at the back corner and rises a little toward the tip. Pale lower jaw. No teeth. |
| Body | Stocky and round, pale belly, ridges down the back and along a thick tail, short legs with wide feet. The body turns with the head: the far side (left) is in shade and slightly smaller, the near leg is in front. |
| Arms and hands | Sleeves with a few elbow folds; simple mitten hands with two finger creases and tiny dark claw tips. When he holds something, the fingers go behind it and the thumb comes round the front. |
| Eyeshade | A bookkeeper's green eyeshade: a band round the head over the eye bumps and a short solid green bill with a gold edge, sitting above the eyes, never covering them. |
| Sweater | Long-sleeved, worn and wrapping all the way round him: big gold argyle diamonds on oatmeal with faint green lines, V-neck and brown buttons on the turned front (the head casts a soft shadow on the neckline), solid oatmeal sleeves, ribbed cuffs, and a ribbed hem at the waist that curves round his belly. |
| Props | A brown leather ledger with gold corners and a gold label carrying the logo's "g"; a gold "g" coin; a cream invitation with a gold inner line and the logo (only in the QR code of an invite). |

## Colors

| Use | Hex |
| --- | --- |
| Hide | #7fb563 (shade #5f9450, snout top #93c776) |
| Belly and jaw | #dce8ad |
| Outline | #2a4f27, one weight everywhere (2.5 at the sketches' 300 × 400 size) |
| Eyes, coin, trims | gold #e3b341 (edge #b8862a) |
| Eyeshade | bill #2f8a5e, band #1f4d3f, gold edge |
| Sweater | oatmeal #e6dcc0, diamonds #e3c26e, sleeves #ddd0ac, ribbing #cfc19a / #d8cca9 |
| Ledger | brown leather #7a4f22, spine #5c3a18 |

## Rules

- Always friendly, even when puzzled: smiling, never menacing, no teeth, no snarl, no claws raised.
- Nothing sporty: no jersey, numbers, helmet, football, pom-poms, "chomp" arm gesture or sideline poses. He is a
  bookkeeper, not a team mascot, and must never resemble the Florida Gators' mascots or marks.
- Never orange and blue, anywhere in his outfit or props.
- His name is Glen. The "G" matches gmoney; he needs no money pun.
- Original art only: the coin and ledger carry the gmoney "g", drawn with the logo's construction.

## Motion

Each pose carries its own CSS animation inside the SVG, so it plays even where the app shows it as a plain `<img>`:
he breathes slowly in every pose; reading, his eyes scan across the page and he blinks; holding the coin, his arm waves
from the shoulder, the coin glints and he blinks; puzzled, his head tilts back and forth under a bobbing question mark;
dozing, his head nods and the "z"s float up and fade. Motion stays
small and slow, and everything holds still for people who ask for reduced motion.

## Where he appears

- README, docs and the GitHub social card.
- Moments in the app: empty states (dozing when nothing needs review), success (holding up the coin when the review
  queue is clear or a sync finishes), errors and 404s, release notes.
- Not in the app's chrome: the logo, favicon and loading screen stay the simple "g" mark.
- How often: never more than one Glen on a screen, but not rare either. He shows up wherever a moment benefits from
  warmth or explanation: welcomes, empty and all-done states, success, gentle problems such as overspending or a failed
  sync, and suggestions. He stays off dense working views (the transaction table), out of toasts, and is never
  decoration for its own sake.

## Open

- More poses: cheering for a cleared queue.
