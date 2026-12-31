import { num, type Category, type TransferPlan } from "../api.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import type { NewCategory } from "../categoryPaths.ts";
import { Button } from "../ui/button.tsx";

const REASONS = { none: "no match", several: "several matches", look: "to look at" } as const;

/** "8 to link · 3 left: 2 no match, 1 several matches". The first figure counts transfers, so two checked sides are one. */
function planWords(plan: TransferPlan): string {
  const why = (Object.keys(REASONS) as (keyof typeof REASONS)[])
    .map((r) => [plan.left.filter((l) => l.reason === r).length, REASONS[r]] as const)
    .filter(([n]) => n)
    .map(([n, words]) => `${num(n)} ${words}`);
  return [
    plan.pairs.length ? `${num(plan.pairs.length)} to link` : "Nothing to link",
    ...(plan.left.length ? [`${num(plan.left.length)} left: ${why.join(", ")}`] : []),
    ...(plan.linked ? [`${num(plan.linked)} already linked`] : []),
  ].join(" · ");
}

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
  /** Given when every checked row is approved: it takes Approve's place. */
  onUnapprove?: () => void;
  /** Given when a checked row has a date the bank changed. */
  onKeepDate?: () => void;
  categories: Category[];
  /** The category picker is open. */
  picking: boolean;
  setPicking: (open: boolean) => void;
  onCategory: (categoryId: string | null, create?: NewCategory) => void;
  onTransfer: () => void;
  /** What linking the checked rows as transfers would do, while the person decides. */
  plan: TransferPlan | null;
  onLink: () => void;
  onCancelLink: () => void;
  onMove: () => void;
  /** Given when the two checked rows could be one transaction. */
  onMergePair?: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  // On the dark bar: the main action is light, the others outlined or bare in the bar's own color.
  const main = "tw:bg-card tw:text-foreground";
  const plain = "tw:border-current tw:bg-transparent tw:text-inherit tw:enabled:hover:bg-transparent tw:enabled:hover:opacity-80";
  const bare = "tw:text-inherit tw:enabled:hover:bg-transparent tw:enabled:hover:underline";
  return (
    <div
      className="bulk-bar tw:flex tw:min-h-12 tw:flex-wrap tw:items-center tw:gap-2 tw:rounded-2xl tw:bg-foreground tw:py-2 tw:pr-2 tw:pl-4 tw:text-background tw:shadow-lg"
      role="region"
      aria-label="Selected transactions"
    >
      {p.progress ? (
        <span className="tw:pr-2">
          {p.progress.verb} {num(p.progress.done)} of {num(p.progress.of)}…
        </span>
      ) : p.plan ? (
        <>
          <span className="tw:mr-2 tw:font-semibold">{planWords(p.plan)}</span>
          {p.plan.pairs.length > 0 && (
            <Button variant="primary" size="control" className={main} onClick={p.onLink}>
              Link {num(p.plan.pairs.length)}
            </Button>
          )}
          <Button variant="ghost" size="control" className={bare} onClick={p.onCancelLink}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <span className="tw:mr-2 tw:font-semibold">{num(p.checkedCount)} selected</span>
          {p.offerAllMatching && (
            <Button variant="ghost" size="control" className={bare} onClick={p.onSelectAll}>
              Select all {num(p.total)} matching
            </Button>
          )}
          {p.duplicates !== 0 && (
            <Button variant="primary" size="control" className={main} onClick={p.onMerge} title="Merge each checked row with the earlier row it duplicates">
              {/* A whole-list selection doesn't know its duplicates until it's resolved: no number then. */}
              Merge {p.duplicates < 0 ? "duplicates" : p.duplicates === 1 ? "1 duplicate" : `${num(p.duplicates)} duplicates`}
            </Button>
          )}
          <Button variant={p.duplicates !== 0 ? "outline" : "primary"} size="control" className={p.duplicates !== 0 ? plain : main} onClick={p.onUnapprove ?? p.onApprove}>
            {p.onUnapprove ? "Unapprove" : "Approve"} {p.checkedCount === 1 ? "it" : `all ${num(p.checkedCount)}`}
          </Button>
          {p.onKeepDate && (
            <Button variant="outline" size="control" className={plain} onClick={p.onKeepDate}>
              Keep old date
            </Button>
          )}
          <span className="bulk-pick">
            <Button variant="outline" size="control" className={plain} data-picker-toggle onClick={() => p.setPicking(!p.picking)}>
              Set category…
            </Button>
            {p.picking && <CategoryPicker categories={p.categories} onTransfer={p.onTransfer} onPick={(id, _opts, create) => p.onCategory(id, create)} onClose={() => p.setPicking(false)} />}
          </span>
          <Button variant="outline" size="control" className={plain} onClick={p.onMove}>
            Move…
          </Button>
          {p.onMergePair && (
            <Button variant="outline" size="control" className={plain} onClick={p.onMergePair}>
              Merge…
            </Button>
          )}
          <Button variant="outline" size="control" className={plain} onClick={p.onDelete}>
            Delete…
          </Button>
          <Button variant="ghost" size="control" className={bare} onClick={p.onClear}>
            Clear
          </Button>
        </>
      )}
    </div>
  );
}
