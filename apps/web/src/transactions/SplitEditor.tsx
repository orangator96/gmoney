import { go } from "../route.ts";
import { useEffect, useState } from "react";
import { api, categoryLabel as pathOf, money, parseMoney, shortCategoryLabel, type Category, type ReviewProposal, type TransactionOrder, type Tx } from "../api.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import { newCategoryLabel, type NewCategory } from "../categoryPaths.ts";
import { ItemSplit } from "./ItemSplit.tsx";
import { categoryMaker } from "./newCategory.ts";
import type { Batch } from "./types.ts";

/** `memo`: what the part paid for, when an order said; the editor shows it and saves it back. */
type SplitPart = { categoryId: string; amount: string; memo?: string | null; create?: NewCategory };

interface Props {
  t: Tx;
  proposal?: ReviewProposal;
  categories: Category[];
  batch: Batch;
  onDone: () => void;
}

/** A row whose order match is only suggested can be filed item by item; anything else is split by amount. */
export function SplitEditor(p: Props) {
  const suggested = !!p.t.store_order?.suggested && !p.t.splits.length;
  // undefined while it's being asked for
  const [order, setOrder] = useState<TransactionOrder | null | undefined>(suggested ? undefined : null);
  const [byAmount, setByAmount] = useState(false);
  useEffect(() => {
    if (!suggested) return;
    let live = true;
    api.transactionDetail(p.t.id).then(
      (d) => live && setOrder(d.order ?? null),
      () => live && setOrder(null),
    );
    return () => {
      live = false;
    };
  }, [p.t.id, p.t.version, suggested]);
  if (order === undefined) return <div className="split tw:text-muted-foreground">Loading…</div>;
  if (order?.byItem && !byAmount) return <ItemSplit key={`${order.chargeId}:${order.version}:${p.t.version}`} t={p.t} order={order} categories={p.categories} batch={p.batch} byAmount={() => setByAmount(true)} onDone={p.onDone} />;
  return <AmountSplit {...p} />;
}

function AmountSplit({ t, proposal, categories, batch, onDone }: Props) {
  const sign = t.amount < 0 ? -1 : 1;
  const initial: SplitPart[] = t.splits.length
    ? t.splits.map((s) => ({ categoryId: s.category_id ?? "", amount: (Math.abs(s.amount) / 100).toFixed(2), memo: s.memo }))
    : proposal?.parts
      ? proposal.parts.map((x) => ({ categoryId: x.categoryId ?? "", amount: (Math.abs(x.amount) / 100).toFixed(2), memo: x.memo }))
      : [
        { categoryId: t.category_id ?? "", amount: (Math.abs(t.amount) / 100).toFixed(2) },
        { categoryId: "", amount: "0.00" },
      ];
  const [parts, setParts] = useState(initial);
  const [picking, setPicking] = useState<number | null>(null);
  const cents = parts.map((p) => parseMoney(p.amount));
  const total = cents.reduce<number>((s, c) => s + (c ?? 0), 0) * sign;
  const left = t.amount - total;
  const valid = cents.every((c) => c != null) && left === 0 && parts.length >= 2;
  const save = async () => {
    // New categories made in a part are created and used as one action, so one undo takes both back.
    await batch(async (exec) => {
      const make = categoryMaker(exec);
      const splits: { categoryId: string | null; amount: number; memo?: string }[] = [];
      for (const [i, p] of parts.entries()) {
        let categoryId: string | null = p.categoryId || null;
        if (p.create) categoryId = await make(p.create);
        splits.push({ categoryId, amount: cents[i]! * sign, ...(p.memo ? { memo: p.memo } : {}) });
      }
      await exec({ type: "split", id: t.id, version: t.version, splits });
    }, "Split saved");
    onDone();
  };
  const named = parts.some((p) => p.memo);
  const setPart = (i: number, patch: Partial<SplitPart>) => setParts(parts.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className={named ? "split named" : "split"}>
      {parts.map((p, i) => {
        const cat = categories.find((c) => c.id === p.categoryId);
        return (
          <div key={i} className="part">
            <span className="cat-wrap">
              <button data-picker-toggle className={`cat-button ${cat || p.create ? "" : "none"}`} title={p.create ? `New category ${newCategoryLabel(p.create)}` : cat ? `${pathOf(cat)}${cat.visible ? "" : " (hidden)"}` : "Choose a category"} onClick={() => setPicking(picking === i ? null : i)}>
                {p.create ? `${newCategoryLabel(p.create)} (new)` : cat ? shortCategoryLabel(cat) : "Uncategorized"}
              </button>
              {picking === i && (
                <CategoryPicker
                  manage={() => go({ kind: "settings", section: "categories" })}
                  categories={categories}
                  current={p.create ? p.create.parentId : p.categoryId || null}
                  onPick={(id, _opts, create) => {
                    setPicking(null);
                    setPart(i, { categoryId: id ?? "", create });
                  }}
                  onClose={() => setPicking(null)}
                />
              )}
            </span>
            {named && (
              <span className="part-memo" title={p.memo ?? undefined}>
                {p.memo}
              </span>
            )}
            <input aria-label="Amount" value={p.amount} onChange={(e) => setPart(i, { amount: e.target.value })} />
            {parts.length > 2 && (
              <button className="link" onClick={() => setParts(parts.filter((_, j) => j !== i))}>
                remove
              </button>
            )}
          </div>
        );
      })}
      <div className="split-foot">
        <button className="link" onClick={() => setParts([...parts, { categoryId: "", amount: (Math.abs(left) / 100).toFixed(2) }])}>
          + Add
        </button>
        <span className={left === 0 ? "ok" : "warn"}>{left === 0 ? "Adds up" : `${money(Math.abs(left))} ${left * sign < 0 ? "over" : "left"}`}</span>
        <button className="primary" disabled={!valid} onClick={save}>
          Save split
        </button>
        <button onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
