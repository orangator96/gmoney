// What a row and the split guess say when a store order stands behind a charge (boards AmazonReview, AmazonDetails),
// and the mark for an order only offered to it.
import { money, type ReviewProposal, type Tx } from "../api.ts";
import { cn } from "../ui/cn.ts";

export const Box = ({ size, width = 1.8 }: { size: number; width?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tw:flex-none">
    <path d="M4 8l8-4 8 4v8l-8 4-8-4z" />
    <path d="M4 8l8 4 8-4M12 12v8" />
  </svg>
);

/** The names bought, in the place of the bank's description, which stays on the line's tooltip and in details. */
export function OrderNames({ t, className }: { t: Tx; className?: string }) {
  return (
    <span className={cn("order-names tw:flex tw:items-center tw:gap-1", className)} title={t.bank_description ?? undefined}>
      <Box size={12} />
      <span className="tw:min-w-0 tw:truncate">{t.store_order!.items.join(" · ")}</span>
    </span>
  );
}

export const hasOrderNames = (t: Tx) => !!t.store_order?.items.length;

/**
 * A split that's only suggested, as the category cell and the details panel say it; null when there is none to show.
 * One from an order may hold parts with no category: they are named first, so a cut-off label never hides them.
 */
export function splitGuess(t: Tx, sp: ReviewProposal | undefined) {
  if (!sp?.parts || t.splits.length || t.category_id || t.approved || t.tracking) return null;
  const order = sp.origin.kind === "order";
  const parts = sp.parts.map((x) => ({ name: x.categoryPath?.split(" › ").pop() ?? (order ? "Uncategorized" : "?"), known: !!x.categoryId, amount: x.amount }));
  const unfilled = order && parts.some((x) => !x.known);
  const shown = unfilled ? [...parts].sort((a, b) => Number(a.known) - Number(b.known)) : parts;
  const detail = shown.map((x) => `${x.name} ${money(x.amount)}`).join(", ");
  const why = unfilled
    ? `Split from your order: ${detail}. Approve or S to fill it in.`
    : `Split ${order ? "from your order" : "guessed by Glen"}: ${detail}. Approve to keep it, S to adjust.`;
  // Parts that all read the same are said once, with how many: "Uncategorized · Uncategorized" tells nothing.
  const names = shown.map((x) => x.name);
  const label = names.length > 1 && new Set(names).size === 1 ? `Split into ${names.length} · ${names[0]}` : names.join(" · ");
  return { order, unfilled, label, why };
}

/** A store order is offered for this row, which was already decided: opens the details, where it's attached. */
export function PossibleOrderMark({ onOpen, look = "both", className }: { onOpen: () => void; /** The phone shows both; the table's Category column has room for the words on a wide window, else for the box alone */ look?: "both" | "words" | "box"; className?: string }) {
  return (
    <button
      type="button"
      className={cn("tw:m-0 tw:flex tw:flex-none tw:cursor-pointer tw:items-center tw:gap-1 tw:whitespace-nowrap tw:rounded-full tw:border tw:border-dashed tw:border-warning tw:bg-warning-soft tw:py-0 tw:text-xs tw:font-semibold tw:text-warning", look === "both" ? "tw:px-2" : "tw:px-1.5", className)}
      title="An order may belong here"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      {look !== "words" && <Box size={12} />}
      <span className={look === "box" ? "sr-only" : undefined}>Order?</span>
    </button>
  );
}
