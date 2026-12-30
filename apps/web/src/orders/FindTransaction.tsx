// Picking the transaction that paid for an order (board OrderDetails, Find transaction).
import { useEffect, useState } from "react";
import { api, money, type OrderListing, type OrderTransaction } from "../api.ts";
import { showDate } from "../dates.ts";
import { Icon } from "../Icons.tsx";
import type { Run } from "../transactions/index.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { AccountName } from "./AccountName.tsx";

/** How far the row is from the order, said before it's attached: the difference is shared across the items. */
function difference(amount: number, order: OrderListing): string | null {
  // With part on a gift card, the bank row is compared with what's left for the card.
  const byCard = !!order.giftCard && order.cardPart !== null;
  const want = byCard ? order.cardPart : order.total;
  if (want === null) return null;
  const more = -amount - want;
  return more === 0 ? "Same amount" : `${money(Math.abs(more))} ${more > 0 ? "more" : "less"} than ${byCard ? "the card part" : "the order"}`;
}

export function FindTransaction({ order, seq, run, onDone }: { order: OrderListing; seq: number; run: Run; onDone: () => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<OrderTransaction[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Bumped when a command was refused, to ask again. */
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let live = true;
    api.orderTransactions(order.id, text).then(
      (list) => live && (setRows(list), setFailed(null)),
      (e) => live && setFailed((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [order.id, text, seq, again]);

  const attach = async (row: OrderTransaction) => {
    setBusy(true);
    if (await run({ type: "matchOrder", orderId: order.id, transactionId: row.transactionId, version: row.version }, "Order attached")) return onDone();
    setBusy(false);
    setAgain((n) => n + 1);
  };

  return (
    <div className="tw:flex tw:flex-col tw:gap-2 tw:border-t tw:border-border tw:pt-3">
      {/* At the top: under a long list of rows, a way back is out of sight. */}
      <div className="tw:flex tw:items-center tw:gap-1">
        <Button variant="icon" size="icon" className="tw:-ml-2" aria-label="Back to order" title="Back to order" onClick={onDone}>
          <Icon name="back" size={20} />
        </Button>
        <div className="tw:font-semibold">Find transaction</div>
      </div>
      <input type="search" className="tw:w-full tw:min-w-0" aria-label="Search payee or amount" placeholder="Search payee or amount" value={text} onChange={(e) => setText(e.target.value)} />
      {failed && <p role="alert" className="tw:m-0 tw:text-destructive">{failed}</p>}
      {!rows && !failed && <div className="tw:text-muted-foreground">Loading…</div>}
      {rows && !rows.length && <div className="tw:text-muted-foreground">Nothing matches</div>}
      {!!rows?.length && (
        <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:overflow-hidden tw:rounded-lg tw:border tw:border-border tw:p-0">
          {rows.map((row) => {
            const off = difference(row.amount, order);
            return (
              <li key={row.transactionId} className="tw:flex tw:items-center tw:gap-2 tw:border-t tw:border-border tw:px-3 tw:py-2 tw:first:border-t-0">
                <div className="tw:min-w-0 tw:flex-1">
                  <div className="tw:truncate tw:font-semibold" title={row.payee}>
                    {row.payee}
                  </div>
                  <div className="tw:flex tw:gap-1 tw:text-xs tw:text-muted-foreground">
                    <span className="tw:flex-none tw:tabular-nums">{showDate(row.date)} ·</span>
                    <AccountName name={row.account} last4={row.accountLast4} digitsOnly />
                  </div>
                  {off && <div className={cn("tw:text-xs", off === "Same amount" ? "tw:font-semibold tw:text-primary" : "tw:text-muted-foreground")}>{off}</div>}
                </div>
                <span className="tw:flex-none tw:tabular-nums">{money(row.amount)}</span>
                <Button variant="outline" size="control" disabled={busy} onClick={() => attach(row)}>
                  Attach
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
