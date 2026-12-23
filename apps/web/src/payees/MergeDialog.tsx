// Merge payees into one (board PayeesMerge): which name to keep, and a field that adds another.
import { useState } from "react";
import { num, type PayeeInfo } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Modal } from "../ui/modal.tsx";
import { PayeeList } from "./PayeeOptions.tsx";

const mostUsed = (list: PayeeInfo[]) => [...list].sort((a, b) => b.n - a.n)[0];

export function MergeDialog(p: { payees: PayeeInfo[]; chosen: string[]; phone: boolean; onClose: () => void; onMerge: (from: PayeeInfo[], into: PayeeInfo) => Promise<void> }) {
  const [ids, setIds] = useState(p.chosen);
  const [keep, setKeep] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [hi, setHi] = useState(0);
  const [busy, setBusy] = useState(false);
  const list = ids.map((id) => p.payees.find((x) => x.id === id)).filter((x): x is PayeeInfo => !!x);
  const into = list.find((x) => x.id === keep) ?? mostUsed(list);
  const t = text.trim().toLowerCase();
  // Hidden ones too: a payee put out of sight is often the duplicate.
  const found = t
    ? p.payees
        .filter((x) => !ids.includes(x.id) && x.name.toLowerCase().includes(t))
        .sort((a, b) => b.n - a.n)
        .slice(0, 6)
    : [];
  const add = (i: number) => {
    if (!found[i]) return;
    setIds([...ids, found[i].id]);
    setText("");
  };
  const submit = async () => {
    if (list.length < 2 || busy) return;
    setBusy(true);
    await p.onMerge(
      list.filter((x) => x.id !== into.id),
      into,
    );
  };
  const title = list.length < 2 ? "Merge payees" : `Merge ${list.length} payees`;
  const button = (
    <Button variant="primary" size="control" className={p.phone ? "tw:h-11 tw:w-full" : undefined} disabled={list.length < 2 || busy} onClick={submit}>
      Merge
    </Button>
  );
  const close = (
    <Button variant="icon" size="icon" className="tw:size-11 tw:flex-none" aria-label="Close" onClick={p.onClose}>
      <Icon name="close" size={20} />
    </Button>
  );
  return (
    <Modal label={title} locked={busy} onClose={p.onClose} className={p.phone ? "phone-full" : undefined}>
      <div className={cn("modal tw:flex tw:flex-col tw:text-sm", p.phone ? "tw:p-0!" : "tw:w-[440px]! tw:gap-3")}>
        {p.phone ? (
          <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-1 tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
            {close}
            <h2 className="tw:m-0 tw:text-xl tw:font-bold">Merge payees</h2>
          </div>
        ) : (
          <div className="tw:flex tw:items-center tw:justify-between">
            <h2 className="tw:m-0 tw:text-xl tw:font-bold">{title}</h2>
            {close}
          </div>
        )}
        <div className={cn("tw:flex tw:flex-col tw:gap-3", p.phone && "tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:p-4")}>
          <fieldset className="tw:m-0 tw:border-0 tw:p-0">
            <legend className="tw:mb-1 tw:p-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">Name to keep</legend>
            <div className="tw:overflow-hidden tw:rounded-lg tw:border tw:border-border tw:bg-card">
              {list.map((x) => (
                <label key={x.id} className="tw:flex tw:min-h-[45px] tw:cursor-pointer tw:items-center tw:gap-3 tw:border-b tw:border-border tw:px-3 tw:last:border-b-0">
                  <input type="radio" name="keep" className="tw:m-0 tw:size-4 tw:flex-none tw:accent-primary" checked={x.id === into?.id} onChange={() => setKeep(x.id)} />
                  <span className={cn("tw:min-w-0 tw:flex-1 tw:break-words", x.id === into?.id && "tw:font-semibold")}>{x.name}</span>
                  <span className="tw:text-muted-foreground tw:tabular-nums">{num(x.n)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="tw:relative">
            <label className="tw:flex tw:h-8 tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:border-input tw:bg-card tw:px-3 tw:text-muted-foreground tw:focus-within:border-primary tw:pointer-coarse:h-11">
              <Icon name="search" size={14} />
              <input
                aria-label="Add a payee"
                placeholder="Add a payee"
                role="combobox"
                aria-expanded={found.length > 0}
                aria-controls="merge-add"
                autoComplete="off"
                className="tw:w-full tw:min-w-0 tw:border-0 tw:bg-transparent tw:p-0 tw:text-foreground tw:outline-none"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setHi(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && found.length) setHi((hi + 1) % found.length);
                  else if (e.key === "ArrowUp" && found.length) setHi((hi - 1 + found.length) % found.length);
                  else if (e.key === "Enter") add(hi);
                  else if (e.key === "Escape" && text) setText("");
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                }}
              />
            </label>
            {found.length > 0 && <PayeeList id="merge-add" hi={hi} onHover={setHi} onChoose={add} options={found.map((x) => ({ key: x.id, body: x.name }))} />}
          </div>
        </div>
        {p.phone ? (
          <div className="tw:flex-none tw:border-t tw:border-border tw:bg-card tw:p-4">{button}</div>
        ) : (
          <div className="tw:flex tw:justify-end tw:gap-2">
            <Button variant="ghost" size="control" onClick={p.onClose}>
              Cancel
            </Button>
            {button}
          </div>
        )}
      </div>
    </Modal>
  );
}
