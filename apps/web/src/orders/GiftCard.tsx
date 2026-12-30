// Saying what a gift card paid of an order: a gift card charges no bank card, so no transaction shows it.
import { useState } from "react";
import { money, parseMoney, type OrderListing } from "../api.ts";
import type { Run } from "../transactions/index.ts";
import { Button } from "../ui/button.tsx";

export function GiftCard({ order: o, run, onFailed }: { order: OrderListing; run: Run; onFailed: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  /** Null for a pasted order the card paid nothing of: the store gave no total */
  const total = o.total;
  const charged = o.charges.some((c) => c.amount < 0 && (c.state === "accepted" || c.byHand));

  const save = async (amount: number | null) => {
    setBusy(true);
    setWhy(null);
    if (await run({ type: "setOrderGiftCard", orderId: o.id, amount, version: o.version }, amount === null ? "Gift card removed" : "Gift card saved")) setText(null);
    else onFailed();
    setBusy(false);
  };
  const submit = () => {
    const cents = parseMoney(text!);
    if (cents === null || cents < 0 || (total !== null && cents > total)) return setWhy(total === null ? "Enter an amount." : `Enter an amount up to ${money(total)}.`);
    void save(cents);
  };

  if (text === null) {
    return (
      <>
        <Button
          variant="outline"
          size="control"
          className="tw:self-start"
          onClick={() => (charged ? setWhy("This order has a card charge. Press Not this order on it first.") : setText(o.giftCard || total ? ((o.giftCard || total!) / 100).toFixed(2) : ""))}
        >
          {o.giftCard ? "Change gift card amount" : "Paid with gift card"}
        </Button>
        {why && <p role="alert" className="tw:m-0 tw:text-muted-foreground">{why}</p>}
      </>
    );
  }
  return (
    <form className="tw:flex tw:flex-col tw:gap-2" onSubmit={(e) => (e.preventDefault(), submit())}>
      <label className="tw:flex tw:items-center tw:justify-between tw:gap-3">
        Gift card paid
        <input className="tw:w-28 tw:min-w-0 tw:text-right tw:tabular-nums" inputMode="decimal" value={text} autoFocus onChange={(e) => setText(e.target.value)} />
      </label>
      {why && <p role="alert" className="tw:m-0 tw:text-destructive">{why}</p>}
      <div className="tw:flex tw:gap-2">
        <Button variant="primary" size="control" type="submit" disabled={busy}>
          Save
        </Button>
        <Button variant="outline" size="control" type="button" onClick={() => (setText(null), setWhy(null))}>
          Cancel
        </Button>
        {o.giftCardByUser !== null && (
          <Button variant="outline" size="control" type="button" className="tw:ml-auto" disabled={busy} onClick={() => save(null)}>
            Remove
          </Button>
        )}
      </div>
    </form>
  );
}
