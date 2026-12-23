import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, type Household } from "./api.ts";
import { UserContext, auth, type PendingInvite } from "./auth.ts";
import { HouseholdMembers, PRIVACY_LINE } from "./HouseholdMembers.tsx";
import { restartAtHome } from "./route.ts";
import { Box, FIELD, Tag } from "./settings/Block.tsx";
import { RowMenu, type MenuItem } from "./settings/RowMenu.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Icon } from "./Icons.tsx";

type Notify = (t: string, k?: any) => void;

function useHouseholds() {
  const [data, setData] = useState<{ current: string | null; households: Household[] } | null>(null);
  const load = useCallback(() => api.households().then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  return { data, load };
}

/** Each household is a separate database, so switching reloads the app on the new one. */
const go = async (p: Promise<unknown>) => {
  await p;
  restartAtHome();
};

/** The household picker at the top of the sidebar. Hidden until there's more than one. */
export function HouseholdSwitcher() {
  const { data } = useHouseholds();
  if (!data || data.households.length < 2) return null;
  return (
    <label className="household-switch">
      <span className="sr-only">Household</span>
      <select value={data.current ?? ""} onChange={(e) => go(api.switchHousehold(e.target.value))}>
        {data.households.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A starting name for a household opened from this file: "gmoney-Home-2026-12-22.gmoney" gives "Home". */
const nameFor = (file: string) =>
  file.endsWith(".gz") ? "Debug bundle" : file.replace(/\.[^.]*$/, "").replace(/^gmoney-/, "").replace(/-\d{4}-\d{2}-\d{2}( \(\d+\))?$/, "");

/** Households on the Settings page (board Households.dc.html): who shares each one, and new, clone, open a file, rename, daily sync, remove. */
export function HouseholdsCard({ notify }: { notify: Notify }) {
  const { data, load } = useHouseholds();
  const [mode, setMode] = useState<"" | "new" | "clone" | "file">("");
  const [name, setName] = useState("");
  const [withConnections, setWithConnections] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const serverOwner = !!useContext(UserContext)?.serverOwner;
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const loadInvites = useCallback(() => {
    if (serverOwner) auth.people().then((r) => setInvites(r.invites), () => {});
  }, [serverOwner]);
  useEffect(() => {
    loadInvites();
  }, [loadInvites]);
  // Removed from your last household while this page was open: the app starts over, at "Start your own household".
  const homeless = data?.households.length === 0;
  useEffect(() => {
    if (homeless) restartAtHome();
  }, [homeless]);
  if (!data || homeless) return null;
  const cur = data.households.find((h) => h.id === data.current)!;

  const attempt = async (p: () => Promise<unknown>, reload = true) => {
    setBusy(true);
    try {
      if (reload) await go(p());
      else {
        await p();
        await load();
      }
    } catch (e) {
      notify((e as Error).message, "trouble");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {data.households.map((h) => {
        const owner = h.role === "owner";
        const menu: MenuItem[] = [];
        if (owner) {
          menu.push({
            label: "Rename",
            disabled: busy,
            onSelect: () => {
              const n = window.prompt("New name for this household", h.name);
              if (n && n !== h.name) attempt(() => api.updateHousehold(h.id, { name: n }), false);
            },
          });
          if (data.households.length > 1)
            menu.push({
              label: "Remove",
              disabled: busy,
              danger: true,
              onSelect: () => {
                if (window.confirm(`Remove "${h.name}"? Its database file is moved aside in the data folder, not deleted, so it can be recovered by hand.`)) attempt(() => api.removeHousehold(h.id), h.id === data.current);
              },
            });
        }
        const origin = !h.origin ? "" : h.origin.startsWith("clone:") ? `Copy of ${data.households.find((x) => x.id === h.origin!.slice(6))?.name ?? "a removed household"}` : h.origin === "bundle" ? "From a debug bundle" : h.origin === "file" ? "From a file" : "";
        return (
          <HouseholdMembers
            key={h.id}
            household={h}
            serverOwner={serverOwner}
            invites={invites.filter((i) => i.householdId === h.id)}
            notify={notify}
            onChanged={() => {
              load();
              loadInvites();
            }}
            extra={
              <>
                {h.id === data.current && <Tag>Open now</Tag>}
                {origin && <span className="tw:text-xs tw:text-muted-foreground">{origin}</span>}
                {h.role === "view-only" && <span className="tw:text-xs tw:text-muted-foreground">You can view this household</span>}
              </>
            }
            sync={
              owner && (
                <label className="tw:flex tw:min-h-8 tw:items-center tw:gap-2 tw:pointer-coarse:min-h-11">
                  <input type="checkbox" className="tw:m-0" checked={h.autoSync} disabled={busy} onChange={(e) => attempt(() => api.updateHousehold(h.id, { autoSync: e.target.checked }), false)} /> Sync banks daily
                </label>
              )
            }
            open={
              h.id !== data.current && (
                <Button variant="outline" size="control" disabled={busy} onClick={() => attempt(() => api.switchHousehold(h.id))}>
                  Open
                </Button>
              )
            }
            menu={<RowMenu label={`More for ${h.name}`} items={menu} />}
          />
        );
      })}

      {mode === "" ? (
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
          <Button variant="outline" size="control" className="tw:max-lg:h-11 tw:max-lg:w-full" onClick={() => (setMode("new"), setName(""))}>
            <Icon name="add" size={16} />
            Start a new household
          </Button>
          <span className="tw:flex-1" />
          {cur.role === "owner" && (
            <>
              <Button variant="ghost" size="control" onClick={() => (setMode("clone"), setName(`${cur.name} (copy)`))}>
                Clone {cur.name}
              </Button>
              <Button variant="ghost" size="control" onClick={() => (setMode("file"), setName(""))}>
                Open a file
              </Button>
            </>
          )}
        </div>
      ) : (
        <Box className="tw:flex tw:flex-col tw:gap-2 tw:p-4 tw:text-sm">
          <b>{mode === "clone" ? `Clone ${cur.name}` : mode === "new" ? "Start a new household" : "Open a file"}</b>
          <input className={cn(FIELD, "tw:w-full")} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          {mode === "new" && <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">{PRIVACY_LINE}</p>}
          {mode === "clone" && (
            <p className="tw:m-0 tw:text-xs tw:text-muted-foreground">
              <label>
                <input type="checkbox" checked={withConnections} onChange={(e) => setWithConnections(e.target.checked)} /> Include bank connections
              </label>
              <br />
              {withConnections
                ? "The copy shares the same SimpleFIN link and syncs only when you click Sync now (daily sync starts off). For a long-lived second household, a separate setup token from SimpleFIN keeps the two fully independent."
                : "The copy keeps every account and transaction but no bank links, so it never syncs: a safe place to experiment."}
            </p>
          )}
          {mode === "file" && (
            <input
              ref={fileRef}
              type="file"
              aria-label="A gmoney file or debug bundle"
              accept=".gmoney,.db,.gz,application/gzip"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && !name.trim()) setName(nameFor(f.name));
              }}
            />
          )}
          <div className="tw:flex tw:justify-end tw:gap-2">
            <Button variant="ghost" size="control" onClick={() => setMode("")}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="control"
              disabled={busy || !name.trim()}
              onClick={() => {
                if (mode === "clone") attempt(() => api.cloneHousehold(cur.id, name, withConnections));
                else if (mode === "new") attempt(() => api.newHousehold(name));
                else {
                  const f = fileRef.current?.files?.[0];
                  if (!f) return notify("Choose a gmoney file or a debug bundle first.", "trouble");
                  attempt(() => api.openFile(f, name));
                }
              }}
            >
              {busy ? "Working…" : mode === "clone" ? "Clone" : mode === "new" ? "Create" : "Open"}
            </Button>
          </div>
        </Box>
      )}
    </>
  );
}
