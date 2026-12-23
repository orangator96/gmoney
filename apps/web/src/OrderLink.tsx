import { cn } from "./ui/cn.ts";

/** An order number: opens that order at the store, in a new tab. */
export function OrderLink(p: { url: string; orderRef: string; className?: string }) {
  return (
    <a className={cn("tw:flex tw:w-fit tw:items-center tw:gap-1 tw:whitespace-nowrap tw:text-xs tw:text-primary tw:tabular-nums tw:no-underline tw:pointer-coarse:relative tw:pointer-coarse:after:absolute tw:pointer-coarse:after:inset-x-0 tw:pointer-coarse:after:-inset-y-3.5", p.className)} href={p.url} target="_blank" rel="noreferrer">
      {p.orderRef}
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tw:flex-none">
        <path d="M14 5h5v5M19 5l-8 8M18 14v5H5V6h5" />
      </svg>
    </a>
  );
}
