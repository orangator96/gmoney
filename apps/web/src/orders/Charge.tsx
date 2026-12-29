import { money, type OrderCharge } from "../api.ts";
import { showDate } from "../dates.ts";
import { cn } from "../ui/cn.ts";
import { AccountName } from "./AccountName.tsx";

/** A card charge: its date, the account that paid and the amount, and the way to its transaction. */
export function Charge({ charge, open, className, stacked, digitsOnly }: { charge: Pick<OrderCharge, "transactionId" | "date" | "amount" | "account" | "accountLast4">; /** Where there's no room for the account's name: its digits alone, the name on the tooltip */ digitsOnly?: boolean; open: (id: string) => void; className?: string; /** On a phone the account sits against the amount; in the table, against the date. */ stacked?: boolean }) {
  return (
    <button type="button" className={cn("tw:m-0 tw:flex tw:w-full tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:text-sm tw:font-semibold tw:text-primary tw:tabular-nums", className)} onClick={() => open(charge.transactionId)} title="Open the transaction">
      <span className="tw:flex-none">{showDate(charge.date)}</span>
      <AccountName name={charge.account} last4={charge.accountLast4} className={cn("tw:flex-1", stacked && "tw:justify-end")} digitsOnly={digitsOnly} />
      <span className="tw:flex-none tw:whitespace-nowrap">{money(charge.amount)}</span>
    </button>
  );
}
