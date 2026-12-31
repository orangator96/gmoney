// The list of suggested changes to approve: cards of rows with a tick each, groups that fold and tick together, and
// long ones shown 50 at a time. It knows nothing about what a row changes; the caller draws each one, says which are
// ticked and takes the ticks.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { num } from "./api.ts";

export interface ReviewRow {
  id: string;
  /** Names the tick box. */
  label: string;
  ticked: boolean;
  /** It can't be applied, so it can't be ticked and is dimmed. */
  unusable?: boolean;
  content: ReactNode;
}

/** A group holds rows or groups, not both. */
export interface ReviewGroup {
  id: string;
  title: string;
  rows?: ReviewRow[];
  groups?: ReviewGroup[];
}

const PAGE = 50;
const rowsUnder = (g: ReviewGroup): ReviewRow[] => g.rows ?? g.groups!.flatMap(rowsUnder);

export function ReviewList(p: {
  groups: ReviewGroup[];
  /** False for someone who can only view: the list with no tick boxes. */
  canEdit: boolean;
  onTick: (ids: string[], on: boolean) => void;
}) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<Record<string, number>>({});
  const fold = (id: string) =>
    setFolded((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const group = (g: ReviewGroup, inner: boolean) => {
    const all = rowsUnder(g);
    const open = !folded.has(g.id);
    const usable = all.filter((r) => !r.unusable);
    const on = usable.filter((r) => r.ticked).length;
    const limit = shown[g.id] ?? PAGE;
    return (
      <section key={g.id} aria-label={g.title} className={inner ? "tw:border-t tw:border-border" : "tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:bg-card"}>
        <div className={`tw:flex tw:items-center tw:gap-2 tw:px-3 ${inner ? "tw:bg-background/60" : ""}`}>
          {p.canEdit && (
            <Tick
              label={`All of ${g.title}`}
              checked={on > 0 && on === usable.length}
              some={on > 0 && on < usable.length}
              disabled={!usable.length}
              onChange={() => p.onTick(usable.map((r) => r.id), on < usable.length)}
            />
          )}
          <h2 className="tw:m-0 tw:min-w-0 tw:flex-1 tw:text-sm tw:font-semibold">
            <button type="button" aria-expanded={open} onClick={() => fold(g.id)} className="tw:m-0 tw:flex tw:min-h-9 tw:w-full tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:font-semibold tw:text-foreground tw:pointer-coarse:min-h-11">
              <span className="tw:min-w-0 tw:break-words">{g.title}</span>
              <span className="tw:font-normal tw:text-muted-foreground tw:tabular-nums">{num(all.length)}</span>
              <span aria-hidden="true" className="tw:ml-auto tw:text-xs tw:text-muted-foreground">
                {open ? "▼" : "▶"}
              </span>
            </button>
          </h2>
        </div>
        {open && g.groups?.map((x) => group(x, true))}
        {open && g.rows && (
          <ul className="tw:m-0 tw:list-none tw:p-0">
            {g.rows.slice(0, limit).map((r) => (
              <li key={r.id} className="tw:flex tw:items-start tw:gap-2 tw:border-t tw:border-border tw:px-3 tw:py-1 tw:pointer-coarse:min-h-11">
                {p.canEdit && <Tick label={r.label} checked={r.ticked && !r.unusable} disabled={r.unusable} onChange={() => p.onTick([r.id], !r.ticked)} />}
                <div className={`tw:min-w-0 tw:flex-1 tw:self-center tw:text-sm ${r.unusable || (p.canEdit && !r.ticked) ? "tw:opacity-55" : ""}`}>{r.content}</div>
              </li>
            ))}
            {g.rows.length > limit && (
              <li className="tw:border-t tw:border-border tw:px-3">
                <button type="button" onClick={() => setShown((was) => ({ ...was, [g.id]: limit + PAGE }))} className="tw:m-0 tw:min-h-9 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-xs tw:text-muted-foreground tw:hover:underline tw:pointer-coarse:min-h-11">
                  {num(g.rows.length - limit)} more
                </button>
              </li>
            )}
          </ul>
        )}
      </section>
    );
  };

  return <div className="tw:flex tw:flex-col tw:gap-4">{p.groups.map((g) => group(g, false))}</div>;
}

/** A tick box, 44px under a finger. `some`: a group with only part of it ticked. */
function Tick(p: { label: string; checked: boolean; some?: boolean; disabled?: boolean; onChange: () => void }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = !!p.some;
  }, [p.some]);
  return (
    <label className="tw:flex tw:flex-none tw:self-center tw:pointer-coarse:-ml-3 tw:pointer-coarse:size-11 tw:pointer-coarse:items-center tw:pointer-coarse:justify-center">
      <input ref={box} type="checkbox" className="tw:m-0 tw:size-4 tw:accent-primary" checked={p.checked} disabled={p.disabled} onChange={p.onChange} aria-label={p.label} />
    </label>
  );
}
