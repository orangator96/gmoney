import { cn } from "../ui/cn.ts";

/**
 * The account a charge was paid from: its name, cut short when there's no room, then the last four digits, never cut.
 * No digits are added when the account has none, or its name already ends with them; then the name's own stay whole.
 */
export function AccountName({ name, last4, className, digitsOnly }: { name: string; last4: string | null; className?: string; digitsOnly?: boolean }) {
  // "Rewards Visa ...1234" is drawn in two parts, so that cutting the name short never takes its digits.
  const own = last4 ? new RegExp(`\\s*[^\\sA-Za-z]*${last4}\\)?$`).exec(name.trim()) : null;
  const head = own ? name.trim().slice(0, own.index) : name;
  // With no digits to show, the name stays however little room there is.
  const bare = digitsOnly && !!last4;
  return (
    <span className={cn("tw:flex tw:min-w-0 tw:items-baseline tw:font-normal tw:text-muted-foreground", !own && "tw:gap-1.5", className)} title={name}>
      {!bare && <span className="tw:min-w-0 tw:truncate">{head}</span>}
      {own ? <span className="tw:flex-none tw:whitespace-pre">{own[0]}</span> : last4 && <span className="tw:flex-none tw:whitespace-nowrap">••{last4}</span>}
    </span>
  );
}
