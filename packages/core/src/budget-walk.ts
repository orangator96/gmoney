/**
 * The walk (docs/specs/2026-12-24-envelopes, "Going over" and "Cards"): envelopes and card envelopes together, a day at
 * a time. Pure arithmetic on what it is given; budget.ts reads the rows. Nothing is stored, so the same rows give the
 * same answer in any order of arrival. A day with an `adjust` move is walked in parts, by when things were recorded.
 */

/** Something that happened on a day, with when it was recorded. */
export interface At {
  date: string;
  createdAt: string;
}

export interface WalkEnvelope {
  usedFrom: string;
  /** From `usedFrom` through this day a card purchase is taken in full and makes no debt: To distribute paid. */
  usedOn: string | null;
}

/** A purchase (positive) or refund (negative) of an envelope that is in use. */
export interface Spending extends At {
  /** The transaction. */
  id: string;
  envelope: string;
  account: string;
  amount: number;
}

/** What a card's rows do apart from envelopes in use. */
export interface CardFlow extends At {
  id: string;
  card: string;
  /** `brought`: spending To distribute paid. `refund`: its refunds. `payment`: money that lowers the card's balance. */
  kind: "brought" | "refund" | "payment";
  amount: number;
  /** The envelope the row is filed in, when it is one that didn't take it. */
  envelope?: string;
}

export interface CardTransfer extends At {
  id: string;
  /** The card that is paid, and the one that paid it. */
  to: string;
  from: string;
  amount: number;
}

export interface WalkMove extends At {
  /** An envelope or card, or null for To distribute. */
  from: { envelope: string } | { card: string } | null;
  to: { envelope: string } | { card: string } | null;
  amount: number;
  adjust: boolean;
}

export interface WalkInput {
  envelopes: Map<string, WalkEnvelope>;
  spending: Spending[];
  cards: string[];
  flows: CardFlow[];
  transfers: CardTransfer[];
  moves: WalkMove[];
  /** Every change to what each card owes: a positive amount is more owed. */
  owed: (At & { card: string; amount: number })[];
  budgetingOn: string | null;
}

/** One part of a day for an envelope. `left` after = `left` before + put + changed − spent + onDebt − toCard. */
export interface EnvelopeStep {
  date: string;
  left: number;
  put: number;
  changed: number;
  spent: number;
  /** What became card debt, less what refunds took off it. */
  onDebt: number;
  /** Refunded to a card that had already been paid: the category doesn't get it. */
  toCard: number;
  /** Which cards took debt. */
  debtCards: string[];
  /** `onDebt` by card. */
  debtByCard: Map<string, number>;
}

export interface CardStep {
  date: string;
  left: number;
  over: number;
  /** What purchases brought, and what payments and refunds took. */
  filled: number;
  paid: number;
  put: number;
  changed: number;
  /** For the card's details. By envelope: what its purchases and refunds here changed of what is set aside, and what of its purchases became debt. */
  envelopes: Map<string, { set: number; debt: number }>;
  /** What refunds of spending To distribute paid took from what is set aside. */
  refunded: number;
  /** What each balance transfer brought (positive) or took. */
  transfers: { id: string; other: string; amount: number }[];
  /** Paid or moved out on a day up to budgeting's first that the envelope didn't have: To distribute paid. */
  dropped: number;
  /** What went back to To distribute because the card owed less than was set aside. */
  returned: number;
}

export interface Walked {
  envelopes: Map<string, EnvelopeStep[]>;
  cards: Map<string, CardStep[]>;
}

interface Slot {
  date: string;
  spending: Spending[];
  flows: CardFlow[];
  transfers: CardTransfer[];
  moves: WalkMove[];
  adjusts: WalkMove[];
  owed: WalkInput["owed"];
}

/** The days in order, each cut at its `adjust` moves. */
function slots(input: WalkInput): Slot[] {
  const cuts = new Map<string, string[]>();
  for (const m of input.moves) if (m.adjust) (cuts.get(m.date) ?? cuts.set(m.date, []).get(m.date)!).push(m.createdAt);
  for (const [date, list] of cuts) cuts.set(date, [...new Set(list)].sort());
  const out = new Map<string, Slot & { part: number }>();
  const slot = (x: At) => {
    const times = cuts.get(x.date);
    let part = 0;
    while (times && part < times.length && times[part]! < x.createdAt) part++;
    const key = `${x.date} ${String(part).padStart(4, "0")}`;
    return out.get(key) ?? out.set(key, { date: x.date, part, spending: [], flows: [], transfers: [], moves: [], adjusts: [], owed: [] }).get(key)!;
  };
  for (const s of input.spending) slot(s).spending.push(s);
  for (const f of input.flows) slot(f).flows.push(f);
  for (const t of input.transfers) slot(t).transfers.push(t);
  for (const o of input.owed) slot(o).owed.push(o);
  for (const m of input.moves) (m.adjust ? slot(m).adjusts : slot(m).moves).push(m);
  return [...out.keys()].sort().map((k) => out.get(k)!);
}

const sumBy = <T>(list: T[], key: (x: T) => string, value: (x: T) => number) => {
  const out = new Map<string, number>();
  for (const x of list) out.set(key(x), (out.get(key(x)) ?? 0) + value(x));
  return out;
};

export function walk(input: WalkInput): Walked {
  const envelopes = new Map<string, EnvelopeStep[]>();
  const cards = new Map<string, CardStep[]>();
  const left = new Map<string, number>();
  const cardAt = new Map(input.cards.map((c) => [c, { left: 0, over: 0, owed: 0 }]));
  /** What each envelope has put on each card as debt and not yet had refunded or paid off. */
  const debt = new Map<string, Map<string, number>>();
  const isCard = new Set(input.cards);

  for (const slot of slots(input)) {
    const date = slot.date;
    const day = new Map<string, EnvelopeStep>();
    const env = (id: string) =>
      day.get(id) ?? day.set(id, { date, left: 0, put: 0, changed: 0, spent: 0, onDebt: 0, toCard: 0, debtCards: [], debtByCard: new Map() }).get(id)!;
    const cardDay = new Map<string, CardStep>();
    const card = (id: string) =>
      cardDay.get(id) ?? cardDay.set(id, { date, left: 0, over: 0, filled: 0, paid: 0, put: 0, changed: 0, envelopes: new Map(), refunded: 0, transfers: [], dropped: 0, returned: 0 }).get(id)!;
    const share = (account: string, envelope: string) => {
      const by = card(account).envelopes;
      return by.get(envelope) ?? by.set(envelope, { set: 0, debt: 0 }).get(envelope)!;
    };
    const has = (id: string) => left.get(id) ?? 0;
    const add = (id: string, amount: number) => left.set(id, has(id) + amount);

    const payments = sumBy(slot.flows.filter((f) => f.kind === "payment"), (f) => f.card, (f) => f.amount);
    const movedOut = new Map<string, number>();
    const movedIn = new Map<string, number>();

    // 1. Money put in and moved out.
    for (const m of slot.moves) {
      for (const [end, sign] of [[m.to, 1], [m.from, -1]] as const) {
        if (!end) continue;
        if ("envelope" in end) {
          if (!input.envelopes.has(end.envelope)) continue;
          add(end.envelope, sign * m.amount);
          env(end.envelope).put += sign * m.amount;
        } else if (isCard.has(end.card)) {
          const map = sign > 0 ? movedIn : movedOut;
          map.set(end.card, (map.get(end.card) ?? 0) + m.amount);
          card(end.card).put += sign * m.amount;
        }
      }
    }

    // 2. Bank accounts: purchases out, refunds back. It may go below zero.
    for (const s of slot.spending) {
      if (isCard.has(s.account)) continue;
      add(s.envelope, -s.amount);
      env(s.envelope).spent += s.amount;
    }

    // 3. Refunds on a card, first against the envelope's own purchases on that card that day.
    const onCards = new Map<string, Map<string, number>>();
    for (const s of slot.spending) {
      if (!isCard.has(s.account)) continue;
      const by = onCards.get(s.envelope) ?? onCards.set(s.envelope, new Map()).get(s.envelope)!;
      by.set(s.account, (by.get(s.account) ?? 0) + s.amount);
      env(s.envelope).spent += s.amount;
    }
    const brought = new Map<string, number>();
    const returned = new Map<string, number>();
    const bring = (map: Map<string, number>, id: string, amount: number) => map.set(id, (map.get(id) ?? 0) + amount);
    // What each card still has set aside to give back: what it had, less the day's payments and money moved out.
    const spare = new Map(input.cards.map((c) => [c, Math.max(cardAt.get(c)!.left - (payments.get(c) ?? 0) - (movedOut.get(c) ?? 0), 0)]));
    for (const id of [...onCards.keys()].sort()) {
      for (const [account, net] of [...onCards.get(id)!].sort(([a], [b]) => a.localeCompare(b))) {
        if (net >= 0) continue;
        let refund = -net;
        const owedByMe = debt.get(id)?.get(account) ?? 0;
        const off = Math.min(owedByMe, refund);
        if (off) {
          debt.get(id)!.set(account, owedByMe - off);
          env(id).onDebt -= off;
          env(id).debtByCard.set(account, (env(id).debtByCard.get(account) ?? 0) - off);
          refund -= off;
        }
        const back = Math.min(refund, spare.get(account)!);
        spare.set(account, spare.get(account)! - back);
        add(id, back);
        bring(returned, account, back);
        share(account, id).set -= back;
        env(id).toCard += refund - back;
      }
    }

    // 4. Card purchases take what the envelope has above zero; the rest is debt on that card.
    for (const id of [...onCards.keys()].sort()) {
      const e = input.envelopes.get(id)!;
      const paidByDistribute = e.usedOn !== null && date <= e.usedOn;
      for (const [account, net] of [...onCards.get(id)!].sort(([a], [b]) => a.localeCompare(b))) {
        if (net <= 0) continue;
        const taken = paidByDistribute ? net : Math.min(Math.max(has(id), 0), net);
        add(id, -taken);
        bring(brought, account, taken);
        const rest = net - taken;
        share(account, id).set += taken;
        if (rest) {
          share(account, id).debt += rest;
          const by = debt.get(id) ?? debt.set(id, new Map()).get(id)!;
          by.set(account, (by.get(account) ?? 0) + rest);
          env(id).onDebt += rest;
          env(id).debtCards.push(account);
          env(id).debtByCard.set(account, (env(id).debtByCard.get(account) ?? 0) + rest);
        }
      }
    }

    // The cards.
    for (const f of slot.flows) if (f.kind === "brought") bring(brought, f.card, f.amount);
    for (const c of input.cards) {
      const s = cardAt.get(c)!;
      const fill = brought.get(c) ?? 0;
      s.left += fill;
      const put = movedIn.get(c) ?? 0;
      const repaid = Math.min(put, s.over);
      s.over -= repaid;
      s.left += put - repaid;
      const out = (payments.get(c) ?? 0) + (movedOut.get(c) ?? 0);
      const taken = Math.min(out, s.left);
      s.left -= taken;
      // Up to the day budgeting began, To distribute has paid and there is nothing to cover.
      const owes = input.budgetingOn !== null && date > input.budgetingOn;
      if (owes) s.over += out - taken;
      const refunds = slot.flows.filter((f) => f.card === c && f.kind === "refund").reduce((n, f) => n + f.amount, 0);
      const fromMoney = Math.min(refunds, Math.max(s.left - (returned.get(c) ?? 0), 0));
      const back = (returned.get(c) ?? 0) + fromMoney;
      s.left -= Math.min(back, s.left);
      if (fill || out || put || back) {
        const d = card(c);
        d.refunded += fromMoney;
        if (!owes) d.dropped += out - taken;
        d.filled += fill;
        d.paid += (payments.get(c) ?? 0) + back;
      }
    }
    // 5. A transfer hands what is left of the paid card's envelope to the other card's.
    for (const t of [...slot.transfers].sort((a, b) => a.to.localeCompare(b.to) || a.id.localeCompare(b.id))) {
      const paid = cardAt.get(t.to)!;
      const moved = Math.min(paid.left, t.amount);
      paid.left -= moved;
      cardAt.get(t.from)!.left += moved;
      card(t.to).transfers.push({ id: t.id, other: t.from, amount: -moved });
      card(t.from).transfers.push({ id: t.id, other: t.to, amount: moved });
    }
    // 6. Never more than is owed: the rest pays off what it is over, then goes back to To distribute.
    for (const o of slot.owed) cardAt.get(o.card)!.owed += o.amount;
    for (const c of input.cards) {
      const s = cardAt.get(c)!;
      const extra = s.left - Math.max(s.owed, 0);
      if (extra <= 0) continue;
      s.left -= extra;
      const repaid = Math.min(extra, s.over);
      s.over -= repaid;
      card(c).returned += extra - repaid;
    }
    // Debt that was paid off is gone for good.
    for (const by of debt.values()) {
      for (const [account, amount] of by) {
        const s = cardAt.get(account)!;
        const now = Math.max(s.owed - s.left, 0);
        if (amount > now) by.set(account, now);
      }
    }

    // What a change shouldn't have moved. On a card this sets what is left and what it is over apart: money in adds to
    // what is left, money out takes from it and then puts the card over, and a move from a card to itself lowers what
    // it is over.
    for (const m of slot.adjusts) {
      if (m.from && m.to && "card" in m.from && "card" in m.to && m.from.card === m.to.card) {
        const s = cardAt.get(m.from.card);
        if (s) s.over -= Math.min(m.amount, s.over);
        if (s) card(m.from.card);
        continue;
      }
      for (const [end, sign] of [[m.to, 1], [m.from, -1]] as const) {
        if (!end) continue;
        if ("envelope" in end) {
          if (!input.envelopes.has(end.envelope)) continue;
          add(end.envelope, sign * m.amount);
          env(end.envelope).changed += sign * m.amount;
        } else if (isCard.has(end.card)) {
          const s = cardAt.get(end.card)!;
          if (sign > 0) s.left += m.amount;
          else {
            const taken = Math.min(m.amount, s.left);
            s.left -= taken;
            s.over += m.amount - taken;
          }
          card(end.card).changed += sign * m.amount;
        }
      }
    }

    for (const [id, step] of day) {
      step.left = has(id);
      (envelopes.get(id) ?? envelopes.set(id, []).get(id)!).push(step);
    }
    for (const [id, step] of cardDay) {
      const s = cardAt.get(id)!;
      step.left = s.left;
      step.over = s.over;
      (cards.get(id) ?? cards.set(id, []).get(id)!).push(step);
    }
  }
  return { envelopes, cards };
}
