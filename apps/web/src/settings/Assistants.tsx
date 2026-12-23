/**
 * Settings → AI, "Connect your own assistant" (docs/mockups/ConnectAssistant.dc.html): the server's switch for outside
 * assistants (whoever runs the server), and making a token for one (anyone signed in). It needs no model.
 */
import { useCallback, useContext, useEffect, useState } from "react";
import { auth, AuthError, UserContext, type Assistants as State } from "../auth.ts";
import { linkProps } from "../route.ts";
import { AssistantCopyDialog, NewTokenDialog, type MadeToken } from "../TokenDialogs.tsx";
import { Button } from "../ui/button.tsx";
import { Block } from "./Block.tsx";
import type { Notify } from "./evalRun.ts";
import { Toggle } from "./Toggle.tsx";

const NEVER = "account numbers, bank links, keys";

export function Assistants({ notify, manageTokens }: { notify: Notify; manageTokens: () => void }) {
  const serverOwner = !!useContext(UserContext)?.serverOwner;
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<MadeToken | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => auth.assistants().then(setState, () => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!state) return null;

  const change = async (on: boolean) => {
    setBusy(true);
    setState({ ...state, on });
    try {
      setState(await auth.setAssistants(on));
    } catch (e) {
      setState(state);
      notify((e as Error).message, "trouble");
      if (e instanceof AuthError && e.status === 409) await load();
    } finally {
      setBusy(false);
    }
  };
  // Someone who can't switch it on has no use for tokens while it's off.
  const tokens = state.on || serverOwner;

  return (
    <Block title="Connect your own assistant">
      <div className="tw:py-2 tw:pr-2 tw:pl-4">
        <div className="tw:flex tw:min-h-8 tw:flex-wrap tw:items-center tw:gap-2">
          <span className="tw:min-w-0 tw:flex-1 tw:font-medium">Claude Code and other assistants</span>
          {state.on && (
            <Button variant="outline" size="control" className="tw:max-lg:order-last tw:max-lg:w-full" onClick={() => setCreating(true)}>
              Connect
            </Button>
          )}
          {serverOwner && <Toggle on={state.on} disabled={state.locked || busy} label="Let assistants connect" onChange={change} />}
        </div>
        <div className="tw:mt-1 tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-xs tw:text-muted-foreground">
          {tokens && (
            <a className="tw:font-medium tw:text-[color:var(--accent)] tw:no-underline tw:hover:underline tw:pointer-coarse:py-2" {...linkProps({ kind: "settings", section: "access" }, manageTokens)}>
              Manage tokens
            </a>
          )}
          {state.locked ? <span>Kept off by GMONEY_MCP=0 on the server</span> : !tokens && <span>Off. Only whoever runs this server can switch it on.</span>}
          <button type="button" className="link tw:ml-auto" aria-expanded={open} onClick={() => setOpen(!open)}>
            What it shares ({state.shares.length}) {open ? "▾" : "▸"}
          </button>
        </div>
        {open && (
          <div className="ai-details">
            <ul className="tw:columns-2 tw:lg:columns-3">
              {state.shares.map((d) => (
                <li key={d.id} title={d.example}>
                  {d.label}
                </li>
              ))}
            </ul>
            <div className="sub">Never sent: {NEVER}.</div>
          </div>
        )}
      </div>
      {creating && (
        <NewTokenDialog
          assistant
          onClose={() => setCreating(false)}
          onMade={(r) => {
            setCreating(false);
            setMade(r);
          }}
        />
      )}
      {made && <AssistantCopyDialog made={made} onClose={() => setMade(null)} />}
    </Block>
  );
}
