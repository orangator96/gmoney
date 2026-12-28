/** Moving money between To distribute, envelopes and cards: the Move money dialog and both kinds of Cover. */
import { useState, type FormEvent } from "react";
import { money, parseMoney, type BudgetView } from "../api.ts";
import { localToday } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import { lineName, type Run } from "./parts.tsx";

/** "td" for To distribute, "c:" and a category, or "a:" and a card's account. */
export type EndKey = string;
export interface End {
  key: EndKey;
  name: string;
  /** What it has: To distribute's number, or what is available. */
  has: number;
  /** A card that owes more than is set aside for it says by how much. */
  debt?: number;
}

const toEnd = (key: EndKey) => (key === "td" ? null : key.startsWith("c:") ? { categoryId: key.slice(2) } : { accountId: key.slice(2) });

export function ends(view: BudgetView): End[] {
  return [
    { key: "td", name: view.budgeting ? "To distribute" : "Available", has: view.toDistribute.amount },
    ...view.lines.filter((l) => l.kind === "envelope" && !l.hidden).map((l) => ({ key: `c:${l.categoryId}`, name: lineName(l), has: l.available ?? 0 })),
    ...view.cards.map((c) => ({ key: `a:${c.accountId}`, name: c.name, has: c.available, debt: c.debt })),
  ];
}

export function MoveForm(p: {
  view: BudgetView;
  run: Run;
  from: EndKey;
  to: EndKey;
  amount: number;
  /** What to fill in when another place to move to is picked. */
  amountFor?: (to: EndKey) => number;
  /** Which of the two ends the person can change. */
  choose: { from?: (end: End) => boolean; to?: (end: End) => boolean };
  verb: string;
  /** What the end being covered is short by, so the form can say what is left of it. */
  short?: number;
  onDone: () => void;
  /** After the money has moved, not on Cancel. */
  onMoved?: (to: EndKey, cents: number) => void;
}) {
  const all = ends(p.view);
  const [from, setFrom] = useState(p.from);
  const [to, setTo] = useState(p.to);
  const filled = (cents: number) => (cents > 0 ? (cents / 100).toFixed(2) : "");
  const [amount, setAmount] = useState(filled(p.amount));
  const pickTo = (key: EndKey) => {
    setTo(key);
    if (p.amountFor) setAmount(filled(p.amountFor(key)));
  };
  const cents = parseMoney(amount);
  const source = all.find((e) => e.key === from);
  const ok = cents !== null && cents > 0 && from !== to;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    const done = await p.run({ type: "moveMoney", from: toEnd(from), to: toEnd(to), amount: cents, date: localToday(), lastMoveId: p.view.lastMoveId });
    if (done === undefined) return;
    p.onMoved?.(to, cents);
    p.onDone();
  };
  const pick = (label: string, value: EndKey, set: (v: EndKey) => void, allowed: (end: End) => boolean) => (
    <Field label={label}>
      <select aria-label={label} className="tw:w-full tw:min-w-0" value={value} onChange={(e) => set(e.target.value)}>
        {all.filter((e) => e.key === value || allowed(e)).map((e) => (
          <option key={e.key} value={e.key}>
            {e.name}, {money(e.debt && e.has >= 0 ? e.debt : e.has)}
            {e.debt && e.has >= 0 ? " debt" : ""}
          </option>
        ))}
      </select>
    </Field>
  );
  const leaves = p.short !== undefined ? (cents !== null && cents < p.short ? `leaves ${money(cents - p.short)}` : "") : source && cents !== null && from !== "td" ? `leaves ${money(source.has - cents)}` : "";

  return (
    <form className="tw:flex tw:flex-col tw:gap-2 tw:text-sm" onSubmit={(e) => void save(e)}>
      {p.choose.from && pick("From", from, setFrom, p.choose.from)}
      {p.choose.to && pick("To", to, pickTo, p.choose.to)}
      <Field label="Amount">
        <input aria-label="Amount" inputMode="decimal" autoFocus className="tw:w-28 tw:text-right tw:tabular-nums" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <span className="tw:text-muted-foreground">{leaves}</span>
      </Field>
      <div className="tw:flex tw:justify-end tw:gap-2">
        <Button type="button" variant="ghost" size="control" onClick={p.onDone}>Cancel</Button>
        <Button type="submit" variant="primary" size="control" disabled={!ok}>{p.verb}</Button>
      </div>
    </form>
  );
}
