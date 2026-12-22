import { num, type Category } from "../api.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import type { NewCategory } from "../categoryPaths.ts";

/** The bar over the list while rows are checked: what to do with them, or how far it has got. */
export function BulkBar(p: {
  checkedCount: number;
  progress: { verb: string; done: number; of: number } | null;
  total: number;
  offerAllMatching: boolean;
  onSelectAll: () => void;
  /** Checked rows with a duplicate question; -1 when that isn't known yet. */
  duplicates: number;
  onMerge: () => void;
  onApprove: () => void;
  categories: Category[];
  /** The category picker is open. */
  picking: boolean;
  setPicking: (open: boolean) => void;
  onCategory: (categoryId: string | null, create?: NewCategory) => void;
  onClear: () => void;
}) {
  return (
    <div className="bulk-bar" role="region" aria-label="Selected transactions">
      {p.progress ? (
        <span>
          {p.progress.verb} {num(p.progress.done)} of {num(p.progress.of)}…
        </span>
      ) : (
        <>
          <span>{num(p.checkedCount)} selected</span>
          {p.offerAllMatching && (
            <button className="link" onClick={p.onSelectAll}>
              Select all {num(p.total)} matching
            </button>
          )}
          {p.duplicates !== 0 && (
            <button className="primary" onClick={p.onMerge} title="Merge each checked row with the earlier row it duplicates">
              {/* A whole-list selection doesn't know its duplicates until it's resolved: no number then. */}
              Merge {p.duplicates < 0 ? "duplicates" : p.duplicates === 1 ? "1 duplicate" : `${num(p.duplicates)} duplicates`}
            </button>
          )}
          <button className={p.duplicates !== 0 ? "" : "primary"} onClick={p.onApprove}>
            Approve {p.checkedCount === 1 ? "it" : `all ${num(p.checkedCount)}`}
          </button>
          <span className="bulk-pick">
            <button data-picker-toggle onClick={() => p.setPicking(!p.picking)}>
              Set category…
            </button>
            {p.picking && <CategoryPicker categories={p.categories} onPick={(id, _opts, create) => p.onCategory(id, create)} onClose={() => p.setPicking(false)} />}
          </span>
          <button className="link" onClick={p.onClear}>
            Clear
          </button>
        </>
      )}
    </div>
  );
}
