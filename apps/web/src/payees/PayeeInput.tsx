// The field a payee is changed in, on a row and in its details: the current name selected, the payees that match what's
// typed, and the way to the Payees page.
import { useEffect, useId, useRef, useState } from "react";
import { api, type PayeeInfo } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { go } from "../route.ts";
import { cn } from "../ui/cn.ts";
import { matchPayees, payeeNamed, PayeeList, type PayeeOption } from "./PayeeOptions.tsx";

export function PayeeInput(p: { current: string; /** The stored payee, where `current` words it differently. */ stored?: string | null; className?: string; onSave: (name: string) => void; onCancel: () => void }) {
  const id = useId();
  const [text, setText] = useState(p.current);
  const [typed, setTyped] = useState(false);
  const [hi, setHi] = useState(-1);
  const [payees, setPayees] = useState<PayeeInfo[]>([]);
  // Saved or given up: the blur that follows says nothing.
  const done = useRef(false);
  useEffect(() => {
    let live = true;
    api.payees().then(
      (list) => live && setPayees(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  const save = (name: string) => {
    if (done.current) return;
    done.current = true;
    p.onSave(name);
  };
  const cancel = () => {
    done.current = true;
    p.onCancel();
  };
  const manage = () => {
    // A half-typed name is dropped.
    cancel();
    go({ kind: "settings", section: "payees", id: payeeNamed(payees, p.stored ?? p.current)?.id });
  };

  const matches = typed ? matchPayees(payees, text) : [];
  const current = p.current.toLowerCase();
  const options: PayeeOption[] = [
    ...matches.map((m) => ({ key: m.id, body: <span className={m.name.toLowerCase() === current ? "tw:font-semibold" : undefined}>{m.name}</span> })),
    {
      key: "manage",
      apart: matches.length > 0,
      body: (
        <span className="tw:flex tw:items-center tw:gap-2 tw:font-semibold tw:text-primary">
          <Icon name="settings" size={14} />
          Manage payees
        </span>
      ),
    },
  ];
  const choose = (i: number) => (i < matches.length ? save(matches[i].name) : manage());

  return (
    <span className="payee-box tw:block tw:w-full tw:min-w-0">
      <input
        autoFocus
        aria-label="Payee"
        role="combobox"
        aria-expanded="true"
        aria-controls={id}
        aria-autocomplete="list"
        autoComplete="off"
        maxLength={100}
        className={cn("tw:h-7 tw:w-full tw:min-w-0 tw:py-0", p.className)}
        value={text}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          setTyped(true);
          setHi(-1);
        }}
        onBlur={() => save(text)}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setHi((hi + 1) % options.length);
          else if (e.key === "ArrowUp") setHi(hi <= 0 ? options.length - 1 : hi - 1);
          else if (e.key === "Enter") hi >= 0 ? choose(hi) : save(text);
          else if (e.key === "Tab" && !e.shiftKey && hi >= 0 && hi < matches.length) return void choose(hi);
          else if (e.key === "Escape") cancel();
          else return;
          e.preventDefault();
          e.stopPropagation(); // the table's keys, and a dialog around the field, leave these alone
        }}
      />
      <PayeeList id={id} options={options} hi={hi} onHover={setHi} onChoose={choose} />
    </span>
  );
}
