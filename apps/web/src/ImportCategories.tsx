import { useEffect, useState } from "react";
import { api, categoryLabel, type Category, type ImportCategoryItem, type ImportCategorySetting } from "./api.ts";
import { makeNewCategory, type NewCategory } from "./categoryPaths.ts";
import { CategoryPicker } from "./CategoryPicker.tsx";
import { newActionId } from "./undo.ts";

/** Make a category picked as new in an import's category table (and its new parent, if any), as one action. */
export async function createForImport(create: NewCategory): Promise<string | null> {
  const actionId = newActionId();
  return makeNewCategory(create, async (cmd) => {
    const made = await api.command(cmd, actionId);
    return made.result?.id as string;
  });
}

/** The Map / Ignore switch for a source's own categories. */
export function ImportModeSwitch(p: { label: string; mode: "map" | "ignore" | null; onChange: (m: "map" | "ignore") => void }) {
  return (
    <div className="seg" role="group" aria-label={`What to do with ${p.label}'s categories`}>
      <button className={p.mode === "map" ? "on" : ""} aria-pressed={p.mode === "map"} onClick={() => p.onChange("map")}>
        Use them as guesses
      </button>
      <button className={p.mode === "ignore" ? "on" : ""} aria-pressed={p.mode === "ignore"} onClick={() => p.onChange("ignore")}>
        Ignore them
      </button>
    </div>
  );
}

/**
 * The pairing of a source's category names with gmoney categories: name, how many rows, and a type-to-filter picker
 * (the one the transaction table uses) with "No guess". Used by the import preview and Settings → Files from your bank.
 * A new category can be made from the picker, like anywhere else; `onCreate` does that and returns its id.
 */
export function ImportCategoryTable(p: {
  items: ImportCategoryItem[];
  categories: Category[];
  label: string;
  disabled?: boolean;
  onPick: (sourceCategory: string, categoryId: string | null) => void;
  onCreate?: (create: NewCategory) => Promise<string | null>;
}) {
  const [picking, setPicking] = useState<string | null>(null);
  const byId = new Map(p.categories.map((c) => [c.id, c]));
  if (!p.items.length) return <p className="sub">No categories came in with these rows.</p>;
  return (
    <table className="register import-categories">
      <thead>
        <tr>
          <th>{p.label}'s category</th>
          <th className="n">Rows</th>
          <th>Becomes</th>
        </tr>
      </thead>
      <tbody>
        {p.items.map((it) => {
          const c = it.categoryId ? byId.get(it.categoryId) : undefined;
          return (
            <tr key={it.text} className={p.disabled ? "muted" : ""}>
              <td>{it.text}</td>
              <td className="n">{it.count}</td>
              <td className="cat">
                <button data-picker-toggle className={`cat-button ${c ? "" : "none"}`} disabled={p.disabled} aria-label={`Category for ${it.text}`} onClick={() => setPicking(picking === it.text ? null : it.text)}>
                  {c ? categoryLabel(c) : it.decided ? "No guess" : "No match yet"}
                </button>
                {picking === it.text && (
                  <CategoryPicker
                    categories={p.categories}
                    current={it.categoryId}
                    onClose={() => setPicking(null)}
                    onPick={async (id, _opts, create) => {
                      let target = id;
                      if (create && p.onCreate) target = await p.onCreate(create);
                      setPicking(null);
                      p.onPick(it.text, target);
                    }}
                  />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;

/**
 * Settings → Files from your bank: one card per source whose own categories gmoney keeps, with its mode and pairing.
 * Saves through setImportCategories with the version loaded (a stale save reloads), and says how many rows waiting
 * for review changed; Undo in the toast puts it all back. A card with nothing left to decide folds to one line, but
 * never while it's open in front of someone.
 */
export function ImportCategoriesSettings(p: { seq: number; categories: Category[]; notify: Notify; reload: () => Promise<void> }) {
  const [list, setList] = useState<ImportCategorySetting[] | null>(null);
  useEffect(() => {
    api.importCategories().then(setList).catch((e) => p.notify(e.message, "error"));
  }, [p.seq]);
  if (!list?.length) return null;
  return (
    <>
      {list.map((s) => (
        <SettingCard key={s.key} setting={s} categories={p.categories} notify={p.notify} reload={p.reload} />
      ))}
    </>
  );
}

function SettingCard(p: { setting: ImportCategorySetting; categories: Category[]; notify: Notify; reload: () => Promise<void> }) {
  const s = p.setting;
  const [busy, setBusy] = useState(false);
  const done = s.mode === "ignore" || (s.mode === "map" && s.categories.every((c) => c.categoryId || c.decided));
  const [kept, setKept] = useState(!done);
  useEffect(() => {
    if (!done) setKept(true);
  }, [done]);
  const save = async (patch: { mode?: "map" | "ignore"; map?: { sourceCategory: string; categoryId: string | null }[] }) => {
    setBusy(true);
    try {
      const out = await api.command({ type: "setImportCategories", key: s.key, version: s.version, ...patch });
      const n = out.result?.reguessed ?? 0;
      p.notify(n ? `Saved. ${n} ${n === 1 ? "row" : "rows"} waiting for review changed.` : "Saved.", "done", out.undoable ? out.actionId : undefined);
    } catch (e) {
      p.notify((e as Error).message, "error");
    } finally {
      setBusy(false);
      await p.reload();
    }
  };
  if (done && !kept) {
    const n = s.categories.filter((c) => c.categoryId).length;
    return (
      <section className="card">
        <button type="button" className="link" aria-expanded={false} onClick={() => setKept(true)}>
          {s.label}: {s.mode === "ignore" ? "categories ignored" : `${n} ${n === 1 ? "category" : "categories"} matched`} ▸
        </button>
      </section>
    );
  }
  return (
    <section className="card">
      <div className="row">
        <div className="grow">
          <b>Categories from {s.label}</b>
          <div className="sub">Only ever guesses: they wait in To review until you approve them, and your own choices are never changed.</div>
        </div>
        <ImportModeSwitch label={s.label} mode={s.mode} onChange={(mode) => mode !== s.mode && !busy && save({ mode })} />
      </div>
      <ImportCategoryTable
        items={s.categories}
        categories={p.categories}
        label={s.label}
        disabled={s.mode === "ignore" || busy}
        onPick={(sourceCategory, categoryId) => save({ map: [{ sourceCategory, categoryId }] })}
        onCreate={(create) => createForImport(create)}
      />
    </section>
  );
}
