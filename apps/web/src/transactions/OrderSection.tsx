// The details panel's Order section (board AmazonDetails): what this charge paid for, then the order's other charges.
import { money, type OrderItem, type TransactionOrder } from "../api.ts";
import { showDate } from "../dates.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import type { Run } from "./types.ts";

export function OrderSection({ order, run, canEdit }: { order: TransactionOrder; run: Run; canEdit: boolean }) {
  return (
    <section aria-label="Order" className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:p-3">
      {order.orders.map((o) => (
        <div key={o.id} className="tw:flex tw:flex-col tw:gap-2">
          <div className="tw:flex tw:items-center tw:gap-2">
            <h3 className="tw:m-0 tw:flex-1 tw:text-xs tw:font-semibold tw:text-muted-foreground">Order {showDate(o.date)}</h3>
            <a className="tw:flex tw:items-center tw:gap-1 tw:text-xs tw:font-semibold tw:text-primary tw:tabular-nums tw:no-underline" href={o.url} target="_blank" rel="noreferrer">
              {o.orderRef}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 5h5v5M19 5l-8 8M18 14v5H5V6h5" />
              </svg>
            </a>
          </div>
          <Items items={o.items} />
          {o.otherCharges.map((c) => (
            <div key={c.transactionId} className="tw:flex tw:flex-col tw:gap-1 tw:border-t tw:border-border tw:pt-2">
              <div className="tw:flex tw:gap-2 tw:text-xs tw:font-semibold tw:text-muted-foreground">
                <span className="tw:flex-1">
                  {c.amount < 0 ? "Also charged" : "Refunded"} {showDate(c.date)}
                </span>
                <span className="tw:tabular-nums">{money(c.amount)}</span>
              </div>
              <Items items={c.items} quiet />
            </div>
          ))}
        </div>
      ))}
      {canEdit && (
        <Button variant="link" className="tw:self-start" onClick={() => run({ type: "dismissOrderMatch", chargeId: order.chargeId, version: order.version }, "Order taken off")}>
          Not this order
        </Button>
      )}
    </section>
  );
}

function Items({ items, quiet }: { items: OrderItem[]; quiet?: boolean }) {
  return (
    <>
      {items.map((i, n) => (
        <div key={n} className={cn("tw:flex tw:gap-2", quiet && "tw:text-muted-foreground")}>
          <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={i.name}>
            {i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name}
          </span>
          <span className="tw:tabular-nums">{money(i.amount)}</span>
        </div>
      ))}
    </>
  );
}
