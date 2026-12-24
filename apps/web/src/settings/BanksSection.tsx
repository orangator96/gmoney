/** Settings → Banks and files: connections, file accounts, a source's categories, closed accounts and the imports. */
import { useState } from "react";
import { useCanEdit, useIsOwner } from "../access.ts";
import { api, money, type ClosedAccount, type State } from "../api.ts";
import { showDate, showMoment } from "../dates.ts";
import { importedText, needsFile } from "../freshness.ts";
import { Icon } from "../Icons.tsx";
import { ImportSettings } from "../ImportDialog.tsx";
import { ImportCategoriesSettings } from "../ImportCategories.tsx";
import { PHONE, useMedia } from "../layout.ts";
import { sendUndoable } from "../undo.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Block, FIELD, Row, RowName } from "./Block.tsx";
import { Glyph } from "./icons.tsx";
import { Imports } from "./Imports.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;

const describe = (s: any) => (s ? `${s.created} new, ${s.autoMatched} matched, ${s.updatedByBank} updated${s.transferSuggestions ? `, ${s.transferSuggestions} transfer(s) to review` : ""}${s.pendingRemoved ? `, ${s.pendingRemoved} pending dropped` : ""}` : "");

export function BanksSection({ state, notify, reload, pickFile, onAccountDetails }: { state: State; notify: Notify; reload: () => Promise<void>; pickFile: () => void; onAccountDetails: (id: string) => void }) {
  const [settings, setSettings] = useState<{ id: string; name: string } | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [simDay, setSimDay] = useState("");
  // Only for whoever is testing against the mock bank, who opens Settings with ?testing in the address.
  const testing = new URLSearchParams(location.search).has("testing");
  const [addingSource, setAddingSource] = useState(false);
  const canEdit = useCanEdit();
  const owner = useIsOwner();
  const phone = useMedia(PHONE);

  const sync = async (id: string) => {
    setBusy(id);
    try {
      const r = await api.sync(id, simDay ? { today: simDay } : {});
      // SimpleFIN reports a bank it couldn't reach as an error in the answer, not as a failed request.
      if (r.errors?.length) notify(`Needs attention. ${r.errors.join("; ")}`, "trouble");
      else notify(`Synced: ${describe(r.summary)}`, "done");
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(null);
      reload();
    }
  };
  const connect = async () => {
    setBusy("connect");
    try {
      const r = await api.connect(token.trim());
      setToken("");
      setAddingSource(false);
      notify(`Connected. First sync: ${describe(r.firstSync?.summary)}`, "done");
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(null);
      reload();
    }
  };

  const nothingYet = state.sources.length === 0 && state.fileAccounts.length === 0;
  const form = owner && (state.sources.length === 0 || addingSource);

  return (
    <>
      <Block
        title="Bank connections"
        actions={
          owner &&
          state.sources.length > 0 && (
            <Button variant="outline" size="control" aria-label="Add a SimpleFIN connection" title="Add another SimpleFIN connection, or a second login" aria-expanded={addingSource} onClick={() => setAddingSource(!addingSource)}>
              <Icon name="add" size={16} />
              Add
            </Button>
          )
        }
      >
        {state.sources.map((s) => (
          <Row key={s.id} className={cn(s.last_error && "tw:bg-destructive/5")}>
            {s.last_error && <img src="/glen-puzzled.svg" alt="Glen the gator looking puzzled" width={40} />}
            <RowName
              name={s.name}
              tone={s.last_error ? "bad" : undefined}
              sub={s.last_error ? `Needs attention: ${s.last_error}` : s.last_sync_at ? `Synced ${showMoment(String(s.last_sync_at))}` : "Not synced yet"}
            />
            {canEdit && testing && (
              <input className={cn(FIELD, "tw:w-44 tw:text-xs")} placeholder="Simulated day (testing)" value={simDay} onChange={(e) => setSimDay(e.target.value)} title="Only for testing against the mock server: sync as if today were this date (YYYY-MM-DD)" />
            )}
            <Button
              variant={phone ? "icon" : "ghost"}
              size={phone ? "icon" : "control"}
              href="https://beta-bridge.simplefin.org/my-account"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Manage banks"
              title="Add, fix or remove the banks it shares, in your SimpleFIN account"
            >
              {!phone && "Manage banks"}
              <Glyph name="external" />
            </Button>
            {canEdit && (
              <Button variant={phone ? "icon" : "outline"} size={phone ? "icon" : "control"} aria-label={busy === s.id ? "Syncing…" : "Sync now"} title="Sync now" disabled={busy === s.id} onClick={() => sync(s.id)}>
                <Icon name="sync" size={16} />
                {!phone && (busy === s.id ? "Syncing…" : "Sync now")}
              </Button>
            )}
          </Row>
        ))}
        {!owner && state.sources.length === 0 && <Row className="tw:text-muted-foreground">Only an owner of this household can connect a bank.</Row>}
        {form && (
          <form
            className="tw:flow-root tw:px-4 tw:py-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (token && busy !== "connect") connect();
            }}
          >
            {nothingYet && <img className="glen-side" src="/glen-wave.svg" alt="Glen the gator holding up a gold coin" width={104} />}
            <b>Connect SimpleFIN</b>
            <p className="tw:mt-1 tw:mb-2 tw:text-xs tw:text-muted-foreground">Create a setup token in SimpleFIN Bridge and paste it here. It's exchanged once for a private access link, which is stored encrypted on this server.</p>
            <div className="tw:flex tw:flex-wrap tw:gap-2">
              <input className={cn(FIELD, "tw:flex-1")} placeholder="Setup token" value={token} onChange={(e) => setToken(e.target.value)} />
              <Button variant="primary" size="control" disabled={!token || busy === "connect"}>
                {busy === "connect" ? "Connecting…" : "Connect"}
              </Button>
            </div>
          </form>
        )}
      </Block>

      <Block
        title="Files from your bank"
        actions={
          canEdit && (
            <Button variant="primary" size="control" title="Or drop a QFX, OFX, QBO or CSV file anywhere in gmoney" onClick={pickFile}>
              <Glyph name="upload" />
              Choose a file
            </Button>
          )
        }
      >
        {state.fileAccounts.length === 0 && <Row className="tw:text-muted-foreground">No files imported yet</Row>}
        {state.fileAccounts.map((f) => (
          <Row key={f.account_id} className="tw:flex-nowrap">
            <RowName
              name={f.account_name}
              tone={needsFile(f) ? "warn" : undefined}
              sub={
                phone && f.last_through
                  ? `Through ${showDate(f.last_through)}`
                  : `${importedText(f)}${f.last_import_at && f.last_through ? `, through ${showDate(f.last_through)}` : ""}${f.synced ? " · also syncs through SimpleFIN" : ""}`
              }
            />
            {f.download_url && (
              <Button variant={phone ? "icon" : "ghost"} size={phone ? "icon" : "control"} href={f.download_url} target="_blank" rel="noreferrer noopener" aria-label="Download page" title="Download page">
                {!phone && "Download page"}
                <Glyph name="external" />
              </Button>
            )}
            {canEdit && (
              <Button variant="icon" size="icon" aria-label={`Import settings for ${f.account_name}`} title="Import settings" onClick={() => setSettings({ id: f.account_id, name: f.account_name })}>
                <Icon name="settings" size={16} />
              </Button>
            )}
          </Row>
        ))}
      </Block>
      {settings && <ImportSettings accountId={settings.id} accountName={settings.name} notify={notify} onClose={() => { setSettings(null); reload(); }} />}

      <fieldset className="tw:m-0 tw:flex tw:min-w-0 tw:flex-col tw:gap-6 tw:border-0 tw:p-0 tw:empty:hidden" disabled={!canEdit}>
        <ImportCategoriesSettings seq={state.seq} categories={state.categories} notify={notify} reload={reload} />
        <ClosedAccounts closed={state.closedAccounts ?? []} notify={notify} reload={reload} onDetails={onAccountDetails} />
      </fieldset>

      <Imports seq={state.seq} notify={notify} reload={reload} />
    </>
  );
}

/** Closed accounts, hidden from the sidebar, with Reopen and Details (where Delete is). Shown only when there are some. */
function ClosedAccounts(p: { closed: ClosedAccount[]; notify: Notify; reload: () => Promise<void>; onDetails: (id: string) => void }) {
  if (!p.closed.length) return null;
  return (
    <Block title="Closed accounts" hint="Hidden from the sidebar, with all their history kept. Their transactions still show in Transactions and in search.">
      {p.closed.map((a) => (
        <Row key={a.id}>
          <RowName name={a.name} sub={[a.institution, a.closed_on ? `closed ${showDate(a.closed_on)}` : "closed", a.balance !== 0 ? `balance ${money(a.balance)}` : null].filter(Boolean).join(" · ")} />
          <Button
            variant="outline"
            size="control"
            onClick={async () => {
              try {
                const r = await sendUndoable({ type: "updateAccount", id: a.id, version: a.version, closed: false }, `Reopened ${a.name}`);
                await p.reload();
                p.notify(`Reopened ${a.name}`, "done", r.undoable ? r.actionId : undefined);
              } catch (e) {
                p.notify((e as Error).message, "error");
              }
            }}
          >
            Reopen
          </Button>
          <Button variant="ghost" size="control" onClick={() => p.onDetails(a.id)}>
            Details
          </Button>
        </Row>
      ))}
    </Block>
  );
}
