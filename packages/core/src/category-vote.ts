// Which of a payee's categories a row gets, when its past has more than one (design/categories.md, "The vote").

/** A reviewed row of the payee, as the vote reads it. */
export interface Vote {
  categoryId: string;
  cents: number;
  account: string;
}

/** The guess to start from has this much. A row just like the one asked about adds 1, so one row never overrules it. */
const HEAD_START = 1.1;
/** What is left of the head start when none of that category's rows go the same way (money in or out). */
const NOT_SEEN_THIS_WAY = 0.2;
/** Width, in log amount, of "the same amount": 2% apart counts a little over half, 5% very little. */
const SAME = 0.02;
/** Any amount of the same order counts too, up to this much of a vote, over a width of about double or half. */
const ROUGH = 0.8;
const ROUGH_SHARE = 0.1;
const OTHER_ACCOUNT = 0.2;
const OTHER_DIRECTION = 0.02;
/** How much of a vote's weight is left after one newer row just like it. */
const OLDER = 0.63;
/** The most rows read, the newest. */
const MOST = 300;

const bell = (x: number, width: number) => Math.exp((-x * x) / (2 * width * width));
const logAmount = (cents: number) => Math.log(Math.max(1, Math.abs(cents)));

function likeness(r: Vote, x: Omit<Vote, "categoryId">): number {
  const apart = logAmount(r.cents) - logAmount(x.cents);
  const amount = (1 - ROUGH_SHARE) * bell(apart, SAME) + ROUGH_SHARE * bell(apart, ROUGH);
  return amount * (r.account === x.account ? 1 : OTHER_ACCOUNT) * (Math.sign(r.cents) === Math.sign(x.cents) ? 1 : OTHER_DIRECTION);
}

/**
 * Each row votes for its category with its likeness to `x`: near amount, same account, same direction. Newer rows like
 * `x` make older ones count less, so a change of category takes over, while rows unlike it age nothing. The guess to
 * start from (`startId`) has a head start, so only several rows can overrule it. `rows` are oldest first. The
 * confidence is the winner's share of all the votes.
 */
export function voteCategory(rows: Vote[], x: Omit<Vote, "categoryId">, startId: string): { categoryId: string; confidence: number } {
  const seen = rows.some((r) => r.categoryId === startId && Math.sign(r.cents) === Math.sign(x.cents));
  const votes = new Map([[startId, seen ? HEAD_START : HEAD_START * NOT_SEEN_THIS_WAY]]);
  let newer = 0;
  for (const r of rows.slice(-MOST).reverse()) {
    const like = likeness(r, x);
    votes.set(r.categoryId, (votes.get(r.categoryId) ?? 0) + like * OLDER ** newer);
    newer += like;
  }
  const [[categoryId, most]] = [...votes].sort((a, b) => b[1] - a[1]);
  const all = [...votes.values()].reduce((a, b) => a + b, 0);
  return { categoryId, confidence: Math.round((most / all) * 100) / 100 };
}
