/**
 * Settings, "Backups and data" (docs/mockups/Backups.dc.html and BackupsStates.dc.html). Whoever runs the server sets the
 * schedule and makes, downloads and deletes backups; a household's owner sees when they were made and restores from one.
 */
import { useCallback, useEffect, useState } from "react";
import { api, fetchBackup, type Backup, type Backups, type Household, type LeftOut } from "./api.ts";
import { showDate, showMoment } from "./dates.ts";
import { useMedia, PHONE } from "./layout.ts";
import { clearStacks } from "./undo.ts";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Dialog } from "./Dialog.tsx";

type Notify = (t: string, k?: any) => void;
type Ask = { kind: "restore" | "download" | "delete"; backup: Backup };

const README = "https://github.com/orangator96/gmoney#backups";
const KIND = { daily: "Daily", manual: "By hand", restore: "Before a restore" };
const MADE = { daily: "made on the schedule", manual: "made by hand", restore: "made before a restore" };
const size = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const leftOut = ({ names, others }: LeftOut) => [...names, ...(others ? [`${others}${names.length ? " other" : ""} household${others === 1 ? "" : "s"}`] : [])].join(", ");
const label = (b: Backup) => `${b.deleted ? "Deleted" : KIND[b.kind]}${b.downloadedAt ? ` · downloaded ${showDate(b.downloadedAt)}` : ""}${b.missing ? ` · without ${leftOut(b.missing)}` : ""}`;

const SELECT = "tw:h-8 tw:rounded-md tw:border tw:border-input tw:bg-card tw:px-2 tw:text-sm tw:text-foreground tw:pointer-coarse:h-11";

export function BackupsSettings({ notify }: { notify: Notify }) {
  const phone = useMedia(PHONE);
  const [data, setData] = useState<Backups>();
  const [household, setHousehold] = useState<Household>();
  const [ask, setAsk] = useState<Ask>();
  const [busy, setBusy] = useState<"backup" | "dialog">();
  const [menu, setMenu] = useState<string>();
  const server = data?.server;

  // A 403 is no news: the page mounts this until it knows the role, then takes it away.
  const load = useCallback(() => api.backups().then(setData, (e) => (e.status === 403 ? undefined : notify(e.message, "error"))), [notify]);
  useEffect(() => {
    load();
    api.households().then((h) => setHousehold(h.households.find((x) => x.id === h.current)), () => {});
  }, [load]);
  // A backup the schedule (or another tab) started: look again until it's done.
  const elsewhere = !!server?.running && busy !== "backup";
  useEffect(() => {
    if (!elsewhere) return;
    const t = window.setInterval(load, 3000);
    return () => window.clearInterval(t);
  }, [elsewhere, load]);

  const attempt = async (what: "backup" | "dialog", work: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await work();
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(undefined);
      setAsk(undefined);
      await load();
    }
  };

  const confirm = ({ kind, backup }: Ask) =>
    attempt("dialog", async () => {
      if (kind === "delete") return api.deleteBackup(backup.id);
      if (kind === "download") {
        const { blob, name } = await fetchBackup(backup.id);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
        return;
      }
      await api.restoreBackup(backup.id, household!.id);
      // What's on screen and what Undo remembers belong to the data that was replaced.
      clearStacks();
      location.reload();
    });

  if (!data) return null;
  const backingUp = busy === "backup" || !!server?.running;

  const restoreButton = (b: Backup) =>
    b.canRestore && household ? (
      <Button variant="outline" size="inline" onClick={() => setAsk({ kind: "restore", backup: b })}>
        Restore
      </Button>
    ) : null;
  const iconButton = (name: string, path: string, onClick: () => void) => (
    <Button variant="icon" size="inline" aria-label={name} title={name} onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
    </Button>
  );
  const fileButtons = (b: Backup) =>
    server && !b.deleted ? (
      <>
        {iconButton("Download", "M12 4v11M7 11l5 5 5-5M5 20h14", () => setAsk({ kind: "download", backup: b }))}
        {iconButton("Delete", "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", () => setAsk({ kind: "delete", backup: b }))}
      </>
    ) : null;

  return (
    <section className="tw:flex tw:max-w-[720px] tw:flex-col tw:gap-3 tw:text-sm" aria-label="Backups">
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        <h2 className="tw:m-0 tw:mr-auto tw:text-[16px] tw:font-semibold">Backups</h2>
        {server && (
          <>
            <select className={SELECT} aria-label="How often" value={server.every} onChange={(e) => attempt("dialog", () => api.setBackupSettings({ every: e.target.value }))}>
              <option value="day">Every day</option>
              <option value="week">Every week</option>
              <option value="off">Off</option>
            </select>
            <select className={SELECT} aria-label="How many daily backups to keep" value={server.keep} onChange={(e) => attempt("dialog", () => api.setBackupSettings({ keep: Number(e.target.value) }))}>
              {[3, 7, 14, 30].map((n) => (
                <option key={n} value={n}>
                  Keep {n}
                </option>
              ))}
            </select>
            <Button variant="primary" size="control" disabled={backingUp} onClick={() => attempt("backup", api.backupNow)}>
              {backingUp ? "Backing up…" : "Back up now"}
            </Button>
          </>
        )}
      </div>

      {server?.sameDisk && (
        <Warning>
          {phone ? "On the same disk as your data." : "Backups are on the same disk as your data."}{" "}
          <a className="tw:text-primary" href={README} target="_blank" rel="noreferrer noopener">
            Use another disk
          </a>
        </Warning>
      )}
      {server?.lastError && (
        <Warning>
          {showMoment(server.lastError.at)} failed: {server.lastError.message}.
        </Warning>
      )}

      {server?.incomplete && (
        <Warning>
          {showMoment(server.incomplete.at)} left out {leftOut(server.incomplete)}: the data is damaged or missing.
        </Warning>
      )}

      {data.backups.length === 0 ? (
        <div className="tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:px-4 tw:py-3 tw:text-muted-foreground">No backups yet</div>
      ) : (
        <ul className="tw:m-0 tw:list-none tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:p-0">
          {data.backups.map((b) => (
            <li key={b.id} className={cn("tw:flex tw:items-center tw:gap-3 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-3 tw:last:border-b-0", phone ? "tw:min-h-16" : "tw:min-h-[45px]")}>
              {phone ? (
                <>
                  <span className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
                    <span className="tw:tabular-nums">{showMoment(b.at)}</span>
                    <span className="tw:text-xs tw:text-muted-foreground">
                      {label(b)}
                      {b.bytes !== undefined && ` · ${size(b.bytes)}`}
                    </span>
                  </span>
                  {restoreButton(b)}
                  {server && !b.deleted && (
                    <span className="tw:relative">
                      <Button variant="icon" size="icon" aria-label="Download or delete" title="Download or delete" aria-expanded={menu === b.id} onClick={() => setMenu(menu === b.id ? undefined : b.id)}>
                        ⋯
                      </Button>
                      {menu === b.id && (
                        <span className="tw:absolute tw:top-full tw:right-0 tw:z-10 tw:flex tw:gap-1 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:p-1 tw:shadow-md" onClick={() => setMenu(undefined)}>
                          {fileButtons(b)}
                        </span>
                      )}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className="tw:w-[170px] tw:flex-none tw:tabular-nums">{showMoment(b.at)}</span>
                  <span className="tw:min-w-0 tw:flex-1 tw:text-muted-foreground">{label(b)}</span>
                  {b.bytes !== undefined && <span className="tw:flex-none tw:text-muted-foreground tw:tabular-nums">{size(b.bytes)}</span>}
                  <span className="tw:flex tw:min-w-[150px] tw:flex-none tw:justify-end tw:gap-2">
                    {restoreButton(b)}
                    {fileButtons(b)}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {ask && (
        <Dialog
          title={ask.kind === "restore" ? `Restore ${household!.name}?` : ask.kind === "download" ? "Download this backup?" : "Delete this backup?"}
          busy={busy === "dialog"}
          onClose={() => setAsk(undefined)}
        >
          <p>
            {ask.kind === "restore"
              ? `${household!.name} goes back to ${showMoment(ask.backup.at)}, and changes since then are lost. gmoney makes a backup first.`
              : ask.kind === "download"
                ? `It holds every household, everyone's sign-in and the bank links. Keep it private.${server?.keyFile ? "" : " You'll also need your GMONEY_SECRET_KEY."}`
                : `${showMoment(ask.backup.at)}, ${MADE[ask.backup.kind]}.`}
          </p>
          <div className="tw:flex tw:justify-end tw:gap-2">
            <Button variant="ghost" size="control" disabled={busy === "dialog"} onClick={() => setAsk(undefined)}>
              Cancel
            </Button>
            <Button variant="primary" size="control" disabled={busy === "dialog"} onClick={() => confirm(ask)}>
              {ask.kind === "restore" ? (busy ? "Restoring…" : "Restore") : ask.kind === "download" ? "Download" : "Delete"}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p className="tw:m-0 tw:flex tw:gap-2 tw:rounded-lg tw:bg-warning-soft tw:px-3 tw:py-2 tw:text-warning">
      <svg className="tw:flex-none" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4l9 16H3zM12 10v4M12 17v.5" />
      </svg>
      <span>{children}</span>
    </p>
  );
}
