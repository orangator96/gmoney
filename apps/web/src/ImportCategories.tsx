import { useEffect, useState } from "react";
import { api, categoryLabel, type Category, type ImportCategoryItem, type ImportCategorySetting } from "./api.ts";
import { makeNewCategory, type NewCategory } from "./categoryPaths.ts";
import { CategoryPicker } from "./CategoryPicker.tsx";
import { newActionId } from "./undo.ts";
import { Block, Box, Row } from "./settings/Block.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";

/** Make a category picked as new in an import's category table (and its new parent, if any), as one action. */
export async function createForImport(create: NewCategory): Promise<string | null> {
  const actionId = newActionId();
  return makeNewCategory(create, async (cmd) => {
    const made = await api.command(cmd, actionId);
    return made.result?.id as string;
  });
}

/** The Map / Ignore switch for a source's own categories. `short` is Settings' wording, in a bordered strip. */
export function ImportModeSwitch(p: { label: string; mode: "map" | "ignore" | null; onChange: (m: "map" | "ignore") => void; short?: boolean }) {
  const option = (mode: "map" | "ignore", label: string) => (
    <button
      type="button"
      className={p.short ? "tw:m-0 tw:h-[30px] tw:cursor-pointer tw:rounded-md tw:border-0 tw:bg-transparent tw:px-3 tw:py-0 tw:text-sm tw:font-medium tw:text-muted-foreground tw:aria-pressed:bg-primary tw:aria-pressed:font-semibold tw:aria-pressed:text-primary-foreground tw:pointer-coarse:h-[42px]" : p.mode === mode ? "on" : ""}
      aria-pressed={p.mode === mode}
      onClick={() => p.onChange(mode)}
    >
      {label}
    </button>
  );
  return (
    <div className={p.short ? "tw:flex tw:gap-1 tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-sidebar tw:p-px" : "seg"} role="group" aria-label={`What to do with ${p.label}'s categories`}>
      {option("map", p.short ? "Use as guesses" : "Use them as guesses")}
      {option("ignore", p.short ? "Ignore" : "Ignore them")}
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
  /** Settings draws rows in a box; the import preview keeps its table. */
  rows?: boolean;
}) {
  const [picking, setPicking] = useState<string | null>(null);
  const byId = new Map(p.categories.map((c) => [c.id, c]));
  if (!p.items.length) return p.rows ? null : <p className="sub">No categories came in with these rows.</p>;
  const pick = (it: ImportCategoryItem) => {
    const c = it.categoryId ? byId.get(it.categoryId) : undefined;
    return (
      <>
        <button
          data-picker-toggle
          // In Settings a settled answer is plain text; only one still waiting is boxed.
          className={p.rows ? cn("tw:m-0 tw:h-7 tw:max-w-full tw:truncate tw:rounded-md tw:border tw:border-solid tw:border-transparent tw:bg-transparent tw:px-2 tw:py-0 tw:text-left tw:text-sm tw:text-foreground tw:enabled:hover:border-input tw:pointer-coarse:h-11", !c && !it.decided && "tw:border-input tw:text-muted-foreground") : `cat-button ${c ? "" : "none"}`}
          disabled={p.disabled}
          aria-label={`Category for ${it.text}`}
          onClick={() => setPicking(picking === it.text ? null : it.text)}
        >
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
      </>
    );
  };
  if (p.rows)
    return (
      <>
        {p.items.map((it) => (
          <Row key={it.text} className={cn("tw:min-h-9 tw:flex-nowrap", p.disabled && "tw:text-muted-foreground")}>
            <span className="tw:min-w-0 tw:flex-1 tw:truncate" title={it.text}>
              {it.text}
            </span>
            <span className="tw:w-12 tw:flex-none tw:text-right tw:text-xs tw:text-muted-foreground tw:tabular-nums" title="Rows">
              {it.count}
            </span>
            <span className="tw:relative tw:min-w-0 tw:flex-1">{pick(it)}</span>
          </Row>
        ))}
      </>
    );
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
        {p.items.map((it) => (
          <tr key={it.text} className={p.disabled ? "muted" : ""}>
            <td>{it.text}</td>
            <td className="n">{it.count}</td>
            <td className="cat">{pick(it)}</td>
          </tr>
        ))}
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
      <Box>
        <Row>
          <Button variant="ghost" size="control" aria-expanded={false} onClick={() => setKept(true)}>
            {s.label}: {s.mode === "ignore" ? "categories ignored" : `${n} ${n === 1 ? "category" : "categories"} matched`} ▸
          </Button>
        </Row>
      </Box>
    );
  }
  return (
    <Block
      title={`Categories from ${s.label}`}
      hint="Only ever guesses: they wait in To review until you approve them, and your own choices are never changed."
      actions={<ImportModeSwitch short label={s.label} mode={s.mode} onChange={(mode) => mode !== s.mode && !busy && save({ mode })} />}
    >
      {s.categories.length === 0 && <Row className="tw:text-muted-foreground">No categories came in with these rows.</Row>}
      <ImportCategoryTable
        rows
        items={s.categories}
        categories={p.categories}
        label={s.label}
        disabled={s.mode === "ignore" || busy}
        onPick={(sourceCategory, categoryId) => save({ map: [{ sourceCategory, categoryId }] })}
        onCreate={(create) => createForImport(create)}
      />
    </Block>
  );
}
