/** How a goal is written on screen. */
import { money, type BudgetGoal } from "../api.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jun 2027" for a day of that month. */
export const monthName = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

function rhythm(n: number | null, unit: "day" | "week" | "month" | "payday") {
  if (unit === "payday") return "each paycheck";
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

/** The line under a category's name: "$100.00 every month · automatic", "$1,500.00 · by Jun 2027". */
export function goalSummary({ goal, auto, overdue }: BudgetGoal) {
  const what = goal.kind === "every" ? `${money(goal.amount)} ${rhythm(goal.n, goal.unit)}` : overdue ? `${money(goal.amount)} · was due ${monthName(goal.month)}` : `${money(goal.amount)} · by ${monthName(goal.month)}`;
  return auto ? `${what} · automatic` : what;
}
