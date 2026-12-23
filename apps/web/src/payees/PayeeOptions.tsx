// The payee suggestions, shared by the add row and by changing a row's or the details' payee.
import type { ReactNode } from "react";
import type { PayeeInfo } from "../api.ts";

/** The payees offered for what's typed: up to six, names that start with it first, then the most used. Never a hidden one. */
export function matchPayees(payees: PayeeInfo[], typed: string): PayeeInfo[] {
  const t = typed.trim().toLowerCase();
  if (!t) return [];
  return payees
    .filter((x) => !x.hidden && x.name.toLowerCase().includes(t))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(t)) - Number(a.name.toLowerCase().startsWith(t)) || b.n - a.n)
    .slice(0, 6);
}

/** The payee with exactly this name, a hidden one included: typing its name uses it. */
export const payeeNamed = (payees: PayeeInfo[], name: string) => payees.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());

export interface PayeeOption {
  key: string;
  body: ReactNode;
  /** A line above it, for what isn't a payee. */
  apart?: boolean;
}

export function PayeeList({ id, options, hi, onHover, onChoose }: { id: string; options: PayeeOption[]; hi: number; onHover: (i: number) => void; onChoose: (i: number) => void }) {
  return (
    <div className="payee-list" role="listbox" id={id} aria-label="Payees">
      {options.map((o, i) => (
        <div
          key={o.key}
          role="option"
          aria-selected={i === hi}
          className={`${i === hi ? "hi" : ""} ${o.apart ? "apart" : ""}`.trim()}
          onMouseEnter={() => onHover(i)}
          // Before the field's blur, which would save what's typed.
          onMouseDown={(e) => {
            e.preventDefault();
            onChoose(i);
          }}
        >
          {o.body}
        </div>
      ))}
    </div>
  );
}
