import { useCallback, useEffect, useState } from "react";
import { showDate, showMoment } from "./dates.ts";
import { auth, deviceLabel, noPasskeysReason, passkeysAvailable, passwordAdvice, type Methods } from "./auth.ts";
import { RecoveryCodeList } from "./RecoveryCodes.tsx";
import { Block, FIELD, Row, RowName } from "./settings/Block.tsx";
import { Glyph } from "./settings/icons.tsx";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Icon } from "./Icons.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;
const day = (s: string | null) => (s ? showDate(s) : "never");

/** Settings → Sign-in: passkeys (one per address), the optional password, and recovery codes. The last way in can't be removed. */
export function SignInSettings({ notify }: { notify: Notify }) {
  const phone = useMedia(PHONE);
  const [m, setM] = useState<Methods | null>(null);
  const [label, setLabel] = useState(deviceLabel());
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => auth.methods().then(setM).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!m) return null;

  const total = m.passkeys.length + (m.hasPassword ? 1 : 0);
  const only = total <= 1;
  const lastReason = "This is your only way to sign in. Add another first.";
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      notify(done, "done");
      await load();
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const rc = m.recoveryCodes;
  const makeCodes = async () => {
    setBusy(true);
    try {
      setCodes((await auth.makeRecoveryCodes()).codes);
      setReplacing(false);
      await load();
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {m.resets.map((r) => (
        <p key={r.at} className="warn-box tw:m-0">
          {r.by} reset your sign-in on {showMoment(r.at)}.
        </p>
      ))}
      <Block
        id="sign-in"
        title="Passkeys"
        hint="A passkey works only on the address it was made on, so add one for each address you use (localhost, your Tailscale name)."
        actions={
          passkeysAvailable() && (
            <Button variant="outline" size="control" aria-label="Add a passkey" onClick={() => setAdding(true)}>
              <Icon name="add" size={16} />
              {phone ? "Add" : "Add a passkey"}
            </Button>
          )
        }
      >
        {m.passkeys.length === 0 && <Row className="tw:text-muted-foreground">No passkeys yet.</Row>}
        {m.passkeys.map((p) => (
          <Row key={p.id} className="tw:flex-nowrap">
            <RowName
              name={p.label}
              sub={phone ? `${p.rpId} · used ${day(p.lastUsedAt)}` : `${p.rpId} · added ${day(p.createdAt)} · last used ${day(p.lastUsedAt)}`}
            >
              {only && <div className="tw:text-xs tw:text-muted-foreground">Your only way to sign in</div>}
            </RowName>
            <Button variant="icon" size="icon" aria-label={`Remove the passkey ${p.label}`} disabled={busy || only} title={only ? lastReason : "Remove this passkey"} onClick={() => act(() => auth.removePasskey(p.id), "Passkey removed")}>
              <Glyph name="trash" />
            </Button>
          </Row>
        ))}
        {!passkeysAvailable() && (
          <Row className="tw:text-muted-foreground">
            <span>
              {noPasskeysReason()} {!window.isSecureContext && "Open gmoney over HTTPS (or at localhost) to add one."}
            </span>
          </Row>
        )}
        {adding && passkeysAvailable() && (
          <form
            className="tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:py-2 tw:pr-2 tw:pl-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !label.trim()) return;
              act(async () => {
                await auth.addPasskey(label.trim());
                setAdding(false);
              }, "Passkey added");
            }}
          >
            <input className={cn(FIELD, "tw:flex-1")} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} aria-label="Name for the new passkey" />
            <Button variant="primary" size="control" disabled={busy || !label.trim()}>
              Add
            </Button>
            <Button type="button" variant="ghost" size="control" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </form>
        )}
      </Block>
      <Block title="Password and recovery">
        {!editing && (
          <Row>
            <RowName name="Password" sub={m.hasPassword ? "Set" : "Passkeys are the only way in"}>
              {m.hasPassword && only && <div className="tw:text-xs tw:text-muted-foreground">Your only way to sign in</div>}
            </RowName>
            <Button variant="outline" size="control" aria-label={m.hasPassword ? "Change password" : "Set a password"} onClick={() => setEditing(true)}>
              {m.hasPassword ? "Change" : "Set a password"}
            </Button>
            {m.hasPassword && (
              <Button variant="ghost" size="control" aria-label="Remove password" disabled={busy || only} title={only ? lastReason : "Remove the password"} onClick={() => act(() => auth.removePassword(), "Password removed")}>
                Remove
              </Button>
            )}
          </Row>
        )}
        {editing && (
          <form
            className="password-form tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-4 tw:py-3"
            onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                await auth.setPassword(password, m.hasPassword ? current : undefined);
                setEditing(false);
                setCurrent("");
                setPassword("");
              }, m.hasPassword ? "Password changed. Other devices were signed out." : "Password set");
            }}
          >
            {m.hasPassword && (
              <label className="field">
                Current password
                <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
              </label>
            )}
            <label className="field">
              New password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              <span className="hint">{passwordAdvice(password)}</span>
            </label>
            <div className="buttons">
              <button className="primary" disabled={busy || !password || (m.hasPassword && !current)}>
                Save
              </button>
              <button type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}
        {codes ? (
          <div id="recovery-codes" className="tw:px-4 tw:py-3">
            <div className="sub">Your new codes. Save them now: they won't be shown again, and your earlier codes no longer work.</div>
            <RecoveryCodeList codes={codes} />
            <div className="buttons">
              <button className="primary" onClick={() => setCodes(null)}>
                I've saved them
              </button>
            </div>
          </div>
        ) : (
          <>
            <Row id="recovery-codes" title="A recovery code gets you back in from the sign-in page if you forget your password or lose your passkey. Each code works once.">
              <RowName
                name="Recovery codes"
                sub={
                  rc.total === 0
                    ? "No recovery codes yet."
                    : rc.left === 0
                      ? `All ${rc.total} codes from ${day(rc.createdAt)} are used. Make new ones.`
                      : phone
                        ? `${rc.left} of ${rc.total} left`
                        : `${rc.left} of ${rc.total} left, made ${day(rc.createdAt)}`
                }
              />
              {!replacing && (
                <Button variant={rc.left === 0 && rc.total > 0 ? "primary" : "outline"} size="control" disabled={busy} onClick={() => (rc.left > 0 ? setReplacing(true) : makeCodes())}>
                  {rc.total === 0 ? "Make recovery codes" : phone ? "New codes" : "Make new codes"}
                </Button>
              )}
            </Row>
            {replacing && (
              <Row>
                <RowName sub="Your current codes will stop working." />
                <Button variant="primary" size="control" disabled={busy} onClick={makeCodes}>
                  Replace them
                </Button>
                <Button variant="ghost" size="control" disabled={busy} onClick={() => setReplacing(false)}>
                  Cancel
                </Button>
              </Row>
            )}
          </>
        )}
      </Block>
    </>
  );
}
