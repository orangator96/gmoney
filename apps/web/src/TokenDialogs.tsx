/** Making a personal token and copying it, from Sign-in and tokens (any use) or Settings, AI (`assistant`). */
import { useEffect, useRef, useState } from "react";
import { api, type Household } from "./api.ts";
import { auth, type ApiToken, type NewToken, type TokenScope } from "./auth.ts";
import { CopyButton } from "./CopyButton.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { Modal } from "./ui/modal.tsx";
import { Tabs } from "./ui/tabs.tsx";

export const ACCESS: Record<TokenScope, { label: string; sentence: string }> = {
  read: { label: "Read only", sentence: "Can look at your accounts, transactions and categories, and can't change anything." },
  suggest: { label: "Read and suggest", sentence: "Can read, and can leave suggestions that wait in To review for you to accept." },
  write: { label: "Read and write", sentence: "Can read and make the same changes you can, like categorizing and approving." },
};
const CHOICES: TokenScope[] = ["read", "suggest", "write"];
// Read and write gives an assistant nothing more over /mcp, but would let its token change everything through the REST API.
const FOR_ASSISTANT: TokenScope[] = ["read", "suggest"];
const EXPIRY: { label: string; days: NewToken["expiresInDays"] }[] = [
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
  { label: "Never", days: null },
];

export type MadeToken = { token: string; info: ApiToken };

export function NewTokenDialog({ assistant, onClose, onMade }: { assistant?: boolean; onClose: () => void; onMade: (r: MadeToken) => void }) {
  const title = assistant ? "Connect an assistant" : "New token";
  const phone = useMedia(PHONE);
  const [name, setName] = useState(assistant ? "Claude Code" : "");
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
    <Modal label={title} onClose={onClose} locked={busy} className={assistant && phone ? "phone-full" : undefined}>
      <form className="modal api-token-dialog" onSubmit={(e) => (e.preventDefault(), save())}>
        <header>
          <h1>{title}</h1>
        </header>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Claude on my laptop" autoFocus />
        </label>
        <fieldset className="field">
          <legend>Access</legend>
          {(assistant ? FOR_ASSISTANT : CHOICES).map((c) => (
            <label key={c} className="choice">
              <input type="radio" name="scope" checked={scope === c} onChange={() => setScope(c)} />
              <span>
                <b>{ACCESS[c].label}</b>
                <span className="sub">{ACCESS[c].sentence}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {/* With one household there is nothing to choose: the token covers all of yours, new ones too. */}
        {!(assistant && households.length < 2) && (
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
        )}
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

/** A secret or a command, shown once, with its Copy button. */
function Secret({ label, value, lines }: { label: string; value: string; /** Wraps over this many lines. */ lines?: number }) {
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const shared = { ref: box, className: "secret", readOnly: true, value, "aria-label": label, onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => e.currentTarget.select() };
  return (
    <div className="secret-row">
      {lines ? <textarea rows={lines} {...shared} /> : <input {...shared} />}
      <CopyButton text={value} shown={() => box.current} />
    </div>
  );
}

const command = (token: string) => `claude mcp add --transport http --scope user gmoney ${location.origin}/mcp --header "Authorization: Bearer ${token}"`;

/** The new token, for Sign-in and tokens. `assistantsOff`: there's no point giving a command that would answer 404. */
export function CopyDialog({ made, assistantsOff, onClose }: { made: MadeToken; assistantsOff?: boolean; onClose: () => void }) {
  return (
    <Modal label="Copy your token" onClose={onClose} locked>
      <div className="modal api-token-dialog">
        <header>
          <h1>Copy it now</h1>
        </header>
        <Secret label="Your new token" value={made.token} />
        <p className="sub">You won't see this again. gmoney keeps only a fingerprint of it.</p>
        <div className="q">For an AI assistant (Claude Code)</div>
        {/* Plain text: following a link would lose the token. */}
        {assistantsOff ? <p className="sub">Assistants are switched off in Settings, AI.</p> : <Secret label="Command for Claude Code" value={command(made.token)} />}
        <div className="q">For a script</div>
        <Secret label="curl command" value={`curl -H "Authorization: Bearer ${made.token}" ${location.origin}/api/accounts`} />
        <footer>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}

/** The same for an assistant: the command for Claude Code, or the address and token for any other. */
export function AssistantCopyDialog({ made, onClose }: { made: MadeToken; onClose: () => void }) {
  const [tab, setTab] = useState<"claude" | "other">("claude");
  const phone = useMedia(PHONE);
  return (
    <Modal label="Copy your token" onClose={onClose} locked className={phone ? "phone-full" : undefined}>
      <div className="modal api-token-dialog">
        <header>
          <h1>Copy it now</h1>
        </header>
        <Tabs label="Assistant" className="tw:w-fit" value={tab} onChange={setTab} items={[{ key: "claude", label: "Claude Code" }, { key: "other", label: "Other" }]} />
        {tab === "claude" ? (
          <Secret label="Command for Claude Code" value={command(made.token)} lines={6} />
        ) : (
          <>
            <div className="q">Address</div>
            <Secret label="Address" value={`${location.origin}/mcp`} />
            <div className="q">Token</div>
            <Secret label="Your new token" value={made.token} />
          </>
        )}
        <p className="sub">You won't see this again.</p>
        <footer>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
