import { useEffect, useRef, useState } from "react";
import { api, type AiModelInfo, type AiProvider } from "../api.ts";
import { priceLabel } from "../modelPrice.ts";
import { sameModel } from "./aiText.tsx";

// ----- the model picker: searchable, with prices where the provider reports them -----

/** Live model lists with prices, fetched once per provider while the page is open (they carry no user data). */
const modelInfoCache = new Map<string, Promise<AiModelInfo[]>>();
const loadModelInfo = (providerId: string) => {
  let p = modelInfoCache.get(providerId);
  if (!p) {
    p = api
      .aiModels(providerId)
      .then((r) => r.info)
      .catch(() => {
        modelInfoCache.delete(providerId);
        return [];
      });
    modelInfoCache.set(providerId, p);
  }
  return p;
};

type PickerItem = { id: string; why?: string; price: string | null; typed?: boolean };

/** OpenRouter lists hundreds of models, so the list filters as you type. A name the list doesn't have can still be typed and kept with Enter. */
export function ModelPicker({ provider, value, onChange, disabled, title, id }: { provider: AiProvider | undefined; value: string | null; onChange: (model: string | null) => void; disabled?: boolean; title?: string; id?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [info, setInfo] = useState<AiModelInfo[] | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const moved = useRef(false);
  const pid = provider?.id;
  useEffect(() => {
    setInfo(null);
    if (!pid) return;
    let live = true;
    loadModelInfo(pid).then((r) => live && setInfo(r));
    return () => {
      live = false;
    };
  }, [pid]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const byId = new Map((info ?? []).map((m) => [m.id, m]));
  const ids = [...new Set([...(provider?.models ?? []), ...(info ?? []).map((m) => m.id)])].sort();
  const sug = (provider?.suggested ?? []).flatMap((x) => {
    const m = ids.find((i) => sameModel(i, x.model));
    return m ? [{ id: m, why: x.why }] : [];
  });
  const q = query.trim().toLowerCase();
  const item = (m: string, why?: string): PickerItem => ({ id: m, why, price: priceLabel(byId.get(m)) });
  const items: PickerItem[] = q ? ids.filter((m) => m.toLowerCase().includes(q)).map((m) => item(m)) : [...sug.map((s) => item(s.id, s.why)), ...ids.filter((m) => !sug.some((s) => s.id === m)).map((m) => item(m))];
  const typed = query.trim();
  const shown = items.slice(0, 200);
  // A name the list doesn't have can still be used: it is offered as the last row (the only one when nothing matches).
  if (typed && !ids.includes(typed)) shown.push({ id: typed, price: null, typed: true });
  const choose = (m: string | null) => {
    setOpen(false);
    setQuery("");
    if ((m ?? null) !== (value ?? null)) onChange(m);
  };
  const listId = `${id ?? "model"}-list`;
  const current = value ? priceLabel(byId.get(value)) : null;
  return (
    <div className="model-picker">
      <input
        id={id}
        role="combobox"
        aria-label="Model"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        title={title}
        placeholder={ids.length ? `Search ${ids.length} models` : "model name"}
        value={open ? query : (value ?? "")}
        onFocus={() => {
          moved.current = false;
          setOpen(true);
          setQuery("");
          setActive(0);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery("");
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.max(0, Math.min(a + 1, shown.length - 1)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moved.current = true;
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            // Nothing typed and no arrow pressed: Enter just closes, rather than switching to the first model.
            if ((typed || moved.current) && shown[active]) choose(shown[active].id);
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {!open && current && <span className="model-price sub">{current === "free" ? "free" : `${current} per million tokens`}</span>}
      {open && (
        <ul className="model-list" id={listId} role="listbox" ref={listRef}>
          {shown.length === 0 && <li className="sub empty">This provider didn't list any models. Type a model name and press Enter.</li>}
          {shown.map((m, i) => (
            <li
              key={m.id}
              id={`${listId}-${i}`}
              data-i={i}
              role="option"
              aria-selected={m.id === value}
              className={`${i === active ? "active" : ""}${!q && sug.length > 0 && i === sug.length ? " first-all" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(m.id)}
            >
              <span className="grow">
                {m.typed ? `Use “${m.id}”` : m.id}
                {m.typed && <span className="sub"> · not in the provider's list</span>}
                {m.why && <span className="sub"> · suggested, {m.why}</span>}
              </span>
              {m.price && <span className="sub">{m.price}</span>}
            </li>
          ))}
          {items.length > 200 && <li className="sub empty">{items.length - 200} more: keep typing to narrow it down.</li>}
        </ul>
      )}
    </div>
  );
}
