import { useCallback, useEffect, useState } from "react";
import { showDate } from "./dates.ts";
import { auth, type ApiToken } from "./auth.ts";
import { linkProps } from "./route.ts";
import { ACCESS, CopyDialog, NewTokenDialog, type MadeToken } from "./TokenDialogs.tsx";
import { Block, ROW_LINE, Row, RowName } from "./settings/Block.tsx";
import { Glyph } from "./settings/icons.tsx";
import { Icon } from "./Icons.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;

const when = (s: string | null) => (s ? showDate(s) : "");
/** Settings → API tokens: personal tokens for an AI assistant (MCP) or a script (REST). The secret is shown once. */
export function ApiTokensSettings({ notify, connectAssistant }: { notify: Notify; /** Goes to Settings, AI. */ connectAssistant: () => void }) {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<MadeToken | null>(null);
  const [assistantsOff, setAssistantsOff] = useState(false);
  const [confirm, setConfirm] = useState<ApiToken | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = useMedia(PHONE);
  const load = useCallback(() => auth.tokens().then(setTokens).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  // Asked again for each new token: the switch may have moved since the page opened.
  useEffect(() => {
    if (creating) auth.assistants().then((a) => setAssistantsOff(a.on === false), () => {});
  }, [creating]);
  if (!tokens) return null;
  const active = tokens.filter((t) => t.state === "active");
  const gone = tokens.filter((t) => t.state !== "active");

  const revoke = async (t: ApiToken) => {
    setBusy(true);
    try {
      await auth.revokeToken(t.id);
      notify(`Revoked ${t.name}`, "done");
      setConfirm(null);
      await load();
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Block
        id="api-tokens"
        title="API tokens"
        hint="Let an AI assistant or a script use your gmoney as you, without your password. Each token can be revoked on its own."
        actions={
          <>
            <a className="tw:font-medium tw:text-[color:var(--accent)] tw:no-underline tw:hover:underline tw:pointer-coarse:py-3" {...linkProps({ kind: "settings", section: "ai" }, connectAssistant)}>
              Connect an assistant
            </a>
            <Button variant="primary" size="control" onClick={() => setCreating(true)}>
              <Icon name="add" size={16} />
              New token
            </Button>
          </>
        }
      >
        {active.length === 0 && <Row className="tw:text-muted-foreground">No tokens yet.</Row>}
        {active.map((t) => (
          <TokenRow
            key={t.id}
            t={t}
            phone={phone}
            action={
              phone ? (
                <Button variant="icon" size="icon" aria-label={`Revoke ${t.name}`} title="Revoke" disabled={busy} onClick={() => setConfirm(t)}>
                  <Glyph name="trash" />
                </Button>
              ) : (
                <Button variant="ghost" size="control" disabled={busy} onClick={() => setConfirm(t)}>
                  Revoke
                </Button>
              )
            }
          />
        ))}
        {gone.length > 0 && (
          <details className="tw:px-4 tw:py-2 tw:text-muted-foreground">
            <summary className="tw:cursor-pointer tw:pointer-coarse:py-2">Revoked and expired ({gone.length})</summary>
            {gone.map((t) => (
              <TokenRow key={t.id} t={t} phone={phone} inner />
            ))}
          </details>
        )}
      </Block>
      {creating && (
        <NewTokenDialog
          onClose={() => setCreating(false)}
          onMade={(r) => {
            setCreating(false);
            setShown(r);
            load();
          }}
        />
      )}
      {shown && <CopyDialog made={shown} assistantsOff={assistantsOff} onClose={() => setShown(null)} />}
      {confirm && (
        <Modal label="Revoke token" onClose={() => setConfirm(null)} locked={busy}>
          <div className="modal api-token-dialog">
            <header>
              <h1>Revoke “{confirm.name}”?</h1>
            </header>
            <p className="sub">Anything using it stops working right away. This can't be undone; make a new token if you need one again.</p>
            <footer>
              <button onClick={() => setConfirm(null)}>Cancel</button>
              <button className="primary danger" disabled={busy} onClick={() => revoke(confirm)}>
                Revoke
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </>
  );
}

/** `inner` is a row inside the folded list, which the fold already pads. */
function TokenRow({ t, action, phone, inner }: { t: ApiToken; action?: React.ReactNode; phone: boolean; inner?: boolean }) {
  const state = t.state === "revoked" ? `revoked ${when(t.revokedAt)}` : t.state === "expired" ? `expired ${when(t.expiresAt)}` : t.expiresAt ? `expires ${when(t.expiresAt)}` : "never expires";
  const where = t.household ? t.household.name : "All households";
  const used = t.lastUsedAt ? `last used ${when(t.lastUsedAt)}` : "never used";
  return (
    <Row className={cn("tw:flex-nowrap tw:text-foreground", inner && cn(ROW_LINE, "tw:pl-0"))} title={`${t.prefix}… · created ${when(t.createdAt)}`}>
      <RowName name={t.name} sub={(phone ? [ACCESS[t.scope].label, state] : [ACCESS[t.scope].label, where, state, used]).join(" · ")} />
      {action}
    </Row>
  );
}
