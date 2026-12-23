// One payee: its name (the field), the bank descriptions renamed to it, its transactions, Merge and Hide.
import { useRef, useState } from "react";
import { num, type PayeeInfo } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";

export function PayeeDetails(p: {
  payee: PayeeInfo;
  phone: boolean;
  canEdit: boolean;
  onClose: () => void;
  /** Resolves to false when the name wasn't taken, so the field goes back. */
  onRename: (name: string) => Promise<boolean>;
  onTransactions: () => void;
  onMerge: () => void;
  onHide: () => void;
}) {
  const { payee } = p;
  const [name, setName] = useState(payee.name);
  const cancelled = useRef(false);
  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const next = name.trim();
    if (!next || next === payee.name) return setName(payee.name);
    if (!(await p.onRename(next))) setName(payee.name);
  };
  const actions = p.canEdit && (
    <div className={cn("tw:flex tw:gap-2", p.phone && "tw:flex-none tw:border-t tw:border-border tw:bg-card tw:p-4")}>
      <Button variant="outline" size="control" className="tw:flex-1 tw:justify-center tw:pointer-coarse:h-11" onClick={p.onMerge}>
        Merge…
      </Button>
      <Button variant="outline" size="control" className="tw:flex-1 tw:justify-center tw:pointer-coarse:h-11" onClick={p.onHide}>
        {payee.hidden ? "Show" : "Hide"}
      </Button>
    </div>
  );
  const field = p.canEdit ? (
    <input
      aria-label="Payee name"
      maxLength={100}
      className="tw:w-full tw:min-w-0 tw:rounded-lg tw:border tw:border-input tw:bg-card tw:px-3 tw:py-1 tw:text-xl tw:font-bold"
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          // Or the same press reaches the button that the "Merge into …?" question puts focus on.
          e.preventDefault();
          e.currentTarget.blur();
        }
        else if (e.key === "Escape") {
          cancelled.current = true;
          setName(payee.name);
          e.currentTarget.blur();
          e.preventDefault(); // the dialog around it stays open
          e.stopPropagation();
        }
      }}
    />
  ) : (
    <h2 className="tw:m-0 tw:min-w-0 tw:flex-1 tw:text-xl tw:font-bold tw:break-words">{payee.name}</h2>
  );
  const body = (
    <>
      {payee.descriptions.length > 0 && (
        <div className="tw:flex tw:flex-col tw:gap-1">
          <h3 className="tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">Bank descriptions</h3>
          <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:gap-1 tw:rounded-lg tw:bg-sidebar tw:p-3 tw:font-mono tw:text-xs">
            {payee.descriptions.map((d) => (
              <li key={d} className="tw:break-words">
                {d}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Button variant="link" size="none" className="tw:self-start tw:text-sm tw:font-semibold tw:text-primary tw:pointer-coarse:min-h-11" onClick={p.onTransactions}>
        {num(payee.n)} {payee.n === 1 ? "transaction" : "transactions"} ›
      </Button>
    </>
  );
  if (p.phone)
    return (
      <div className="modal tw:flex tw:flex-col tw:p-0! tw:text-sm">
        <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
          <Button variant="icon" size="icon" className="tw:size-11" aria-label="Back" onClick={p.onClose}>
            <Icon name="back" size={20} />
          </Button>
        </div>
        <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-4 tw:overflow-y-auto tw:p-4">
          {field}
          {body}
        </div>
        {actions}
      </div>
    );
  return (
    <aside aria-label="Payee details" className="tw:sticky tw:top-[68px] tw:flex tw:max-h-[calc(100vh-80px)] tw:flex-col tw:gap-4 tw:self-start tw:overflow-y-auto tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:p-4 tw:text-sm">
      <div className="tw:flex tw:items-center tw:gap-2">
        {field}
        <Button variant="icon" size="control" className="tw:flex-none" aria-label="Close details" onClick={p.onClose}>
          <Icon name="close" size={16} />
        </Button>
      </div>
      {body}
      {actions}
    </aside>
  );
}
