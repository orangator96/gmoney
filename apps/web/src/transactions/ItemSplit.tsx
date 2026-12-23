// Filing a suggested order match item by item (board CostcoReceipts, 2): each item gets a category, and the split is
// what they come to. The amounts are the server's shares and aren't edited here; "Split by amount" is for that.
import { go } from "../route.ts";
import { useState } from "react";
import { categoryLabel as pathOf, money, shortCategoryLabel, type Category, type TransactionOrder, type Tx } from "../api.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import { newCategoryLabel, type NewCategory } from "../categoryPaths.ts";
import { Button } from "../ui/button.tsx";
import { categoryMaker } from "./newCategory.ts";
import { SourceMark } from "./SourceMark.tsx";
import type { Batch } from "./types.ts";

type Item = NonNullable<TransactionOrder["byItem"]>[number];
type Row = Item & { create?: NewCategory; guessed: boolean };

/** What a row is filed under, so that two picks of one new category add up together. "" while it has none. */
const filed = (r: Row) => (r.create ? `new:${newCategoryLabel(r.create)}` : (r.categoryId ?? ""));

/** What each category comes to, the largest first and what has none last. */
function totals(rows: Row[]) {
  const sums = new Map<string, { row: Row; amount: number }>();
  for (const r of rows) {
    const sum = sums.get(filed(r)) ?? { row: r, amount: 0 };
    sum.amount += Math.abs(r.amount);
    sums.set(filed(r), sum);
  }
  return [...sums].map(([key, s]) => ({ key, ...s })).sort((a, b) => Number(!a.key) - Number(!b.key) || b.amount - a.amount);
}

/** Items with no category come first, then the smallest category's, so that what's left to do is at the top. */
function ordered(items: Item[]): Row[] {
  const rows = items.map((i) => ({ ...i, guessed: !!i.categoryId }));
  const size = new Map(totals(rows).map((t) => [t.key, t.amount]));
  return rows.sort((a, b) => Number(!!a.categoryId) - Number(!!b.categoryId) || size.get(filed(a))! - size.get(filed(b))! || filed(a).localeCompare(filed(b)));
}

export function ItemSplit(p: { t: Tx; order: TransactionOrder; categories: Category[]; batch: Batch; byAmount: () => void; onDone: () => void }) {
  // Ordered once: a row stays where it is while its category is being chosen.
  const [rows, setRows] = useState(() => ordered(p.order.byItem!));
  const [picking, setPicking] = useState<string | null>(null);
  const label = (r: Row) => {
    if (r.create) return `${newCategoryLabel(r.create)} (new)`;
    const cat = p.categories.find((c) => c.id === r.categoryId);
    return cat ? shortCategoryLabel(cat) : "Uncategorized";
  };
  const save = async () => {
    await p.batch(async (exec) => {
      const make = categoryMaker(exec);
      const items: { itemId: string; categoryId: string }[] = [];
      for (const r of rows) items.push({ itemId: r.itemId, categoryId: r.create ? await make(r.create) : r.categoryId! });
      await exec({ type: "splitByItem", id: p.t.id, version: p.t.version, chargeId: p.order.chargeId, chargeVersion: p.order.version, items });
    }, "Split saved");
    p.onDone();
  };
  return (
    <div className="split named">
      {rows.map((r) => {
        const cat = p.categories.find((c) => c.id === r.categoryId);
        const name = r.quantity > 1 ? `${r.quantity} × ${r.name}` : r.name;
        return (
          <div key={r.itemId} className="part">
            <span className="cat-wrap">
              <button
                data-picker-toggle
                aria-label={`Category of ${r.name}: ${label(r)}`}
                className={`cat-button ${r.create || cat ? (r.guessed ? "guessed" : "") : "none"}`}
                title={r.create ? `New category ${newCategoryLabel(r.create)}` : cat ? pathOf(cat) : "Choose a category"}
                onClick={() => setPicking(picking === r.itemId ? null : r.itemId)}
              >
                {r.guessed && cat && <SourceMark source="order" />} {label(r)}
              </button>
              {picking === r.itemId && (
                <CategoryPicker
                  manage={() => go({ kind: "settings", section: "categories" })}
                  categories={p.categories}
                  current={r.create ? r.create.parentId : r.categoryId}
                  onPick={(id, _opts, create) => {
                    setPicking(null);
                    setRows((all) => all.map((x) => (x.itemId === r.itemId ? { ...x, categoryId: id, create, guessed: false } : x)));
                  }}
                  onClose={() => setPicking(null)}
                />
              )}
            </span>
            <span className="part-memo" title={name}>
              {name}
            </span>
            <span className="tw:w-20 tw:flex-none tw:text-right tw:tabular-nums">{(Math.abs(r.amount) / 100).toFixed(2)}</span>
          </div>
        );
      })}
      <div aria-label="Totals" role="group" className="tw:flex tw:flex-wrap tw:gap-x-6 tw:gap-y-1 tw:border-t tw:border-border tw:pt-2">
        {totals(rows).map((s) => (
          <span key={s.key}>
            <span className="tw:text-muted-foreground">{label(s.row)}</span> <span className="tw:font-semibold tw:tabular-nums">{money(s.amount)}</span>
          </span>
        ))}
      </div>
      <div className="tw:flex tw:items-center tw:gap-2">
        <Button variant="link" className="tw:mr-auto tw:pointer-coarse:min-h-11" onClick={p.byAmount}>
          Split by amount
        </Button>
        <Button variant="ghost" size="control" onClick={p.onDone}>
          Cancel
        </Button>
        <Button variant="primary" size="control" disabled={!rows.every((r) => r.categoryId || r.create)} onClick={save}>
          Save split
        </Button>
      </div>
    </div>
  );
}
