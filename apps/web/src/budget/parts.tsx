/** Small pieces the list and the details share. */
import { money, type BudgetLine, type BudgetView } from "../api.ts";
import { cn } from "../ui/cn.ts";

export type Run = (cmd: Record<string, unknown>) => Promise<unknown>;

export const lineName = (line: { name: string; other: boolean }) => (line.other ? `${line.name}, other` : line.name);

/** "$102.00 over, on Visa debt": what became card debt, naming the card when there is one. */
export function overNote(amount: number, cardIds: string[], cards: BudgetView["cards"]) {
  const name = cardIds.length === 1 ? cards.find((c) => c.accountId === cardIds[0])?.name : undefined;
  return `${money(amount)} over, on ${name ?? "card"} debt`;
}

/** Under an envelope that is spending faster than its own past months (core's `ahead`). */
export const AHEAD_NOTE = "Ahead of usual";
export const aheadDetail = (a: NonNullable<BudgetLine["ahead"]>) => `Heading for ${money(a.heading)}, ${a.goal ? "goal" : "usually"} ${money(a.against)}`;

export function Bar({ value, of, tone }: { value: number; of: number; tone: "spent" | "negative" | "card" }) {
  const width = tone === "negative" ? 100 : of > 0 ? Math.max(0, Math.min(100, (value / of) * 100)) : 0;
  return (
    <span aria-hidden="true" className="tw:block tw:h-1.5 tw:overflow-hidden tw:rounded-full tw:bg-border">
      <span className={cn("tw:block tw:h-full", tone === "negative" ? "tw:bg-destructive" : tone === "card" ? "tw:bg-primary" : "tw:bg-warning")} style={{ width: `${width}%` }} />
    </span>
  );
}

/** How full an envelope's bar is, and in what color. */
export const lineBar = (line: BudgetLine) => ({
  value: line.spent,
  of: line.allocated ?? 0,
  tone: line.inUse && (line.available ?? 0) < 0 ? ("negative" as const) : ("spent" as const),
});

export const availableTone = (line: { available: number | null; inUse: boolean }) =>
  (line.available ?? 0) < 0 ? (line.inUse ? "tw:text-destructive" : "tw:text-muted-foreground") : "";

export const INPUT = "tw:w-full tw:min-w-0 tw:text-right tw:tabular-nums";
