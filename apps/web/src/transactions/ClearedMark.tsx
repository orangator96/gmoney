import { useCanEdit } from "../access.ts";
import type { Tx } from "../api.ts";
import { cn } from "../ui/cn.ts";
import type { Run } from "./types.ts";

type BankState = "uncleared" | "pending" | "cleared" | "reconciled";

const WORDS: Record<BankState, string> = { uncleared: "Uncleared", pending: "Pending", cleared: "Cleared", reconciled: "Reconciled" };

/**
 * Where the bank is with a row, as a letter in a circle (docs/mockups/ClearedMarks, B): outlined C uncleared, dashed P
 * pending, filled C cleared, and a lock once reconciled. `labeled` adds the word, where there's no "Bank" column to read.
 */
export function BankMark({ state, labeled }: { state: BankState; labeled?: boolean }) {
  return (
    <span className="tw:inline-flex tw:items-center tw:gap-2">
      {state === "reconciled" ? (
        <svg className="bank-mark tw:flex-none" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            "bank-mark tw:box-border tw:inline-flex tw:size-[18px] tw:flex-none tw:items-center tw:justify-center tw:rounded-full tw:border tw:text-[11px] tw:leading-none tw:font-bold",
            state === "cleared" ? "tw:border-success tw:bg-success tw:text-card" : "tw:border-muted-foreground tw:text-secondary-foreground",
            state === "pending" && "tw:border-dashed",
            "tw:in-[button:hover]:ring-2 tw:in-[button:hover]:ring-input",
          )}
        >
          {state === "pending" ? "P" : "C"}
        </span>
      )}
      {labeled && <span className="tw:text-sm tw:text-foreground">{WORDS[state]}</span>}
    </span>
  );
}

/**
 * The Bank column. Uncleared and cleared are buttons; pending (not posted yet) and reconciled (locked) can't be changed
 * here.
 */
export function ClearedMark({ t, run, labeled }: { t: Tx; run: Run; labeled?: boolean }) {
  const canEdit = useCanEdit();
  const state: BankState = t.cleared === "reconciled" ? "reconciled" : t.pending ? "pending" : t.cleared === "cleared" ? "cleared" : "uncleared";
  const still = (label: string, title: string) => (
    <span className="clr-mark" role="img" title={title} aria-label={label}>
      <BankMark state={state} labeled={labeled} />
    </span>
  );
  if (state === "reconciled") return still("Reconciled", "Reconciled");
  if (state === "pending") return still("Pending at the bank", "Pending at the bank: not posted yet, and the amount may change");
  if (!canEdit) return still(WORDS[state], WORDS[state]);
  const on = state === "cleared";
  const title = on ? "Cleared: click to mark uncleared" : "Uncleared: click to mark cleared";
  return (
    <button
      type="button"
      className="clr-mark"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        run({ type: "setCleared", id: t.id, version: t.version, cleared: on ? "uncleared" : "cleared" });
      }}
    >
      <BankMark state={state} labeled={labeled} />
    </button>
  );
}
