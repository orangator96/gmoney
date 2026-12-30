// One order, opened from the list (boards OrderDetails, OrderDetailsPhone): what was bought and what paid for it.
import { useState } from "react";
import { money, type OrderCharge, type OrderListing } from "../api.ts";
import { showDate } from "../dates.ts";
import { OrderLink } from "../OrderLink.tsx";
import type { Run } from "../transactions/index.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Charge } from "./Charge.tsx";
import { ClosestMatch } from "./ClosestMatch.tsx";
import { FindTransaction } from "./FindTransaction.tsx";
import { GiftCard } from "./GiftCard.tsx";
import { storeName } from "./stores.ts";

const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div className={cn("tw:flex tw:justify-between tw:gap-3", strong ? "tw:font-bold" : "tw:text-muted-foreground")}>
    <span>{label}</span>
    <span className="tw:tabular-nums">{value}</span>
  </div>
);

export function OrderDetails({ order: o, seq, open, run, onFailed, canEdit, onClose }: { order: OrderListing; seq: number; open: (transactionId: string) => void; run: Run; onFailed: () => void; canEdit: boolean; onClose: () => void }) {
  const [finding, setFinding] = useState(false);
  // One charge of the user's takes all the items, so a second can't be made until that one is taken off.
  const canFind = canEdit && o.status !== "ignored" && !o.paidByGiftCard && o.items.length > 0 && !o.charges.some((c) => c.amount < 0 && (c.state === "accepted" || c.byHand));
  const takeOff = async (c: OrderCharge) => {
    if (!(await run({ type: "dismissOrderMatch", chargeId: c.chargeId, version: c.version }, "Order taken off"))) onFailed();
  };
  // A subtotal with a price missing would be wrong, so there is none then.
  const subtotal = o.items.length && o.items.every((i) => i.amount !== null) ? o.items.reduce((s, i) => s + i.amount!, 0) : null;
  return (
    <>
      <div className="tw:flex tw:items-start tw:gap-2">
        <div className="tw:min-w-0 tw:flex-1">
          <div className="tw:text-xl tw:font-bold">{storeName(o.retailer)}</div>
          {o.receipt ? (
            <div className="tw:text-muted-foreground">Receipt {showDate(o.date)}</div>
          ) : (
            <>
              <div className="tw:text-muted-foreground">Ordered {showDate(o.date)}</div>
              <OrderLink url={o.url} orderRef={o.orderRef} />
            </>
          )}
        </div>
        {o.total !== null && <div className="tw:text-xl tw:font-bold tw:tabular-nums">{money(o.total)}</div>}
        <Button variant="icon" size="icon" aria-label="Close" title="Close" onClick={onClose}>✕</Button>
      </div>
      {finding && canFind ? (
        <FindTransaction order={o} seq={seq} run={run} onDone={() => setFinding(false)} />
      ) : (
        <>
      <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:gap-2 tw:border-t tw:border-border tw:p-0 tw:pt-3">
        {o.items.map((item, n) => (
          <li key={n} className="tw:flex tw:justify-between tw:gap-3">
            <span className="tw:min-w-0 tw:break-words">
              {item.name}
              {item.quantity > 1 && <span className="tw:text-muted-foreground"> × {item.quantity}</span>}
            </span>
            {item.amount !== null && <span className="tw:flex-none tw:tabular-nums">{money(item.amount)}</span>}
          </li>
        ))}
      </ul>
      {(subtotal !== null || o.tax !== null || o.total !== null) && (
        <div className="tw:flex tw:flex-col tw:gap-1 tw:border-t tw:border-border tw:pt-3">
          {subtotal !== null && <Line label="Subtotal" value={money(subtotal)} />}
          {o.tax !== null && <Line label="Tax" value={money(o.tax)} />}
          {o.total !== null && <Line label="Total" value={money(o.total)} strong />}
          {!!o.giftCard && <Line label="Gift card" value={money(-o.giftCard)} />}
        </div>
      )}
      <div className="tw:flex tw:flex-col tw:gap-2 tw:border-t tw:border-border tw:pt-3">
        <div className="tw:font-semibold">Card charge</div>
        {[...o.charges].reverse().map((c) => (
          <div key={c.chargeId} className="tw:flex tw:flex-col tw:items-start tw:gap-1">
            <Charge charge={c} open={open} stacked />
            {canEdit && (
              <Button variant="outline" size="control" onClick={() => takeOff(c)}>
                Not this order
              </Button>
            )}
          </div>
        ))}
        {o.closest.map((m) => (
          <ClosestMatch key={m.chargeId} match={m} open={open} run={run} onFailed={onFailed} canEdit={canEdit} boxed />
        ))}
        {!o.charges.length && !o.closest.length && <div className="tw:text-muted-foreground">{o.paidByGiftCard ? "Paid with gift card" : "No match"}</div>}
        {canFind && (
          <Button variant={o.charges.length || o.closest.length ? "outline" : "primary"} size="control" className="tw:self-start" onClick={() => setFinding(true)}>
            Find transaction
          </Button>
        )}
        {canEdit && o.status !== "cancelled" && o.total !== null && <GiftCard order={o} run={run} onFailed={onFailed} />}
      </div>
        </>
      )}
    </>
  );
}
