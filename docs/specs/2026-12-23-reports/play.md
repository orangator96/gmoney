# Motion, and Play

Designed-by: Claude Opus 5.6. Approved by the owner on 12/23/2026 from a working drawing, `docs/mockups/reports-motion.html` (open it in a browser; made-up numbers). It settles how things move. Where its
look differs, the boards are right.

## Motion

- When dates, accounts or a category change, or a report opens, shapes and figures glide from what they were to what they are: 300 to 500ms, slow at both ends. A new change starts from where things are now.
- Choosing a category: its slice grows into the whole ring, then splits into what's inside; the bars become that category's. Coming back runs the other way.
- **At rest every number is real.** Figures in between are only ever seen moving.
- With `prefers-reduced-motion`, nothing glides: every change is one step.
- Nothing waits for motion: a click during it works, and the new page's text is there for a screen reader at once.

How the motion is built, and why:

- React draws the new state at once; `apps/web/src/reports/glide.ts` then moves what is marked from where it was, by
  changing the DOM. Safari can't animate a path's shape with CSS, and nothing has to render on each frame.
- Going into a category, the slices inside it start within its slice and take over the ring in one motion, their colors
  coming out of its color; coming back, the slice draws back to its place. Money flow's streams grow from nothing when
  they are new.
- What doesn't glide: tiles, on Today and under Glen's answers; percentages and What changed's "More than" amount,
  which are written their own way; and What changed's chart of steps on a wide screen, which draws its steps again, one
  after another ([what-changed.md](what-changed.md)).

## Play

On In and out (inside a category and on the large ring too) and Money flow (inside a category too): a play button, a bar to drag, *Adding up* or *One at a time*, and the speed. Not on tiles or What changed.

- **It plays the report's own dates**, whatever they are, up to today, step by step through the interval drawn (on Money flow, which has no "By", Automatic's). A range with fewer than 4 intervals up to today plays by day; a single day has no player. For playing by day the page asks for the report once more with `by=day`, and
  the bars are days while it plays. At more than 62 days it plays by week.
- **Smooth:** one position moves at a constant speed from start to end, and the bar and every chart read it on each frame. The length is 0.9 seconds a step (1.1 one at a time), at least 6 and at most 16 seconds, at normal speed.
  - *Adding up:* the finished intervals and the matching part of the next one. Its bars fill from pale to solid, and in a stacked bar all pieces fill together.
  - *One at a time:* each interval holds for a third of its time, then glides into the next. The others' bars are pale.
- **Speed:** one small button that reads "1×" and steps through 1×, 2×, 4×, ¼× and ½× on each click. It works while playing, without a jump, and is remembered on this device. Its name is "Speed, 1×". With reduced motion it changes how long each interval stays.
- **Dragging** follows the finger with a short glide. On letting go, on pause and when switching between the two, it settles on the nearest whole interval.
- The label under the bar names the days shown: "to Aug 31", or "Aug 1–31". At the end the report is back as it was, and pressing play starts over.
- **Steady:** while playing, the scale is that of the largest moment, and the order, colors and what is in "Other" are those of the whole range. The ring is a gray circle when nothing was spent.
- **Below zero** in an interval: no slice and no stream; its label keeps the minus amount. In Money flow those amounts come in on the left as one stream, "Refunded", and "More out than in" comes and goes as needed, so the sides stay equal. Those are the top categories, and with All levels, in money out, an inner
  category below zero too: its siblings stay, its parent is as thick as they are, and its amount joins "Refunded"
  ([money-flow.md](money-flow.md)). With All levels off, and for payees and money in, while one of them is below zero in
  what is drawn, its parent has no streams to that column, since the parent's own amount already has the refund in it; they fade out and back. A payer below zero stays on the right as "…, returned", as in
  [money-flow.md](money-flow.md).
- In Money flow small light dots run along the streams while it plays, and stop with it.
- The payees' ring and column move with their categories.
- Clicking a bar still shows that interval's list; the player doesn't change that. The position isn't in the address. Changing the dates ends playing.
- It plays from the report it already has: `periods` on every line and payee ([ring.md](ring.md)). No requests while it moves.
- **Keyboard and screen readers:** the bar is a slider whose value is its label, arrow keys move one interval, and Play and Pause are one button that changes its name. Steps aren't announced while it plays.
- **Reduced motion:** Play shows one interval a second, without gliding.
- It must stay smooth on a phone: 60 frames a second is the aim, at 62 intervals. React doesn't render on each frame; the shapes are changed directly.

How the player is built, and why:

- The position lives outside React, so that nothing renders on each frame: each page paints it onto what React drew, by
  the glide's keys, and puts it all back at the end.
- While it plays, Money flow holds every stream there can be at any moment ("Refunded", "More out than in", "Not spent",
  a returned payment), sized for the moment with the most; the others take no room to speak of and are hidden.
- Money flow with **All levels** finds each parent's width, and what joins "Refunded", at every position, from the deepest
  level up.
- The figures beside a chosen category ("A month", its share) stay the whole range's, as does the table.

## Tests

1. The position to amounts, as a plain function: ends, whole intervals, halfway, one interval, an empty one, one below zero. At a whole interval the amounts equal the report's to the cent.
2. Settling, for both ways of playing. Which step is used: 1, 2, 10, 62 and 63 days, 3 and 4 months, a range that ends after today.
3. The two sides of Money flow are equal at 50 positions of generated data with refunds and a returned payment, and each parent's streams to the next column add up to it, or it has none, with a refund in an inner category and from a payee.
   With All levels, an inner category below zero leaves its siblings drawn.
4. Changing the speed keeps the position.
