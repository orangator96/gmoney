import { categoryLabel as pathOf, money, shortCategoryLabel, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import type { NewCategory } from "../categoryPaths.ts";
import { DuplicateQuestion, reasonsTitle } from "./RowQuestions.tsx";
import { SourceMark } from "./SourceMark.tsx";
import { transferAccounts } from "./transfers.ts";
import type { Run } from "./types.ts";

export function CategoryCell(p: {
  t: Tx;
  suggestion?: Suggestion;
  splitProposal?: ReviewProposal;
  categories: Category[];
  accounts: Account[];
  picking: boolean;
  onPicking: (on: boolean) => void;
  onPick: (categoryId: string | null, opts: { approve: boolean; next?: boolean }, create?: NewCategory) => void;
  onTransfer: (accountId: string, opts: { approve: boolean; next?: boolean }) => void;
  onSplit: () => void;
  run: Run;
}) {
  const { t, suggestion: s, run } = p;
  const canEdit = useCanEdit();
  // Asked on both rows of a pair, each naming the other one; either answer settles it for both.
  const other = s && (s.transaction.id === t.id ? s.other : s.transaction);
  if (t.is_starting_balance) return <span className="muted">Starting balance</span>;
  if (t.transfer_peer_id) return <span className="transfer">⇄ Transfer with {t.transfer_account}</span>;
  if (!canEdit) {
    if (t.tracking) return null;
    const names = t.splits.length ? t.splits.map((x) => p.categories.find((c) => c.id === x.category_id)?.name ?? x.category ?? "?").join(" · ") : null;
    const own = p.categories.find((c) => c.id === t.category_id);
    return names ? <span>Split into {t.splits.length} · {names}</span> : <span className={own ? "" : "muted"}>{own ? shortCategoryLabel(own) : "Uncategorized"}</span>;
  }
  if (s?.kind === "transfer")
    return (
      <div className="inline-q">
        <span className="transfer" title={reasonsTitle(s)}>
          ↔ Matches {money(other!.amount)} in {other!.account}
        </span>
        <button className="primary small" onClick={() => run({ type: "acceptSuggestion", suggestionId: s.id }, "Linked as a transfer. Similar ones will link automatically.")}>
          Confirm
        </button>
        <button className="small" onClick={() => run({ type: "rejectSuggestion", suggestionId: s.id }, "Not a transfer")}>
          Not a transfer
        </button>
      </div>
    );
  if (s?.kind === "duplicate") return <DuplicateQuestion s={s} other={other!} run={run} />;
  // A tracking account takes no category: whatever was stored from before stays out of sight.
  if (t.tracking) return null;
  if (t.splits.length)
    return (
      <button className="link" onClick={p.onSplit}>
        Split into {t.splits.length} · {t.splits.map((x) => p.categories.find((c) => c.id === x.category_id)?.name ?? x.category ?? "?").join(" · ")}
      </button>
    );
  const sp = p.splitProposal;
  if (sp?.parts && !t.category_id && !t.approved) {
    const names = sp.parts.map((x) => x.categoryPath?.split(" › ").pop() ?? "?");
    const detail = sp.parts.map((x, i) => `${names[i]} ${money(x.amount)}`).join(", ");
    return (
      <div className="cat">
        <button data-picker-toggle className="cat-button guessed" onClick={p.onSplit} title={`Split guessed by Glen: ${detail}. Approve to keep it, S to adjust.`}>
          <SourceMark source="model" label={`Split guessed by Glen: ${detail}. Approve to keep it, S to adjust.`} />
          {names.join(" · ")}
        </button>
      </div>
    );
  }
  const cat = p.categories.find((c) => c.id === t.category_id);
  const guessed = t.category_id && t.category_source && t.category_source !== "user" && t.category_source !== "system";
  return (
    <div className="cat">
      <button data-picker-toggle className={`cat-button ${cat ? "" : "none"} ${guessed ? "guessed" : ""} ${cat && !cat.visible ? "hidden-cat" : ""}`} onClick={() => p.onPicking(!p.picking)} title={cat ? `${pathOf(cat)}${cat.visible ? "" : " (hidden)"}. Change the category (C)` : "Change the category (C)"}>
        {guessed && <SourceMark source={t.category_source!} label={t.category_source === "imported" && t.category_hint ? `From ${t.category_hint.label}: “${t.category_hint.text}”. Approve to keep it, or pick another category.` : undefined} />}
        {cat ? shortCategoryLabel(cat) : "Uncategorized"}
        {cat && !cat.visible && <span className="hidden-tag"> hidden</span>}
      </button>
      {p.picking && (
        <CategoryPicker
          categories={p.categories}
          current={t.category_id}
          onPick={(id, opts, create) => p.onPick(id, opts, create)}
          onClose={() => p.onPicking(false)}
          transfer={{ accounts: transferAccounts(p.accounts, t.account_id), outflow: t.amount < 0, onPick: p.onTransfer }}
        />
      )}
    </div>
  );
}
