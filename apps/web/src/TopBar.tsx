import { useState, useSyncExternalStore } from "react";
import { api, type Source } from "./api.ts";
import { relativeDay } from "./dates.ts";
import { HouseholdSwitcher } from "./Households.tsx";
import { Icon } from "./Icons.tsx";
import { UserMenu } from "./UserMenu.tsx";
import { peekStacks, stacksVersion, subscribeStacks } from "./undo.ts";

type Notify = (text: string, kind?: "info" | "error" | "done" | "trouble") => void;

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const UNDO_KEYS = MAC ? "⌘Z" : "Ctrl+Z";
const REDO_KEYS = MAC ? "⇧⌘Z" : "Ctrl+Shift+Z";

type Props = { sources: Source[]; undo: () => void; redo: () => void; reload: () => Promise<unknown>; notify: Notify; openSignIn: () => void; askOpen: boolean; onAsk: () => void; /** The household's name, when you can only look at it. */ viewOnly?: string };

/**
 * The bar above every screen (docs/mockups/TopBar.dc.html): Back at the left, then Ask Glen, sync status, undo and redo, the household, and the
 * signed-in user (name with initial; Sign-in settings and Sign out) at the right. Search (left) joins it when it's
 * built; until then that space stays empty. Anything that belongs to one screen stays in that screen's header.
 */
export function TopBar(p: Props & { /** Goes to the page before; absent on the first one. */ back?: () => void }) {
  useSyncExternalStore(subscribeStacks, stacksVersion);
  const next = peekStacks();
  return (
    <div className="topbar" role="banner">
      {p.back && (
        <button className="topbar-icon" onClick={p.back} aria-label="Back" title="Back">
          <Icon name="back" />
        </button>
      )}
      <span className="grow" />
      <button className={`topbar-pill ${p.askOpen ? "on" : ""}`} onClick={p.onAsk} aria-pressed={p.askOpen} title="Ask Glen about your money (G)">
        <span className="label">Ask Glen</span>
        <kbd className="topbar-kbd">G</kbd>
      </button>
      <SyncStatus sources={p.sources} reload={p.reload} notify={p.notify} readOnly={p.viewOnly !== undefined} />
      {p.sources.length > 0 && <span className="topbar-sep" />}
      {p.viewOnly === undefined && (
        <>
          <button className="topbar-icon" disabled={!next.undo} onClick={p.undo} aria-label={next.undo ? `Undo: ${next.undo.label}` : "Nothing to undo"} title={next.undo ? `Undo: ${next.undo.label} (${UNDO_KEYS})` : "Nothing to undo"}>
            <Icon name="undo" />
          </button>
          <button className="topbar-icon" disabled={!next.redo} onClick={p.redo} aria-label={next.redo ? `Redo: ${next.redo.label}` : "Nothing to redo"} title={next.redo ? `Redo: ${next.redo.label} (${REDO_KEYS})` : "Nothing to redo"}>
            <Icon name="redo" />
          </button>
        </>
      )}
      <HouseholdSwitcher />
      {p.viewOnly !== undefined && (
        <span className="view-only" title={`You can view ${p.viewOnly}, not change it. An owner can change that.`}>
          View only
        </span>
      )}
      <UserMenu openSettings={p.openSignIn} />
    </div>
  );
}

/**
 * What the top bar holds, at the end of the phone's menu: Ask Glen, sync, undo and redo, the household and the user.
 * Undo is in the phone's bar as well (PhoneBar.tsx).
 */
export function MenuTools(p: Props) {
  useSyncExternalStore(subscribeStacks, stacksVersion);
  const next = peekStacks();
  return (
    <div className="menu-tools tw:flex tw:flex-col tw:items-start tw:gap-1 tw:border-t tw:border-border tw:pt-2 tw:mt-2">
      <button className={`topbar-pill ${p.askOpen ? "on" : ""}`} onClick={p.onAsk} aria-pressed={p.askOpen}>
        <span className="label">Ask Glen</span>
      </button>
      <SyncStatus sources={p.sources} reload={p.reload} notify={p.notify} readOnly={p.viewOnly !== undefined} />
      {p.viewOnly === undefined && (
        <div className="tw:flex tw:gap-2">
          <button className="topbar-pill" disabled={!next.undo} onClick={p.undo} aria-label={next.undo ? `Undo: ${next.undo.label}` : "Nothing to undo"}>
            <Icon name="undo" size={16} />
            <span className="label">Undo</span>
          </button>
          <button className="topbar-pill" disabled={!next.redo} onClick={p.redo} aria-label={next.redo ? `Redo: ${next.redo.label}` : "Nothing to redo"}>
            <Icon name="redo" size={16} />
            <span className="label">Redo</span>
          </button>
        </div>
      )}
      <HouseholdSwitcher />
      <UserMenu openSettings={p.openSignIn} />
    </div>
  );
}

/**
 * When the bank connections last synced; click to sync them all now. Amber, naming the connection, when one's
 * last sync failed or reported trouble (the click retries). Nothing when there are no connections (files only).
 */
function SyncStatus(p: { sources: Source[]; reload: () => Promise<unknown>; notify: Notify; /** Says when, without syncing. */ readOnly: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!p.sources.length) return null;
  const failed = p.sources.filter((s) => s.last_error);
  const latest = p.sources
    .map((s) => s.last_sync_at)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);

  const syncAll = async () => {
    setBusy(true);
    let created = 0;
    const trouble: string[] = [];
    let didntSync = false;
    for (const s of p.sources) {
      try {
        const r = await api.sync(s.id);
        created += r?.summary?.created ?? 0;
        // SimpleFIN reports a bank it couldn't reach as an error in the answer, not as a failed request.
        if (r?.errors?.length) trouble.push(`${s.name}: ${r.errors.join("; ")}`);
      } catch (e) {
        didntSync = true;
        trouble.push(`${s.name}: ${(e as Error).message}`);
      }
    }
    await p.reload().catch(() => {});
    setBusy(false);
    if (trouble.length) p.notify(`${didntSync ? "Didn't sync" : "Needs attention"}. ${trouble.join("; ")}`, "trouble");
    else p.notify(created ? `Synced: ${created} new ${created === 1 ? "transaction" : "transactions"}` : "Synced: nothing new", "done");
  };

  if (p.readOnly)
    return <span className="topbar-pill">{failed.length ? "Needs attention" : latest ? `Synced ${relativeDay(latest)}` : "Not synced yet"}</span>;

  // While syncing it stays the same button, disabled, so keyboard focus isn't lost.
  if (busy)
    return (
      <button className="topbar-pill" disabled aria-live="polite">
        <span className="spin">
          <Icon name="sync" size={16} />
        </span>
        Syncing…
      </button>
    );
  if (failed.length)
    return (
      <button className="topbar-pill bad" onClick={syncAll} aria-label={`${failed.length === 1 ? `${failed[0].name} needs attention` : `${failed.length} connections need attention`}. Sync again`} title={failed.map((s) => `${s.name}: ${s.last_error}`).join("\n")}>
        <Icon name="warn" size={16} />
        <span className="label">{failed.length === 1 ? `${failed[0].name} needs attention` : `${failed.length} connections need attention`} · Retry</span>
      </button>
    );
  return (
    <button className="topbar-pill" onClick={syncAll} title="Sync now" aria-label={`${latest ? `Synced ${relativeDay(latest)}` : "Not synced yet"}. Sync now`}>
      <span className="dot on" />
      <span className="label">{latest ? `Synced ${relativeDay(latest)}` : "Not synced yet"}</span>
      <Icon name="sync" size={16} />
    </button>
  );
}
