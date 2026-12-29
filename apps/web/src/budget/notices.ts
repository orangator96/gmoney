/**
 * Overages on cards that a person hasn't answered yet, on Budget and Today. What was covered or answered with OK is kept
 * per card and day with their budget settings, so neither is asked for again.
 */
import type { BudgetSettings, BudgetView } from "../api.ts";

export type Notice = BudgetView["wentOver"][number];
type Days = Record<string, number>;

export function budgetNotices(view: BudgetView, settings: BudgetSettings, change: (patch: Partial<BudgetSettings>) => void) {
  /** What was covered or OK'd of this month's overages, by card and the day they happened. */
  const answered = (w: Notice): Record<string, Days> => {
    const seen = settings.seen[w.categoryId];
    return seen?.month === w.date.slice(0, 7) ? seen.cards : {};
  };
  const answer = (w: Notice, cards: Record<string, Days>) =>
    change({ seen: { ...settings.seen, [w.categoryId]: { month: w.date.slice(0, 7), cards: { ...answered(w), ...cards } } } });
  const whole = (days: { date: string; amount: number }[]) => Object.fromEntries(days.map((d) => [d.date, d.amount]));
  const unanswered = (days: { date: string; amount: number }[], seen: Days = {}) => days.map((d) => ({ date: d.date, amount: Math.max(d.amount - (seen[d.date] ?? 0), 0) }));
  // What is left to answer: nothing covered or OK'd before is asked for again.
  const notices = view.wentOver.flatMap((w) => {
    const seen = answered(w);
    const cards = w.cards.map((c) => ({ ...c, amount: unanswered(c.days, seen[c.accountId]).reduce((n, d) => n + d.amount, 0) })).filter((c) => c.amount > 0);
    return cards.length ? [{ ...w, cards, amount: cards.reduce((n, c) => n + c.amount, 0) }] : [];
  });
  return {
    notices,
    ok: (w: Notice) => answer(w, Object.fromEntries(view.wentOver.find((v) => v.categoryId === w.categoryId)!.cards.map((c) => [c.accountId, whole(c.days)]))),
    /** A part covered answers the oldest days first. */
    covered: (w: Notice, accountId: string, cents: number) => {
      const card = view.wentOver.find((v) => v.categoryId === w.categoryId)?.cards.find((c) => c.accountId === accountId);
      if (!card) return;
      const seen: Days = { ...answered(w)[accountId] };
      let left = cents;
      for (const d of unanswered(card.days, seen)) {
        const take = Math.min(d.amount, left);
        if (take) seen[d.date] = (seen[d.date] ?? 0) + take;
        left -= take;
      }
      answer(w, { [accountId]: seen });
    },
  };
}
