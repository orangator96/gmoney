import { transferLabel } from "./rowState.ts";
import { categoryLabel as pathOf, money, shortCategoryLabel, type Account, type Category, type ReviewProposal, type Suggestion, type Tx } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { CategoryPicker } from "../CategoryPicker.tsx";
import type { NewCategory } from "../categoryPaths.ts";
import { go } from "../route.ts";
import { cn } from "../ui/cn.ts";
import { TipButton } from "../ui/tip-button.tsx";
import { markOf, SourceMark } from "./SourceMark.tsx";
import { splitGuess } from "./StoreOrder.tsx";
import { transferAccounts } from "./transfers.ts";

/** The category as a control, here and in the details panel: plain until pointed at or focused, dashed when guessed, outlined when empty. */
export const CONTROL =
  "tw:m-0 tw:flex tw:h-7 tw:w-full tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-2 tw:rounded-md tw:border tw:border-transparent tw:bg-transparent tw:px-2 tw:py-0 tw:text-left tw:text-sm tw:pointer-coarse:h-11 tw:[&>.source-mark]:m-0 tw:[&>.source-mark]:flex-none";
export const SETTLED = "tw:hover:border-input tw:focus-visible:border-input";
export const GUESS = "tw:border-dashed tw:border-input";
export const EMPTY = "tw:border-input tw:text-muted-foreground";
/** Text that isn't a control, lined up with the text inside one. */
const TEXT = "tw:block tw:truncate tw:px-2 tw:border tw:border-transparent";

/** The whole path, which the control may cut off. */
export const categoryTip = (c: Category) => `${pathOf(c)}${c.visible ? "" : " (hidden)"}`;

const splitNames = (t: Tx, categories: Category[]) => t.splits.map((x) => categories.find((c) => c.id === x.category_id)?.name ?? x.category ?? "?").join(" · ");

export function CategoryCell(p: {
  t: Tx;
  suggestion?: Suggestion;
  splitProposal?: ReviewProposal;
  /** The row's open category guess came from a store order. */
  orderGuess?: boolean;
  categories: Category[];
  accounts: Account[];
  picking: boolean;
  onPicking: (on: boolean) => void;
  onPick: (categoryId: string | null, opts: { next?: boolean }, create?: NewCategory) => void;
  onSkip: (next: boolean) => void;
  onTransfer: (accountId: string, opts: { next?: boolean }) => void;
  onSplit: () => void;
  /** Go to the other side of a linked transfer. */
  onOtherSide: () => void;
}) {
  const { t } = p;
  const canEdit = useCanEdit();
  if (t.is_starting_balance) return <span className={cn(TEXT, "tw:text-muted-foreground")}>Starting balance</span>;
  if (t.transfer_peer_id)
    return (
      <button type="button" className={cn(CONTROL, SETTLED, "tw:text-secondary-foreground")} title={`Transfer with ${t.transfer_account}. Go to the other side`} onClick={p.onOtherSide}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tw:flex-none">
          <path d="M4 8h15l-4-4M20 16H5l4 4" />
        </svg>
        <span className="tw:truncate">{transferLabel(t)}</span>
      </button>
    );
  const cat = p.categories.find((c) => c.id === t.category_id);
  // A transfer older than history needs no category, though one can still be given.
  const none = t.transfer_state === "before_history" ? "Transfer" : "Uncategorized";
  if (!canEdit) {
    if (t.tracking) return null;
    if (t.splits.length) return <span className={TEXT}>Split into {t.splits.length} · {splitNames(t, p.categories)}</span>;
    return <span className={cn(TEXT, !cat && "tw:text-muted-foreground")}>{cat ? shortCategoryLabel(cat) : none}</span>;
  }
  // While a transfer or duplicate question is open under the row, the category can't be edited.
  if (p.suggestion) return t.tracking || !cat ? null : <span className={cn(TEXT, "tw:text-muted-foreground")}>{shortCategoryLabel(cat)}</span>;
  // A tracking account takes no category: whatever was stored from before stays out of sight.
  if (t.tracking) return null;
  if (t.splits.length) {
    const text = `Split into ${t.splits.length} · ${splitNames(t, p.categories)}`;
    return (
      <TipButton className={cn(CONTROL, SETTLED)} onClick={p.onSplit} tip={text}>
        <span className="tw:truncate">{text}</span>
      </TipButton>
    );
  }
  const split = splitGuess(t, p.splitProposal);
  if (split) {
    return (
      <button type="button" data-picker-toggle className={cn(CONTROL, split.unfilled ? EMPTY : GUESS)} onClick={p.onSplit} title={split.why}>
        {!split.unfilled && <SourceMark source={split.order ? "order" : "model"} label={split.why} />}
        <span className="tw:truncate">{split.label}</span>
      </button>
    );
  }
  // Once approved, a row has no box to look at again, however its category was chosen.
  const guessed = !t.approved && t.category_id && t.category_source && t.category_source !== "user" && t.category_source !== "system";
  return (
    <div className="cat">
      <TipButton
        data-picker-toggle
        className={cn(CONTROL, guessed ? GUESS : cat || t.approved || none === "Transfer" ? SETTLED : EMPTY, cat && !cat.visible && "tw:italic tw:opacity-70")}
        onClick={() => p.onPicking(!p.picking)}
        tip={cat ? categoryTip(cat) : null}
        quiet={p.picking}
      >
        {guessed && <SourceMark source={markOf(t, p.orderGuess)} label={t.category_source === "imported" && t.category_hint ? `From ${t.category_hint.label}: “${t.category_hint.text}”. Approve to keep it, or pick another category.` : undefined} />}
        <span className="tw:truncate">
          {cat ? shortCategoryLabel(cat) : none}
          {cat && !cat.visible && <span className="hidden-tag"> hidden</span>}
        </span>
      </TipButton>
      {p.picking && (
        <CategoryPicker
          categories={p.categories}
          current={t.category_id}
          onPick={(id, opts, create) => p.onPick(id, opts, create)}
          onClose={() => p.onPicking(false)}
          onSkip={p.onSkip}
          manage={() => {
            p.onPicking(false);
            go({ kind: "settings", section: "categories", id: t.category_id ?? undefined });
          }}
          onSplit={() => {
            p.onPicking(false);
            p.onSplit();
          }}
          transfer={{ accounts: transferAccounts(p.accounts, t.account_id), outflow: t.amount < 0, onPick: p.onTransfer }}
        />
      )}
    </div>
  );
}
