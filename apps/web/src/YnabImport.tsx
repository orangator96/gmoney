// The preview of a YNAB register (docs/mockups/YnabImport.dc.html): which account and category each of YNAB's names
// goes to, and what would be added. Every change asks the server again; the numbers dim until it answers.
import { useEffect, useRef, useState } from "react";
import { api, categoryLabel, money, num, DATE_FORMAT_LABELS, type Account, type Category, type DateFormat, type ImportPreview, type YnabChoices, type YnabPreview } from "./api.ts";
import { CategoryPicker } from "./CategoryPicker.tsx";
import { createForImport } from "./ImportCategories.tsx";
import { ACCOUNT_TYPES, type ImportResult } from "./ImportDialog.tsx";
import { showDate } from "./dates.ts";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";
import { StatusWord } from "./ui/status-word.tsx";
import { Tabs } from "./ui/tabs.tsx";

type AccountRow = YnabPreview["accounts"][number];
type Item = YnabPreview["categories"][number];

const SELECT = "tw:h-7 tw:py-0 tw:min-w-0 tw:rounded-md tw:border tw:border-input tw:bg-card tw:px-2 tw:text-sm tw:text-foreground tw:pointer-coarse:h-11 tw:pointer-coarse:text-base";
const CHECK = "tw:m-0 tw:size-4 tw:flex-none tw:accent-primary";
const BOX = "tw:flex-none tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:bg-card";
const TH = "tw:h-9 tw:whitespace-nowrap tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-3 tw:text-xs tw:font-semibold tw:text-muted-foreground";
const TD = "tw:h-11 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-3 tw:py-1";
const NUM = "tw:text-right tw:tabular-nums";

export function YnabImport(p: { preview: ImportPreview; accounts: Pick<Account, "id" | "name">[]; categories: Category[]; onClose: () => void; onDone: (r: ImportResult) => void }) {
  const [preview, setPreview] = useState(p.preview);
  const [choices, setChoices] = useState<YnabChoices>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLeftovers, setShowLeftovers] = useState(false);
  const [showCategories, setShowCategories] = useState(false);
  const phone = useMedia(PHONE);
  const first = useRef(true);
  const asked = useRef(0);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const mine = ++asked.current;
    setLoading(true);
    api
      .previewImport(preview.token, { ynab: choices })
      .then((np) => {
        if (mine !== asked.current) return;
        setPreview(np);
        setError(null);
      })
      .catch((e) => mine === asked.current && setError(e.message))
      .finally(() => mine === asked.current && setLoading(false));
  }, [choices, preview.token]);

  const y = preview.ynab!;
  const review = choices.leftovers === "review";
  const answer = (name: string) => choices.accounts?.[name] ?? {};
  const setAccount = (name: string, patch: NonNullable<YnabChoices["accounts"]>[string]) =>
    setChoices((c) => ({ ...c, accounts: { ...c.accounts, [name]: { ...c.accounts?.[name], ...patch } } }));
  const skipped = (a: AccountRow) => answer(a.name).skip ?? a.skip;
  const chosen = y.accounts.filter((a) => !skipped(a));
  const total = chosen.reduce((n, a) => n + a.older + (review ? a.leftovers : 0), 0);

  const commit = async () => {
    setBusy(true);
    try {
      p.onDone(await api.commitImport(preview.token, { ynab: choices }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const goes = (a: AccountRow) => {
    const picked = answer(a.name).accountId ?? a.accountId ?? "new";
    const listed = p.accounts.some((x) => x.id === picked);
    return (
      <div className="tw:flex tw:min-w-0 tw:gap-2">
        <select className={cn(SELECT, "tw:w-0 tw:flex-1")} aria-label={`Where ${a.name} goes`} value={picked} disabled={skipped(a) || busy} onChange={(e) => setAccount(a.name, { accountId: e.target.value })}>
          <option value="new">New account</option>
          {!listed && picked !== "new" && <option value={picked}>{a.name}</option>}
          {p.accounts.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {picked === "new" && (
          <select className={cn(SELECT, "tw:w-32 tw:flex-none")} aria-label={`Kind of account for ${a.name}`} value={answer(a.name).type ?? a.type} disabled={skipped(a) || busy} onChange={(e) => setAccount(a.name, { type: e.target.value })}>
            {ACCOUNT_TYPES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  };

  const include = (a: AccountRow) => <input type="checkbox" className={CHECK} checked={!skipped(a)} disabled={busy} aria-label={`Import ${a.name}`} onChange={(e) => setAccount(a.name, { skip: !e.target.checked })} />;
  const words = (a: AccountRow) => (
    <>
      {a.closed && <StatusWord className="tw:ml-2">Closed</StatusWord>}
      {!a.onBudget && <StatusWord className="tw:ml-2">Tracking only</StatusWord>}
    </>
  );
  const count = (n: number) => (n ? num(n) : "");
  const dim = loading ? "tw:opacity-50" : "";

  const accounts = phone ? (
    y.accounts.map((a) => (
      <div key={a.name} className={cn(BOX, "tw:flex tw:flex-col tw:gap-2 tw:px-3 tw:pb-3")}>
        <label className="tw:flex tw:min-h-11 tw:items-center tw:gap-3">
          {include(a)}
          <span className="tw:min-w-0 tw:font-medium">
            {a.name}
            {words(a)}
          </span>
        </label>
        {goes(a)}
        <div className={cn("tw:text-xs tw:text-muted-foreground tw:tabular-nums", dim)}>
          {[a.older && `${num(a.older)} to add`, a.matched && `${num(a.matched)} matched`].filter(Boolean).join(" · ")}
          {a.leftovers > 0 && <span className="tw:font-semibold tw:text-warning">{a.older || a.matched ? " · " : ""}{num(a.leftovers)} not at your bank</span>}
        </div>
      </div>
    ))
  ) : (
    <div className={BOX}>
      <table className="tw:w-full tw:border-separate tw:border-spacing-0">
        <thead>
          <tr className="tw:text-left">
            <th className={cn(TH, "tw:w-10")} />
            <th className={TH}>In YNAB</th>
            <th className={cn(TH, "tw:w-84")}>Goes into</th>
            <th className={cn(TH, NUM)} title="Older than what gmoney already has">
              To add
            </th>
            <th className={cn(TH, NUM)} title="Already in gmoney. They take the payee, category and memo from YNAB where you haven't set your own">
              Matched
            </th>
            <th className={cn(TH, NUM)} title="In YNAB, but not in your bank's history in gmoney">
              Not at your bank
            </th>
          </tr>
        </thead>
        <tbody>
          {y.accounts.map((a) => (
            <tr key={a.name}>
              <td className={TD}>{include(a)}</td>
              <td className={cn(TD, "tw:whitespace-nowrap")}>
                <span className="tw:font-medium">{a.name}</span>
                {words(a)}
              </td>
              <td className={TD}>{goes(a)}</td>
              <td className={cn(TD, NUM, dim)}>{count(a.older)}</td>
              <td className={cn(TD, NUM, dim)}>{count(a.matched)}</td>
              <td className={cn(TD, NUM, dim, "tw:font-semibold tw:text-warning")}>{count(a.leftovers)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const known = y.categories.filter((c) => c.categoryId).length;
  const fresh = y.categories.filter((c) => !(c.text in (choices.categories ?? {})) && c.create).length;
  const body = (
    <>
      {accounts}

      {y.leftovers.length > 0 && (
        <div className={BOX}>
          <div className="tw:flex tw:min-h-12 tw:flex-wrap tw:items-center tw:gap-3 tw:px-3">
            <span className={cn("tw:flex-1", dim)}>
              {num(y.leftovers.length)} {y.leftovers.length === 1 ? "transaction isn't" : "transactions aren't"} at your bank
            </span>
            <Button variant="link" onClick={() => setShowLeftovers(!showLeftovers)} aria-expanded={showLeftovers}>
              {showLeftovers ? "Hide" : "Show"}
            </Button>
            <Tabs
              label="Transactions that are not at your bank"
              items={[
                { key: "leave", label: "Leave out" },
                { key: "review", label: "Add to review" },
              ]}
              value={choices.leftovers ?? "leave"}
              onChange={(leftovers) => setChoices((c) => ({ ...c, leftovers }))}
            />
          </div>
          {showLeftovers && (
            <ul className="tw:m-0 tw:max-h-60 tw:list-none tw:overflow-auto tw:p-0">
              {y.leftovers.map((l, i) => (
                <li key={i} className="tw:flex tw:flex-wrap tw:gap-x-3 tw:border-0 tw:border-t tw:border-solid tw:border-border tw:px-3 tw:py-2">
                  <span className="tw:w-20 tw:flex-none tw:tabular-nums tw:text-muted-foreground">{showDate(l.date)}</span>
                  <span className="tw:text-muted-foreground">{y.accounts[l.account].name}</span>
                  <span className="tw:flex-1">{l.payee}</span>
                  <span className={cn("tw:tabular-nums", l.amount < 0 ? "tw:text-destructive" : "tw:text-success")}>{money(l.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {y.categories.length > 0 && (
        <div className={cn(BOX, showCategories && "tw:overflow-visible")}>
          <Button variant="ghost" className="tw:min-h-12 tw:w-full tw:justify-start tw:gap-3 tw:px-3" aria-expanded={showCategories} onClick={() => setShowCategories(!showCategories)}>
            <span className="tw:flex-1 tw:text-left">Categories</span>
            <span className="tw:text-xs tw:text-muted-foreground">
              {num(known)} match, {num(fresh)} new
            </span>
            <span aria-hidden="true">{showCategories ? "▴" : "▾"}</span>
          </Button>
          {showCategories && (
            <CategoryList items={y.categories} categories={p.categories} chosen={choices.categories ?? {}} disabled={busy} onPick={(text, id) => setChoices((c) => ({ ...c, categories: { ...c.categories, [text]: id } }))} />
          )}
        </div>
      )}
    </>
  );

  const importButton = (
    <Button variant="primary" size="control" className={phone ? "tw:flex-1" : ""} disabled={!chosen.length || busy || loading} onClick={commit}>
      {total ? `Import ${num(total)} ${total === 1 ? "transaction" : "transactions"}` : "Import"}
    </Button>
  );

  return (
    <Modal label="Import from YNAB" className={phone ? "tw:p-0" : ""} onClose={() => !busy && p.onClose()}>
      <div className={cn("modal tw:box-border tw:flex tw:flex-col tw:gap-4", phone && "tw:min-h-full tw:w-full tw:rounded-none tw:p-4 tw:pb-0")}>
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-3">
          {phone && (
            <Button variant="icon" size="icon" aria-label="Close" title="Close" disabled={busy} onClick={p.onClose}>
              ✕
            </Button>
          )}
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">Import from YNAB</h1>
          <span className="tw:text-xs tw:text-muted-foreground tw:tabular-nums">
            {showDate(y.range.start)} to {showDate(y.range.end)}
          </span>
          {y.dateOptions.length > 1 && (
            <select className={SELECT} aria-label="Date order" value={choices.dateFormat ?? y.dateFormat} disabled={busy} onChange={(e) => setChoices((c) => ({ ...c, dateFormat: e.target.value as DateFormat }))}>
              {y.dateOptions.map((f) => (
                <option key={f} value={f}>
                  {DATE_FORMAT_LABELS[f]}
                </option>
              ))}
            </select>
          )}
        </div>
        {body}
        {preview.notes.map((n) => (
          <p key={n} className="hint">
            {n}
          </p>
        ))}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <footer className={cn("tw:items-center", phone && "tw:sticky tw:bottom-0 tw:-mx-4 tw:mt-auto tw:border-0 tw:border-t tw:border-solid tw:border-border tw:bg-sidebar tw:px-4 tw:py-3")}>
          {busy && (
            <span className="import-busy" role="status" aria-live="polite">
              <span className="import-spinner" aria-hidden="true" />
              Importing…
            </span>
          )}
          {!phone && (
            <Button variant="ghost" size="control" disabled={busy} onClick={p.onClose}>
              Cancel
            </Button>
          )}
          {importButton}
        </footer>
      </div>
    </Modal>
  );
}

function CategoryList(p: { items: Item[]; categories: Category[]; chosen: Record<string, string | null>; disabled: boolean; onPick: (text: string, id: string | null) => void }) {
  const [picking, setPicking] = useState<string | null>(null);
  const byId = new Map(p.categories.map((c) => [c.id, c]));
  return (
    <ul className="tw:m-0 tw:list-none tw:p-0">
      {p.items.map((it) => {
        const id = it.text in p.chosen ? p.chosen[it.text] : it.categoryId;
        const create = it.text in p.chosen ? null : it.create;
        const c = id ? byId.get(id) : undefined;
        return (
          <li key={it.text} className="tw:flex tw:flex-wrap tw:items-center tw:gap-3 tw:border-0 tw:border-t tw:border-solid tw:border-border tw:px-3 tw:py-1">
            <span className="tw:min-w-40 tw:flex-1">{it.text}</span>
            <span className="tw:w-16 tw:text-right tw:tabular-nums" title="Rows">
              {num(it.count)}
            </span>
            <span className="tw:relative tw:w-84 tw:max-w-full">
              <button type="button" data-picker-toggle className={cn(SELECT, "tw:w-full tw:cursor-pointer tw:text-left")} disabled={p.disabled} aria-label={`Category for ${it.text}`} onClick={() => setPicking(picking === it.text ? null : it.text)}>
                {create ? (
                  <>
                    <b className="tw:mr-1 tw:rounded-md tw:bg-sidebar-accent tw:px-1 tw:text-xs tw:text-primary">New</b>
                    {[create.parent, create.name].filter(Boolean).join(" › ")}
                  </>
                ) : c ? (
                  categoryLabel(c)
                ) : (
                  "Uncategorized"
                )}
              </button>
              {picking === it.text && (
                <CategoryPicker
                  categories={p.categories}
                  current={id}
                  onClose={() => setPicking(null)}
                  onPick={async (picked, _opts, made) => {
                    const target = made ? await createForImport(made) : picked;
                    setPicking(null);
                    p.onPick(it.text, target);
                  }}
                />
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
