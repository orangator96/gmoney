import { useCallback, useEffect, useState } from "react";
import { showDate, showMoment } from "./dates.ts";
import { auth, deviceLabel, noPasskeysReason, passkeysAvailable, passwordAdvice, type Methods } from "./auth.ts";
import { RecoveryCodeList } from "./RecoveryCodes.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;
const day = (s: string | null) => (s ? showDate(s) : "never");

/** Settings → Sign-in: passkeys (one per address), the optional password, and recovery codes. The last way in can't be removed. */
export function SignInSettings({ notify }: { notify: Notify }) {
  const [m, setM] = useState<Methods | null>(null);
  const [label, setLabel] = useState(deviceLabel());
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [replacing, setReplacing] = useState(false);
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
      <h2 id="sign-in">Sign-in</h2>
      {m.resets.map((r) => (
        <p key={r.at} className="warn-box">
          {r.by} reset your sign-in on {showMoment(r.at)}.
        </p>
      ))}
      <div className="card">
        <div className="q">Passkeys</div>
        {m.passkeys.length === 0 && <div className="sub">No passkeys yet.</div>}
        {m.passkeys.map((p) => (
          <div key={p.id} className="row passkey-row">
            <div className="grow">
              <b>{p.label}</b>
              <div className="sub">
                Works on {p.rpId} · added {day(p.createdAt)} · last used {day(p.lastUsedAt)}
              </div>
            </div>
            <button disabled={busy || only} title={only ? lastReason : "Remove this passkey"} onClick={() => act(() => auth.removePasskey(p.id), "Passkey removed")}>
              Remove
            </button>
          </div>
        ))}
        {passkeysAvailable() ? (
          <div className="row add-passkey">
            <input className="grow" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} aria-label="Name for the new passkey" />
            <button disabled={busy || !label.trim()} onClick={() => act(() => auth.addPasskey(label.trim()), "Passkey added")}>
              Add a passkey
            </button>
          </div>
        ) : (
          <div className="explain">{noPasskeysReason()} {!window.isSecureContext && "Open gmoney over HTTPS (or at localhost) to add one."}</div>
        )}
        {only && m.passkeys.length === 1 && <div className="explain">You can't remove your only passkey: it's your only way to sign in. Set a password or add another passkey first.</div>}
        <div className="explain">A passkey works only on the address it was made on, so add one for each address you use (localhost, your Tailscale name).</div>
      </div>
      <div className="card">
        <div className="q">Password</div>
        {!editing && (
          <div className="row">
            <div className="grow sub">{m.hasPassword ? "A password is set." : "No password. Passkeys are the only way in."}</div>
            <button onClick={() => setEditing(true)}>{m.hasPassword ? "Change password" : "Set a password"}</button>
            {m.hasPassword && (
              <button disabled={busy || only} title={only ? lastReason : "Remove the password"} onClick={() => act(() => auth.removePassword(), "Password removed")}>
                Remove
              </button>
            )}
          </div>
        )}
        {!editing && m.hasPassword && only && (
          <div className="explain">You can't remove the password while it's your only way to sign in.{passkeysAvailable() && " Add a passkey first."}</div>
        )}
        {editing && (
          <form
            className="password-form"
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
      </div>
      <div className="card" id="recovery-codes">
        <div className="q">Recovery codes</div>
        {codes ? (
          <>
            <div className="sub">Your new codes. Save them now: they won't be shown again, and your earlier codes no longer work.</div>
            <RecoveryCodeList codes={codes} />
            <div className="buttons">
              <button className="primary" onClick={() => setCodes(null)}>
                I've saved them
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="row">
              <div className="grow sub">
                {rc.total === 0
                  ? "No recovery codes yet."
                  : rc.left === 0
                    ? `All ${rc.total} codes from ${day(rc.createdAt)} are used. Make new ones.`
                    : `${rc.left} of ${rc.total} left, made ${day(rc.createdAt)}.`}
              </div>
              {!replacing && (
                <button className={rc.left === 0 ? "primary" : undefined} disabled={busy} onClick={() => (rc.left > 0 ? setReplacing(true) : makeCodes())}>
                  {rc.total === 0 ? "Make recovery codes" : "Make new codes"}
                </button>
              )}
            </div>
            {replacing && (
              <div className="row">
                <div className="grow sub">Your current codes will stop working.</div>
                <button className="primary" disabled={busy} onClick={makeCodes}>
                  Replace them
                </button>
                <button disabled={busy} onClick={() => setReplacing(false)}>
                  Cancel
                </button>
              </div>
            )}
            <div className="explain">
              If you forget your password or lose your passkey, a recovery code gets you back in from the sign-in page, with no need to reach the machine gmoney runs on. Each code works once.
            </div>
          </>
        )}
      </div>
    </>
  );
}
