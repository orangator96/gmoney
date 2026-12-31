import { useCanEdit } from "./access.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, categoryLabel, num, type Category, type CategoryScheme, type SchemeNode } from "./api.ts";
import { isUntouchedSeed } from "./categoryPaths.ts";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icons.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { go } from "./route.ts";
import { Block } from "./settings/Block.tsx";
import { Shortcuts, type ShortcutList, type ShortcutsHandle } from "./table/Shortcuts.tsx";
import { SuggestionsLine } from "./SuggestionsLine.tsx";
import { Button } from "./ui/button.tsx";
import { Modal } from "./ui/modal.tsx";
import { labelFor, sendUndoable } from "./undo.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;

/** Rows indent by a fixed step and stop adding indent past this level; a depth number shows instead. */
const MAX_INDENT = 6;
const READY_NOTE = "Money in";

const SHORTCUTS: ShortcutList = [
  [["↑", "↓"], "Move", false],
  [["←", "→"], "Collapse, expand", false],
  [["Enter"], "Rename", true],
  [["N"], "New after", true],
  [["Shift", "N"], "New inside", true],
  [["H"], "Hide or show", true],
  [["Delete"], "Delete", true],
  [["Alt", "↑", "↓"], "Reorder", true],
  [["Alt", "←", "→"], "Outdent, indent", true],
  [["?"], "Shortcuts", false],
];

type Draft = { parentId: string | null; index: number };
type Menu = string | null;

/**
 * Settings → Categories: the tree, any depth, driven from the keyboard (see docs/mockups/Categories.dc.html).
 * Every write is one undoable action; a stale row (409) reloads and says so inline.
 */
export function Categories({ seq, notify, reload, highlight, suggested = 0 }: { seq: number; notify: Notify; reload: () => Promise<void>; /** Category changes an assistant suggested that wait. */ suggested?: number; /** A category to show: opened up to, scrolled to and selected. */ highlight?: string }) {
  const [list, setList] = useState<Category[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  /** A move that turns past transactions into money in, or back, waiting for a yes. */
  const [asking, setAsking] = useState<{ c: Category; into: boolean; go: () => void } | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [schemes, setSchemes] = useState<CategoryScheme[]>([]);
  const [templating, setTemplating] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<{ id: string; where: "before" | "inside" | "after" } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const shortcuts = useRef<ShortcutsHandle>(null);
  // Back to the tree once the delete dialog has gone: while it's open the tree can't take focus.
  const asked = useRef(false);
  useEffect(() => {
    if (deleting) asked.current = true;
    else if (asked.current) {
      asked.current = false;
      box.current?.focus();
    }
  }, [deleting]);

  const refresh = useCallback(async () => {
    try {
      setList(await api.categoryUsage());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [seq, refresh]);

  useEffect(() => {
    api.categorySchemes().then(setSchemes).catch(() => {});
  }, []);
  /** Anything but Ready to Assign in use: a template can then only be added. */
  const inUse = useMemo(() => list.some((c) => c.role !== "ready_to_assign" && (c.usage ? c.usage.transactions + c.usage.splits + c.usage.rules : 0) > 0), [list]);
  const seed = schemes.find((s) => s.id === "envelope-starter");
  const nudge = !!seed && list.length > 0 && isUntouchedSeed(list, flattenPaths(seed.tree));

  const byId = useMemo(() => new Map(list.map((c) => [c.id, c])), [list]);
  const shownFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!highlight || shownFor.current === highlight || !byId.has(highlight)) return;
    shownFor.current = highlight;
    const above = new Set<string>();
    for (let p = byId.get(highlight)!.parent_id; p; p = byId.get(p)?.parent_id ?? null) above.add(p);
    setCollapsed((s) => new Set([...s].filter((x) => !above.has(x))));
    setCursor(highlight);
    // After the rows it was folded under are drawn.
    requestAnimationFrame(() => box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "center" }));
  }, [highlight, byId]);
  const kids = useCallback((parent: string | null) => list.filter((c) => c.parent_id === parent), [list]);
  const shown = useMemo(() => list.filter((c) => {
    for (let p = c.parent_id; p; p = byId.get(p)?.parent_id ?? null) if (collapsed.has(p)) return false;
    return true;
  }), [list, collapsed, byId]);
  const descendantOf = useCallback((id: string, ancestor: string) => {
    for (let p: string | null | undefined = id; p; p = byId.get(p)?.parent_id) if (p === ancestor) return true;
    return false;
  }, [byId]);

  /** Send one command as its own action; returns whether it worked. */
  const write = async (cmd: Record<string, unknown>, done?: string): Promise<boolean> => {
    setError(null);
    try {
      const r = await sendUndoable(cmd, done ?? labelFor(cmd));
      await refresh();
      await reload();
      if (done) notify(done, "done", r.undoable ? r.actionId : undefined);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setError("That changed since you loaded it (maybe in another tab). Showing the latest; try again.");
      else setError((e as Error).message);
      await refresh();
      return false;
    }
  };

  const select = (id: string | null) => {
    setCursor(id);
    setMenu(null);
  };
  const index = (c: Category) => kids(c.parent_id).findIndex((x) => x.id === c.id);

  const move = (c: Category, parentId: string | null, at: number) => {
    const go = () => void write({ type: "moveCategory", id: c.id, version: c.version, parentId, index: at }, `Moved ${c.name}`);
    const into = c.role === "ready_to_assign" || !!(parentId && byId.get(parentId)?.income);
    const used = list.some((x) => descendantOf(x.id, c.id) && (x.usage?.transactions || x.usage?.splits));
    if (into !== c.income && used) setAsking({ c, into, go });
    else go();
  };

  const up = (c: Category) => index(c) > 0 && move(c, c.parent_id, index(c) - 1);
  const down = (c: Category) => index(c) < kids(c.parent_id).length - 1 && move(c, c.parent_id, index(c) + 1);
  const outdent = (c: Category) => {
    const parent = c.parent_id ? byId.get(c.parent_id) : null;
    if (parent) return move(c, parent.parent_id, index(parent) + 1);
  };
  const indent = (c: Category) => {
    const prev = kids(c.parent_id)[index(c) - 1];
    if (prev) {
      setCollapsed((s) => (s.has(prev.id) ? new Set([...s].filter((x) => x !== prev.id)) : s));
      return move(c, prev.id, kids(prev.id).length);
    }
  };
  const toggleHidden = (c: Category) => {
    if (c.role === "ready_to_assign") return;
    return write({ type: "setCategoryHidden", id: c.id, version: c.version, hidden: !c.hidden }, c.hidden ? `Showing ${c.name}` : `Hid ${c.name}`);
  };
  const startDelete = async (c: Category) => {
    if (c.role === "ready_to_assign" || list.some((x) => x.role === "ready_to_assign" && descendantOf(x.id, c.id))) return;
    setMenu(null);
    const fresh = await api.categoryUsage().catch(() => list);
    setList(fresh);
    const sub = fresh.filter((x) => descendantOf2(fresh, x.id, c.id));
    const used = sub.reduce((n, x) => n + (x.usage?.transactions ?? 0) + (x.usage?.splits ?? 0) + (x.usage?.rules ?? 0), 0);
    if (used === 0) {
      const cur = fresh.find((x) => x.id === c.id) ?? c;
      if (await write({ type: "deleteCategory", id: cur.id, version: cur.version }, `Deleted ${c.name}`)) setCursor(next(c));
    } else setDeleting(c);
  };
  /** Where the cursor goes when a row leaves: the row after it, else before. */
  const next = (c: Category) => {
    const i = shown.findIndex((x) => x.id === c.id);
    return shown.slice(i + 1).find((x) => !descendantOf(x.id, c.id))?.id ?? shown[i - 1]?.id ?? null;
  };
  const startNew = (parentId: string | null, at: number) => {
    setMenu(null);
    if (parentId) setCollapsed((s) => new Set([...s].filter((x) => x !== parentId)));
    setDraft({ parentId, index: at });
  };

  const onKey = (e: React.KeyboardEvent) => {
    // An open name box or dialog has the keys; view only has none open, whatever was open when it began.
    if (canEdit && (editing || draft || deleting || asking)) return;
    const c = cursor ? byId.get(cursor) : undefined;
    const i = c ? shown.findIndex((x) => x.id === c.id) : -1;
    const key = e.key;
    const handled = () => e.preventDefault();
    if (key === "?") {
      handled();
      shortcuts.current?.toggle();
    } else if (key === "ArrowDown" && !e.altKey) {
      handled();
      select(shown[Math.min(shown.length - 1, i + 1)]?.id ?? null);
    } else if (key === "ArrowUp" && !e.altKey) {
      handled();
      select(shown[Math.max(0, i - 1)]?.id ?? null);
    } else if (!canEdit && (!["ArrowLeft", "ArrowRight"].includes(key) || e.altKey)) {
      return;
    } else if (!c) {
      if (key.toLowerCase() === "n" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        handled();
        startNew(null, kids(null).length);
      }
    } else if (e.altKey && key === "ArrowUp") (handled(), up(c));
    else if (e.altKey && key === "ArrowDown") (handled(), down(c));
    else if (e.altKey && key === "ArrowLeft") (handled(), outdent(c));
    else if (e.altKey && key === "ArrowRight") (handled(), indent(c));
    else if (key === "ArrowLeft") {
      handled();
      if (!c.leaf && !collapsed.has(c.id)) setCollapsed(new Set(collapsed).add(c.id));
      else if (c.parent_id) select(c.parent_id);
    } else if (key === "ArrowRight") {
      handled();
      if (collapsed.has(c.id)) setCollapsed(new Set([...collapsed].filter((x) => x !== c.id)));
      else if (!c.leaf) select(shown[i + 1]?.id ?? null);
    } else if (key === "Enter") (handled(), setEditing(c.id));
    else if (e.ctrlKey || e.metaKey) return;
    else if (key.toLowerCase() === "n" && e.shiftKey) {
      handled();
      startNew(c.id, kids(c.id).length);
    } else if (key.toLowerCase() === "n") {
      handled();
      startNew(c.parent_id, index(c) + 1);
    } else if (key.toLowerCase() === "h") (handled(), toggleHidden(c));
    else if (key === "Delete" || key === "Backspace") (handled(), startDelete(c));
  };

  const drop = (target: Category, where: "before" | "inside" | "after") => {
    const c = dragging ? byId.get(dragging) : undefined;
    setDragging(null);
    setDropOn(null);
    if (!c || c.id === target.id || descendantOf(target.id, c.id)) return;
    if (where === "inside") return move(c, target.id, kids(target.id).length);
    const sibs = kids(target.parent_id).filter((x) => x.id !== c.id);
    const at = sibs.findIndex((x) => x.id === target.id) + (where === "after" ? 1 : 0);
    return move(c, target.parent_id, at);
  };

  const rows: React.ReactNode[] = [];
  const draftRow = (parentId: string | null, depth: number) => (
    <div key="draft" className="cat-row sel" style={{ paddingLeft: pad(depth) }}>
      <NameInput
        initial=""
        placeholder="Category name"
        onCancel={() => {
          setDraft(null);
          box.current?.focus();
        }}
        onSave={async (name, again) => {
          const d = draft!;
          if (await write({ type: "createCategory", parentId, name, index: d.index }, `Added ${name}`)) {
            if (again) setDraft({ parentId, index: d.index + 1 });
            else {
              setDraft(null);
              box.current?.focus();
            }
          }
        }}
      />
    </div>
  );
  if (draft && draft.parentId == null && draft.index >= kids(null).length && !shown.length) rows.push(draftRow(null, 1));
  shown.forEach((c, i) => {
    const sel = cursor === c.id;
    const own = c.usage?.transactions ?? 0;
    const protectedRow = c.role === "ready_to_assign";
    rows.push(
      <div
        key={c.id}
        role="treeitem"
        aria-level={c.depth}
        aria-selected={sel}
        aria-expanded={c.leaf ? undefined : !collapsed.has(c.id)}
        className={`cat-row${sel ? " sel" : ""}${!c.visible ? " dim" : ""}${dropOn?.id === c.id ? ` drop-${dropOn.where}` : ""}`}
        style={{ paddingLeft: pad(c.depth) }}
        draggable={canEdit && editing !== c.id}
        onClick={() => select(c.id)}
        onDoubleClick={() => canEdit && setEditing(c.id)}
        onDragStart={(e) => {
          setDragging(c.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", c.id);
        }}
        onDragEnd={() => (setDragging(null), setDropOn(null))}
        onDragOver={(e) => {
          if (!dragging || dragging === c.id || descendantOf(c.id, dragging)) return;
          const r = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - r.top) / r.height;
          const where = y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
          e.preventDefault();
          if (dropOn?.id !== c.id || dropOn.where !== where) setDropOn({ id: c.id, where });
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dropOn?.id === c.id) drop(c, dropOn.where);
        }}
      >
        {c.leaf ? (
          <span className="twisty" />
        ) : (
          <button className="twisty" aria-label={collapsed.has(c.id) ? "Expand" : "Collapse"} onClick={(e) => {
            e.stopPropagation();
            setCollapsed((s) => (s.has(c.id) ? new Set([...s].filter((x) => x !== c.id)) : new Set(s).add(c.id)));
          }}>
            {collapsed.has(c.id) ? "▸" : "▾"}
          </button>
        )}
        {canEdit && editing === c.id ? (
          <NameInput
            initial={c.name}
            onCancel={() => {
              setEditing(null);
              box.current?.focus();
            }}
            onSave={async (name) => {
              const ok = name === c.name || (await write({ type: "renameCategory", id: c.id, version: c.version, name }));
              if (ok) {
                setEditing(null);
                box.current?.focus();
              }
            }}
          />
        ) : (
          <span className={`cat-name${c.leaf ? "" : " parent"}`} title={categoryLabel(c)}>
            {c.name}
          </span>
        )}
        {c.depth > MAX_INDENT && <span className="depth" title={`Level ${c.depth}`}>L{c.depth}</span>}
        {protectedRow && <span className="tag" title="Money in, with everything inside it. It can be renamed and moved, but not hidden or deleted">{READY_NOTE}</span>}
        {c.hidden && <span className="tag">hidden</span>}
        {!c.hidden && !c.visible && <span className="tag">hidden above</span>}
        <span className="grow" />
        {(own > 0 || c.leaf) && <span className="n" title="Its own transactions">{own}{!c.leaf && own > 0 ? " own" : ""}</span>}
        {!c.leaf && own === 0 && <span className="n">0</span>}
        {canEdit && <button className="small row-menu" aria-label={`Actions for ${c.name}`} aria-haspopup="menu" aria-expanded={menu === c.id} onClick={(e) => {
          e.stopPropagation();
          setCursor(c.id);
          setMenu(menu === c.id ? null : c.id);
        }}>
          ⋯
        </button>}
        {canEdit && menu === c.id && (
          <div className="cat-menu" role="menu" onClick={(e) => e.stopPropagation()}>
            <button role="menuitem" onClick={() => (setMenu(null), setEditing(c.id))}>Rename</button>
            <button role="menuitem" onClick={() => startNew(c.id, kids(c.id).length)}>New inside</button>
            <button role="menuitem" onClick={() => startNew(c.parent_id, index(c) + 1)}>New after</button>
            <button role="menuitem" disabled={index(c) === 0} onClick={() => (setMenu(null), up(c))}>Move up</button>
            <button role="menuitem" disabled={index(c) === kids(c.parent_id).length - 1} onClick={() => (setMenu(null), down(c))}>Move down</button>
            <button role="menuitem" disabled={index(c) === 0} onClick={() => (setMenu(null), indent(c))}>Indent</button>
            <button role="menuitem" disabled={!c.parent_id} onClick={() => (setMenu(null), outdent(c))}>Outdent</button>
            <button role="menuitem" disabled={protectedRow} onClick={() => (setMenu(null), toggleHidden(c))}>{c.hidden ? "Show" : "Hide"}</button>
            <button role="menuitem" disabled={protectedRow} onClick={() => startDelete(c)}>Delete</button>
          </div>
        )}
      </div>,
    );
    // The new-category row goes where it will land: after this row's subtree for "new after", at the end of the children for "inside".
    if (draft && canEdit) {
      const lastOfParent = (parentId: string | null) => {
        const sibs = kids(parentId);
        return sibs[Math.min(draft.index, sibs.length) - 1] ?? null;
      };
      const after = lastOfParent(draft.parentId);
      const subtreeEnd = (x: Category | null): Category | null => {
        if (!x) return null;
        const k = kids(x.id);
        return k.length && !collapsed.has(x.id) ? subtreeEnd(k[k.length - 1]!) : x;
      };
      const anchor = after ? subtreeEnd(after) : draft.parentId ? byId.get(draft.parentId) : null;
      if (anchor?.id === c.id) rows.push(draftRow(draft.parentId, (draft.parentId ? (byId.get(draft.parentId)?.depth ?? 0) + 1 : 1)));
    }
    void i;
  });
  if (draft && !draft.parentId && draft.index === 0 && shown.length) rows.unshift(draftRow(null, 1));

  return (
    <>
      <Block
        title="Categories"
        hint="Shape your own categories, as deep as you like. Any category can hold transactions; the ones below it are optional detail. Every change can be undone."
        actions={
          <>
            {!phone && <Shortcuts ref={shortcuts} list={SHORTCUTS} />}
            {canEdit && (
              <>
                <Button variant="outline" size="control" aria-label="Start from a template" title="Start from a template" onClick={() => setTemplating(true)}>
                  Templates
                </Button>
                <Button variant="primary" size="control" onClick={() => startNew(null, kids(null).length)}>
                  <Icon name="add" size={16} />
                  New category
                </Button>
              </>
            )}
          </>
        }
      >
        <div className="cat-card">
          {suggested > 0 && <SuggestionsLine className="tw:rounded-none tw:border-0 tw:border-b" words={`${num(suggested)} category ${suggested === 1 ? "change" : "changes"} suggested`} to={{ kind: "suggestions" }} onReview={() => go({ kind: "suggestions" })} />}
          {canEdit && nudge && (
            <p className="hint cat-nudge">
              These are the starting categories. Want a different shape?{" "}
              <button className="link" onClick={() => setTemplating(true)}>Pick a template</button>
            </p>
          )}
          {error && <div role="alert" className="cat-error">{error}</div>}
          <div ref={box} className="cat-tree" role="tree" aria-label="Categories" tabIndex={0} onKeyDown={onKey} onClick={(e) => e.target === e.currentTarget && select(null)}>
            {rows}
          </div>
        </div>
      </Block>
      {canEdit && templating && (
        <TemplateDialog
          schemes={schemes}
          inUse={inUse}
          onCancel={() => setTemplating(false)}
          onApply={async (scheme, mode) => {
            const ok = await write({ type: "applyCategoryScheme", schemeId: scheme.id, mode }, mode === "replace" ? `Started from ${scheme.name}` : `Added ${scheme.name} categories`);
            if (ok) setTemplating(false);
          }}
        />
      )}
      {canEdit && asking && (
        <Dialog title={asking.into ? `Count ${asking.c.name} as money in?` : `Stop counting ${asking.c.name} as money in?`} onClose={() => setAsking(null)}>
          <p>Its past transactions move too.</p>
          <footer>
            <button onClick={() => setAsking(null)}>Cancel</button>
            <button className="primary" autoFocus onClick={() => (setAsking(null), asking.go())}>Move</button>
          </footer>
        </Dialog>
      )}
      {canEdit && deleting && (
        <DeleteDialog
          target={byId.get(deleting.id) ?? deleting}
          list={list}
          onCancel={() => setDeleting(null)}
          onDelete={async (c, mergeInto) => {
            const ok = await write({ type: "deleteCategory", id: c.id, version: c.version, mergeInto }, `Deleted ${c.name}`);
            if (ok) {
              setCursor(next(c));
              setDeleting(null);
            }
          }}
        />
      )}
    </>
  );
}

const pad = (depth: number) => 16 + (Math.min(depth, MAX_INDENT + 1) - 1) * 20;

function descendantOf2(list: Category[], id: string, ancestor: string) {
  const by = new Map(list.map((c) => [c.id, c]));
  for (let p: string | null | undefined = id; p; p = by.get(p)?.parent_id) if (p === ancestor) return true;
  return false;
}

/** Inline name field: Enter saves (Shift+Enter saves and starts another), Escape cancels. */
function NameInput({ initial, placeholder, onSave, onCancel }: { initial: string; placeholder?: string; onSave: (name: string, again: boolean) => void | Promise<void>; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  return (
    <input
      autoFocus
      className="cat-input"
      aria-label="Category name"
      maxLength={60}
      placeholder={placeholder}
      value={v}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          done.current = true;
          onCancel();
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (v.trim()) onSave(v.trim(), e.shiftKey);
        }
      }}
      onBlur={() => {
        if (!done.current && !v.trim()) onCancel();
      }}
    />
  );
}

/** A category in use: its transactions, splits and rules (and its subtree's) move to a category outside it first. */
function DeleteDialog({ target, list, onCancel, onDelete }: { target: Category; list: Category[]; onCancel: () => void; onDelete: (c: Category, mergeInto: string) => void | Promise<void> }) {
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const sub = list.filter((x) => descendantOf2(list, x.id, target.id));
  const sum = (f: "transactions" | "splits" | "rules") => sub.reduce((n, x) => n + (x.usage?.[f] ?? 0), 0);
  const options = list.filter((c) => c.visible && !sub.some((s) => s.id === c.id));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length ? options.filter((c) => words.every((w) => categoryLabel(c).toLowerCase().includes(w))) : options;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const nested = sub.length > 1;
  return (
    <Modal label={`Delete ${target.name}`} onClose={onCancel}>
      <div className="modal cat-delete">
        <header>
          <h1>Delete “{target.name}”</h1>
        </header>
        <p>
          {nested ? `${target.name} and everything under it` : target.name} holds {plural(sum("transactions"), "transaction")}, {plural(sum("splits"), "split")} and {plural(sum("rules"), "rule")}. Move them to:
        </p>
        <input autoFocus aria-label="Find a category" placeholder="Type to find a category" value={query} onChange={(e) => setQuery(e.target.value)} />
        <ul className="cat-options" role="listbox" aria-label="Categories to move to">
          {matches.map((c) => (
            <li key={c.id} role="option" aria-selected={pick?.id === c.id} className={pick?.id === c.id ? "hi" : ""} title={categoryLabel(c)} onClick={() => setPick(c)}>
              {c.path.length > 2 && categoryLabel(c).length > 40 ? `${c.path[0]} › … › ${c.name}` : categoryLabel(c)}
            </li>
          ))}
          {matches.length === 0 && <li className="none">No category matches</li>}
        </ul>
        {nested && <p className="hint">Categories inside {target.name} aren't offered.</p>}
        <footer>
          <button onClick={onCancel}>Cancel</button>
          <button
            className="primary"
            disabled={!pick || busy}
            onClick={async () => {
              setBusy(true);
              await onDelete(target, pick!.id);
              setBusy(false);
            }}
          >
            Move and delete
          </button>
        </footer>
      </div>
    </Modal>
  );
}

const flattenPaths = (tree: SchemeNode[], parent: string[] = []): string[][] =>
  tree.flatMap((n) => {
    const path = [...parent, n.name];
    return [path, ...flattenPaths(n.children ?? [], path)];
  });

function PreviewTree({ nodes, depth = 0 }: { nodes: SchemeNode[]; depth?: number }) {
  return (
    <>
      {nodes.map((n) => (
        <div key={n.name}>
          <div className="preview-row" style={{ paddingLeft: 8 + depth * 18 }}>{n.name}</div>
          {n.children && <PreviewTree nodes={n.children} depth={depth + 1} />}
        </div>
      ))}
    </>
  );
}

/**
 * Starter schemes: pick one, see its tree, apply. On a fresh start it replaces your categories; once any are in use
 * it only adds the ones you don't have, and says so.
 */
function TemplateDialog({ schemes, inUse, onCancel, onApply }: { schemes: CategoryScheme[]; inUse: boolean; onCancel: () => void; onApply: (s: CategoryScheme, mode: "replace" | "add") => void | Promise<void> }) {
  const [pick, setPick] = useState<CategoryScheme | null>(schemes[0] ?? null);
  const [busy, setBusy] = useState(false);
  const mode = inUse ? "add" : "replace";
  return (
    <Modal label="Start from a template" onClose={onCancel}>
      <div className="modal cat-templates">
        <header>
          <h1>Start from a template</h1>
        </header>
        <div className="tpl-body">
          <ul role="listbox" aria-label="Templates" className="tpl-list">
            {schemes.map((s) => (
              <li key={s.id} role="option" aria-selected={pick?.id === s.id} className={pick?.id === s.id ? "hi" : ""} onClick={() => setPick(s)}>
                <b>{s.name}</b>
                <span className="muted">{s.description}</span>
              </li>
            ))}
          </ul>
          <div className="tpl-preview" aria-label="Preview">{pick && <PreviewTree nodes={pick.tree} />}</div>
        </div>
        <p className="hint">
          {inUse
            ? "Your categories are in use, so this only adds the ones you don't have. Nothing you have is changed or removed."
            : "Nothing is categorized yet, so this replaces the categories you have now."}{" "}
          You can undo it.
        </p>
        <footer>
          <button onClick={onCancel}>Cancel</button>
          <button
            className="primary"
            disabled={!pick || busy}
            onClick={async () => {
              setBusy(true);
              await onApply(pick!, mode);
              setBusy(false);
            }}
          >
            {mode === "replace" ? "Use this template" : "Add what's missing"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
