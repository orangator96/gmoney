import { useCallback, useEffect, useRef, useState } from "react";
import { showDate } from "./dates.ts";
import { api, type Household } from "./api.ts";
import { auth, type ApiToken, type NewToken, type TokenScope } from "./auth.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Block, ROW_LINE, Row, RowName } from "./settings/Block.tsx";
import { Glyph } from "./settings/icons.tsx";
import { Icon } from "./Icons.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;

const when = (s: string | null) => (s ? showDate(s) : "");
const ACCESS: Record<TokenScope, { label: string; sentence: string }> = {
  read: { label: "Read only", sentence: "Can look at your accounts, transactions and categories, and can't change anything." },
  suggest: { label: "Read and suggest", sentence: "Can read, and can leave suggestions that wait in To review for you to accept." },
  write: { label: "Read and write", sentence: "Can read and make the same changes you can, like categorizing and approving." },
};
const CHOICES: TokenScope[] = ["read", "suggest", "write"];
const EXPIRY: { label: string; days: NewToken["expiresInDays"] }[] = [
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
  { label: "Never", days: null },
];

/** Settings → API tokens: personal tokens for an AI assistant (MCP) or a script (REST). The secret is shown once. */
export function ApiTokensSettings({ notify }: { notify: Notify }) {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<{ token: string; info: ApiToken } | null>(null);
  const [confirm, setConfirm] = useState<ApiToken | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = useMedia(PHONE);
  const load = useCallback(() => auth.tokens().then(setTokens).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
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
          <Button variant="primary" size="control" onClick={() => setCreating(true)}>
            <Icon name="add" size={16} />
            New token
          </Button>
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
      {shown && <CopyDialog made={shown} onClose={() => setShown(null)} />}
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

function NewTokenDialog({ onClose, onMade }: { onClose: () => void; onMade: (r: { token: string; info: ApiToken }) => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<TokenScope>("read");
  const [householdId, setHouseholdId] = useState<string>("");
  const [days, setDays] = useState<NewToken["expiresInDays"]>(90);
  const [households, setHouseholds] = useState<Household[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.households().then((r) => setHouseholds(r.households)).catch(() => {});
  }, []);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onMade(await auth.createToken({ name: name.trim(), scope, householdId: householdId || null, expiresInDays: days }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal label="New token" onClose={onClose} locked={busy}>
      <form className="modal api-token-dialog" onSubmit={(e) => (e.preventDefault(), save())}>
        <header>
          <h1>New token</h1>
        </header>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Claude on my laptop" autoFocus />
        </label>
        <fieldset className="field">
          <legend>Access</legend>
          {CHOICES.map((c) => (
            <label key={c} className="choice">
              <input type="radio" name="scope" checked={scope === c} onChange={() => setScope(c)} />
              <span>
                <b>{ACCESS[c].label}</b>
                <span className="sub">{ACCESS[c].sentence}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          Households
          <select value={householdId} onChange={(e) => setHouseholdId(e.target.value)}>
            <option value="">All your households, including new ones</option>
            {households.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Expires
          <select value={String(days)} onChange={(e) => setDays(e.target.value === "null" ? null : (Number(e.target.value) as 30 | 90 | 365))}>
            {EXPIRY.map((x) => (
              <option key={x.label} value={String(x.days)}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        {error && <p className="error">{error}</p>}
        <footer>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !name.trim()}>
            Make token
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function CopyDialog({ made, onClose }: { made: { token: string; info: ApiToken }; onClose: () => void }) {
  const tokenBox = useRef<HTMLInputElement>(null);
  const mcpBox = useRef<HTMLInputElement>(null);
  const curlBox = useRef<HTMLInputElement>(null);
  const origin = location.origin;
  const mcp = `claude mcp add --transport http --scope user gmoney ${origin}/mcp --header "Authorization: Bearer ${made.token}"`;
  const curl = `curl -H "Authorization: Bearer ${made.token}" ${origin}/api/accounts`;
  return (
    <Modal label="Copy your token" onClose={onClose} locked>
      <div className="modal api-token-dialog">
        <header>
          <h1>Copy it now</h1>
        </header>
        <div className="secret-row">
          <input ref={tokenBox} className="secret" readOnly value={made.token} aria-label="Your new token" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={made.token} shown={() => tokenBox.current} />
        </div>
        <p className="sub">You won't see this again. gmoney keeps only a fingerprint of it.</p>
        <div className="q">For an AI assistant (Claude Code)</div>
        <div className="secret-row">
          <input ref={mcpBox} className="secret" readOnly value={mcp} aria-label="Command for Claude Code" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={mcp} shown={() => mcpBox.current} />
        </div>
        <p className="sub">MCP needs GMONEY_MCP=1 on the server.</p>
        <div className="q">For a script</div>
        <div className="secret-row">
          <input ref={curlBox} className="secret" readOnly value={curl} aria-label="curl command" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={curl} shown={() => curlBox.current} />
        </div>
        <footer>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
