/**
 * Settings, "Backups and data", the download rows (docs/mockups/Backups.dc.html): the open household as a gmoney file
 * (its owner only), CSV or JSON.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useIsOwner } from "./access.ts";
import { api, saveDownload, type Account, type ClosedAccount, type Household, type ReportAccounts } from "./api.ts";
import { PHONE, useMedia } from "./layout.ts";
import { AccountsPicker } from "./reports/Pickers.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";

type Notify = (t: string, k?: any) => void;

export function DownloadsSettings({ notify, accounts, closedAccounts }: { notify: Notify; accounts: Account[]; closedAccounts: ClosedAccount[] }) {
  const phone = useMedia(PHONE);
  const owner = useIsOwner();
  const [household, setHousehold] = useState<Household>();
  // The picker names the choice ("all", "tracking", a list); the ids are what it ticked, and none means every account.
  const [choice, setChoice] = useState<{ value: ReportAccounts; ids: string[] }>({ value: "all", ids: [] });
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    api.households().then((h) => setHousehold(h.households.find((x) => x.id === h.current)), (e) => notify(e.message, "trouble"));
  }, [notify]);

  const save = async (what: string, path: string) => {
    setBusy(what);
    try {
      await saveDownload(path);
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(undefined);
    }
  };

  // A picked account may be gone since (deleted in another tab).
  const every = [...accounts, ...closedAccounts];
  const picked = choice.value === "all" ? [] : choice.ids.filter((id) => every.some((a) => a.id === id));
  const label = !picked.length ? "All accounts" : picked.length === 1 ? every.find((a) => a.id === picked[0])!.name : `${picked.length} accounts`;
  const query = picked.map((id) => `account=${encodeURIComponent(id)}`).join("&");
  const row = (name: string, about: string, path: string, extra?: ReactNode) => (
    <div key={name} className={cn("tw:flex tw:items-center tw:gap-4 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:pr-2 tw:pl-4 tw:last:border-b-0", phone ? "tw:min-h-16 tw:flex-wrap tw:gap-2 tw:py-2" : "tw:min-h-12")}>
      <span className={cn("tw:font-semibold", phone ? "tw:min-w-0 tw:flex-1" : "tw:w-24 tw:flex-none")}>
        {name}
        {phone && <span className="tw:block tw:text-xs tw:font-normal tw:text-muted-foreground">{about}</span>}
      </span>
      {!phone && <span className="tw:min-w-0 tw:flex-1 tw:text-muted-foreground">{about}</span>}
      {extra}
      <Button variant="outline" size={phone ? "icon" : "control"} aria-label={`Download ${name}`} title={`Download ${name}`} disabled={busy !== undefined} onClick={() => save(name, path)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
        </svg>
        {!phone && (busy === name ? "Downloading…" : "Download")}
      </Button>
    </div>
  );

  if (!household) return null;
  return (
    <section className="tw:flex tw:max-w-[720px] tw:flex-col tw:gap-3 tw:text-sm" aria-label="Downloads">
      <h2 className="tw:m-0 tw:text-[16px] tw:font-semibold">Download {household.name}</h2>
      <div className="tw:rounded-2xl tw:border tw:border-border tw:bg-card">
        {owner && row("gmoney file", "Everything but bank links. Opens in gmoney", "/export/file")}
        {row(
          "CSV",
          "Transactions with account, payee and category",
          `/export/csv${query ? `?${query}` : ""}`,
          <AccountsPicker
            value={picked.length ? choice.value : "all"}
            label={<span className="tw:min-w-0 tw:truncate">{label}</span>}
            accounts={accounts}
            closedAccounts={closedAccounts}
            empty="all"
            align="right"
            onChange={(value, ids) => setChoice({ value, ids })}
            className="tw:max-w-40 tw:lg:max-w-56"
          />,
        )}
        {row("JSON", "Accounts, categories and transactions", "/export/json")}
      </div>
    </section>
  );
}
