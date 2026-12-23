// The details panel's Order section (board AmazonDetails): what this charge paid for, then the order's other charges.
import { useState } from "react";
import { money, type OrderItem, type TransactionOrder } from "../api.ts";
import { showDate } from "../dates.ts";
import { PHONE, useMedia } from "../layout.ts";
import { OpenLink, OrderLink } from "../OrderLink.tsx";
import { CandidateActions } from "../orders/ClosestMatch.tsx";
import { orderLabel } from "../orders/stores.ts";
import { go, linkProps } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import type { Run } from "./types.ts";

const ALL_ORDERS = { kind: "orders", tab: "all" } as const;

export function OrderSection({ order, run, canEdit }: { order: TransactionOrder; run: Run; canEdit: boolean }) {
  const phone = useMedia(PHONE);
  return (
    <section aria-label="Order" className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:p-3">
      {order.orders.map((o) => (
        <div key={o.id} className="tw:flex tw:flex-col tw:gap-2">
          <div className="tw:flex tw:items-center tw:gap-2">
            <h3 className="tw:m-0 tw:flex-1 tw:text-xs tw:font-semibold tw:text-muted-foreground">
              {o.receipt ? orderLabel(o) : `Order ${showDate(o.date)}`}
            </h3>
            {!o.receipt && <OrderLink url={o.url} orderRef={o.orderRef} className="tw:font-semibold" />}
          </div>
          {o.partial && <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">Paid for some of these</p>}
          <Items items={o.items} first={o.receipt ? FIRST : undefined} />
          <Tax order={o} />
          {o.otherCharges.map((c) => (
            <div key={c.transactionId} className="tw:flex tw:flex-col tw:gap-1 tw:border-t tw:border-border tw:pt-2">
              <div className="tw:flex tw:gap-2 tw:text-xs tw:font-semibold tw:text-muted-foreground">
                <span className="tw:flex-1">
                  {c.amount < 0 ? "Also charged" : "Refunded"} {showDate(c.date)}
                </span>
                <span className="tw:tabular-nums">{money(c.amount)}</span>
              </div>
              {/* Which items each part paid for isn't known: don't list the whole order again under each. */}
              {!(o.partial && c.items.length === o.items.length) && <Items items={c.items} quiet />}
            </div>
          ))}
          {/* Only the invoice can be read, so no link for orders that don't have one. Copying it is a computer job. */}
          {canEdit && !phone && o.url?.includes("print.html") && o.items.some((i) => i.amount === null) && (
            <div className="tw:flex tw:items-center tw:gap-2 tw:border-t tw:border-border tw:pt-2 tw:text-sm tw:text-muted-foreground">
              <span className="tw:flex-1">To add prices, copy the order's page and paste it here.</span>
              <OpenLink url={o.url!} label="Open this order's page" />
            </div>
          )}
        </div>
      ))}
      <a className="tw:self-start tw:text-sm tw:font-semibold tw:text-primary tw:no-underline" {...linkProps(ALL_ORDERS, () => go(ALL_ORDERS))}>
        All orders
      </a>
      {canEdit && (
        <Button variant="link" className="tw:self-start" onClick={() => run({ type: "dismissOrderMatch", chargeId: order.chargeId, version: order.version }, "Order taken off")}>
          Not this order
        </Button>
      )}
    </section>
  );
}

/** An order offered for a row already decided. It isn't the row's order until attached. */
export function PossibleOrder({ order, run, canEdit, onFailed }: { order: TransactionOrder; run: Run; canEdit: boolean; onFailed: () => void }) {
  return (
    <section aria-label="Possible order" className="tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-dashed tw:border-input tw:p-3">
      {order.orders.map((o) => (
        <div key={o.id} className="tw:flex tw:flex-col tw:gap-2">
          <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-x-2">
            <h3 className="tw:m-0 tw:flex-1 tw:whitespace-nowrap tw:text-xs tw:font-semibold tw:text-muted-foreground">Possible order · {o.receipt ? orderLabel(o) : showDate(o.date)}</h3>
            {!o.receipt && <OrderLink url={o.url} orderRef={o.orderRef} className="tw:font-semibold" />}
          </div>
          {o.partial && <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">Paid for some of these</p>}
          <Items items={o.items} first={o.receipt ? FIRST : undefined} />
          <Tax order={o} />
        </div>
      ))}
      {canEdit && <CandidateActions key={`${order.chargeId}:${order.version}`} chargeId={order.chargeId} version={order.version} run={run} onFailed={onFailed} />}
    </section>
  );
}

/** A receipt's prices are before tax. */
function Tax({ order: o }: { order: TransactionOrder["orders"][number] }) {
  if (!o.receipt || !o.tax || o.partial) return null;
  return (
    <div className="tw:flex tw:gap-2 tw:border-t tw:border-border tw:pt-2 tw:text-muted-foreground">
      <span className="tw:flex-1">Tax</span>
      <span className="tw:tabular-nums">{money(o.tax)}</span>
    </div>
  );
}

/** A receipt can run long: this many of its items show until asked for the rest. */
const FIRST = 5;

function Items({ items, quiet, first }: { items: OrderItem[]; quiet?: boolean; first?: number }) {
  const [all, setAll] = useState(false);
  // One more item costs no more room than the link would.
  const cut = first !== undefined && !all && items.length > first + 1;
  return (
    <>
      {(cut ? items.slice(0, first) : items).map((i, n) => (
        <div key={n} className={cn("tw:flex tw:gap-2", quiet && "tw:text-muted-foreground")}>
          <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={i.name}>
            {i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name}
          </span>
          {i.amount != null && <span className="tw:tabular-nums">{money(i.amount)}</span>}
        </div>
      ))}
      {cut && (
        <Button variant="link" className="tw:self-start" onClick={() => setAll(true)}>
          Show all {items.length}
        </Button>
      )}
    </>
  );
}
