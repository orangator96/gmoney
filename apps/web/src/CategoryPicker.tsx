import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { categoryLabel as pathOf, shortCategoryLabel, type Category } from "./api.ts";
import { Icon } from "./Icons.tsx";
import { checkNewCategory, parentChoices, parseNewCategory, splitPath, underOptions, type NewCategory } from "./categoryPaths.ts";

/** `next`: go on to the next row. Picking never approves. */
export type PickOpts = { next?: boolean };
type PickerOption = { id: string | null; label: string; full: string; accountId?: string; /** "Transfer" for a whole selection. */ bulkTransfer?: true; /** A new category can go inside it. */ holds?: boolean };
/** The accounts a row can be a transfer with, its direction, and what picking one does. */
export type TransferChoice = { accounts: { id: string; name: string }[]; outflow: boolean; onPick: (accountId: string, opts: PickOpts) => void };

/**
 * The "Under:" step of making a category from a picker: Top level or any visible category by path, type to filter,
 * starting on `parentId`. Enter creates, Tab creates and moves on,
 * Escape goes back. A refusal shows here, in the popover.
 */
function NewCategoryStep(p: {
  categories: Category[];
  name: string;
  parentId: string | null;
  /** Start with this typed, on the offer to make it as a new top-level parent. */
  newParent?: string;
  error?: string | null;
  onCreate: (parentId: string | null, opts: PickOpts, newParent?: string) => void;
  onBack: () => void;
}) {
  const [query, setQuery] = useState(p.newParent ?? "");
  const options = useMemo(() => underOptions(p.categories, query), [query, p.categories]);
  const [hi, setHi] = useState(() => Math.max(0, options.findIndex((o) => (p.newParent ? !!o.newParent : o.id === p.parentId && !o.newParent))));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else setHi(0);
  }, [query]);
  const go = (i: number, opts: PickOpts) => {
    const o = options[i];
    if (o) p.onCreate(o.id, opts, o.newParent);
  };
  return (
    <div className="picker-step">
      <h4>New category “{p.name}”</h4>
      <p className="under">Under:</p>
      <input
        autoFocus
        aria-label="Under"
        placeholder="Top level, or type to find a category"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setHi(Math.min(options.length - 1, hi + 1));
          else if (e.key === "ArrowUp") setHi(Math.max(0, hi - 1));
          else if (e.key === "Enter") go(hi, {});
          else if (e.key === "Tab" && !e.shiftKey) go(hi, { next: true });
          else if (e.key === "Escape") p.onBack();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <ul role="listbox" aria-label="Under">
        {options.map((o, i) => (
          <li key={o.newParent ? "new" : (o.id ?? "top")} role="option" aria-selected={i === hi} className={`${i === hi ? "hi" : ""} ${o.id === null && !o.newParent ? "new-top" : ""} ${o.newParent ? "new" : ""}`} title={o.full} onMouseMove={() => setHi(i)} onMouseDown={(e) => {
            e.preventDefault();
            go(i, {});
          }}>
            {o.newParent ? <>+ New “<b>{o.newParent}</b>” at the top level</> : o.label}
          </li>
        ))}
      </ul>
      {p.error && <div className="picker-error" role="alert">{p.error}</div>}
      <div className="picker-keys">
        <kbd>Enter</kbd> create here · <kbd>Esc</kbd> back
      </div>
    </div>
  );
}

/**
 * Type to filter, arrows to choose. Until something is typed or arrowed to, or the mouse moves over an option (a mouse resting where the list
 * opens doesn't count), nothing is chosen: Enter closes and
 * Tab goes on to the next row. Nothing picked here approves a row. Enter picks. Tab writes the highlighted category's path into the box, ready
 * for a subcategory's name; Tab again picks and goes to the next row (as does Tab on a choice with no path).
 * Escape closes. When the typed text matches no category, the last row is
 * "+ New category": it asks "Under:" (unless a path like "Dining out › Lunch" names one parent) and hands the new
 * category to `onPick` as its third argument, so the caller can create and apply it as one action.
 */
export function CategoryPicker(p: {
  categories: Category[];
  current?: string | null;
  onPick: (categoryId: string | null, opts: PickOpts, create?: NewCategory) => void;
  onClose: () => void;
  /** Left with Enter or Tab (`next`) and no choice made. Without it, the picker just closes. */
  onSkip?: (next: boolean) => void;
  /** Also offer "Transfer to/from <account>" for each of these accounts, after the categories. */
  transfer?: TransferChoice;
  /** Also offer "Transfer", after the categories: for a selection, where each row finds its own other side. */
  onTransfer?: () => void;
  /** Leads to Settings, Categories. Only where the picker is changing a row. */
  manage?: () => void;
  /** Opens the split editor on the row. Only where the row can be split. */
  onSplit?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [hi, setHi] = useState(0);
  // Until something is typed or highlighted, no choice has been made: Enter or Tab must not pick the first option.
  const [moved, setMoved] = useState(false);
  const untouched = !query && !moved;
  const [step, setStep] = useState<{ name: string; parentId: string | null; newParent?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const options = useMemo(() => {
    const parents = new Set(parentChoices(p.categories).map((c) => c.id));
    // A typed path separator isn't part of any word.
    const words = query.replace(/[›>]/g, " ").toLowerCase().split(/\s+/).filter(Boolean);
    const all: PickerOption[] = [
      { id: null, label: "Uncategorized", full: "Uncategorized" },
      ...p.categories.filter((c) => c.visible).map((c) => ({ id: c.id as string | null, label: shortCategoryLabel(c), full: pathOf(c), holds: parents.has(c.id) })),
      ...(p.onTransfer ? [{ id: "transfer", label: "Transfer", full: "Transfer", bulkTransfer: true as const }] : []),
      ...(p.transfer?.accounts ?? []).map((a) => {
        const label = `Transfer ${p.transfer!.outflow ? "to" : "from"} ${a.name}`;
        return { id: `transfer:${a.id}`, accountId: a.id, label, full: label };
      }),
    ];
    // Any part of the full path matches, not only what the row shows.
    if (!words.length) return all;
    // A category typed or completed in full comes first, ahead of others that only contain the same words.
    const typed = splitPath(query).join("\u0000").toLowerCase();
    const isTyped = (o: PickerOption) => Number(splitPath(o.full).join("\u0000").toLowerCase() === typed);
    return all.filter((o) => o.id && words.every((w) => o.full.toLowerCase().includes(w))).sort((a, b) => isTyped(b) - isTyped(a));
  }, [query, p.categories, p.transfer, !!p.onTransfer]);
  const parsed = useMemo(() => parseNewCategory(query, p.categories, p.current), [query, p.categories, p.current]);
  const canNew = !!parsed && !parsed.exact;
  useEffect(() => {
    setHi(0);
    setMoved(false);
    setError(null);
  }, [query]);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      // Its own opener toggles it, so a click there must not close it first and reopen it.
      if (box.current && !box.current.contains(t) && !t.closest("[data-picker-toggle]")) p.onClose();
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [p]);
  const create = (parentId: string | null, name: string, opts: PickOpts, newParent?: string) => {
    const why = newParent ? (checkNewCategory(p.categories, parentId, newParent) ?? checkNewCategory([], null, name)) : checkNewCategory(p.categories, parentId, name);
    if (why) return setError(why);
    p.onPick(null, opts, newParent ? { parentId, name, newParent } : { parentId, name });
  };
  const choose = (i: number, opts: PickOpts) => {
    // Past the last option sits "Manage categories", reached with the arrows.
    if (p.manage && i === total) return p.manage();
    if (i === options.length && canNew && parsed) {
      // A path that names one parent skips the "Under:" step.
      if (parsed.resolved) create(parsed.parentId, parsed.name, opts);
      else setStep({ name: parsed.name, parentId: parsed.parentId, newParent: parsed.newParent });
      return;
    }
    const o = options[i];
    if (o?.bulkTransfer) p.onTransfer?.();
    else if (o?.accountId) p.transfer?.onPick(o.accountId, opts);
    else if (o) p.onPick(o.id, opts);
  };
  const tab = () => {
    const o = options[hi];
    const completed = o?.id && !o.accountId && !o.bulkTransfer ? `${o.full} › ` : null;
    if (completed && query !== completed) setQuery(completed);
    else choose(hi, { next: true });
  };
  const total = options.length + (canNew ? 1 : 0);
  if (step)
    return (
      <div className="picker" ref={box} onClick={(e) => e.stopPropagation()}>
        <NewCategoryStep categories={p.categories} name={step.name} parentId={step.parentId} newParent={step.newParent} error={error} onCreate={(parentId, opts, newParent) => create(parentId, step.name, opts, newParent)} onBack={() => { setStep(null); setError(null); }} />
      </div>
    );
  return (
    <div className="picker" ref={box} onClick={(e) => e.stopPropagation()}>
      <input
        ref={input}
        autoFocus
        aria-label="Category"
        placeholder="Type to find a category"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            // Down from the top goes to the first category; Up picks out "Uncategorized".
            setHi(e.key === "ArrowDown" ? Math.min(total - (p.manage ? 0 : 1), hi + 1) : Math.max(0, hi - 1));
            setMoved(true);
          } else if (e.key === "Enter") untouched ? (p.onSkip ?? p.onClose)(false) : choose(hi, {});
          else if (e.key === "Tab" && !e.shiftKey) untouched ? (p.onSkip ?? p.onClose)(true) : tab();
          else if (e.key === "Escape") p.onClose();
          else return;
          e.preventDefault();
        }}
      />
      <ul role="listbox" aria-label="Categories">
        {options.map((o, i) => (
          <Fragment key={o.id ?? "none"}>
            {o.accountId && !options[i - 1]?.accountId && (
              <li className="group" role="presentation">
                Transfer between your accounts
              </li>
            )}
            <li role="option" aria-selected={!untouched && i === hi} className={`${!untouched && i === hi ? "hi" : ""} ${o.id === p.current ? "current" : ""}`} title={o.accountId ? `${o.full}: links the matching row there, or adds it` : o.full} onMouseMove={() => { setHi(i); setMoved(true); }} onMouseDown={(e) => {
              e.preventDefault();
              choose(i, {});
            }}>
              {o.label}
              {/* A finger has no Tab: this writes the path into the box, ready for the subcategory's name. */}
              {o.holds && (
                <button
                  type="button"
                  className="picker-sub"
                  aria-label={`New category inside ${o.full}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={() => {
                    setQuery(`${o.full} › `);
                    input.current?.focus();
                  }}
                >
                  <Icon name="add" size={16} />
                </button>
              )}
            </li>
          </Fragment>
        ))}
        {canNew && parsed && (
          <li key="new" role="option" aria-selected={hi === options.length} className={`new ${hi === options.length ? "hi" : ""}`} title="Make a new category" onMouseMove={() => { setHi(options.length); setMoved(true); }} onMouseDown={(e) => {
            e.preventDefault();
            choose(options.length, {});
          }}>
            + New category “{parsed.name}”{parsed.resolved && parsed.candidates[0] ? ` under ${shortCategoryLabel(parsed.candidates[0])}` : ""}
          </li>
        )}
        {total === 0 && <li className="none">No category matches</li>}
      </ul>
      {error && <div className="picker-error" role="alert">{error}</div>}
      {p.onSplit && (
        <button type="button" className="picker-manage" onClick={p.onSplit}>
          Split between categories…
        </button>
      )}
      {p.manage && (
        <button type="button" className={hi === total ? "picker-manage hi" : "picker-manage"} onClick={p.manage}>
          <Icon name="settings" size={14} />
          Manage categories
        </button>
      )}
      <div className="picker-keys">
        <kbd>Enter</kbd> pick · <kbd>Tab</kbd> complete, again for next row
      </div>
    </div>
  );
}
