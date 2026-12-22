import { useState, type FormEvent, type ReactNode } from "react";
import { Modal } from "./ui/modal.tsx";
import { AuthError, auth, deviceLabel, noPasskeysReason, passkeysAvailable, passwordAdvice, type SetupDone, type SetupTicket } from "./auth.ts";
import { momentText } from "./dates.ts";
import { SaveRecoveryCodes } from "./RecoveryCodes.tsx";

// The screens before the app (design board SignIn.dc.html): claim a new server, create the owner, sign in, and
// get back in with a recovery code or a reset code (Join.tsx has the screens for an invite). Errors are the server's plain sentences; a 429 says how long to wait.

export function Page({ children, glen }: { children: ReactNode; glen?: "wave" }) {
  return (
    <main className="auth-page">
      <section className="auth-card">
        {glen && <img src="/glen-wave.svg" alt="Glen the gator, waving a gold coin" className="auth-glen" />}
        {children}
      </section>
    </main>
  );
}

export function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = async (fn: () => Promise<unknown>, onError?: (e: AuthError) => boolean | void) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      const err = e instanceof AuthError ? e : new AuthError((e as Error).message || "Something went wrong.", 0, "error");
      if (onError?.(err) !== true && err.code !== "cancelled") setError(err.message);
      else if (err.code === "cancelled") setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, attempt };
}

const Remember = ({ value, onChange, days }: { value: boolean; onChange: (v: boolean) => void; days?: boolean }) => (
  <label className="auth-check">
    <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> Remember this device{days ? " (90 days)" : ""}
  </label>
);

/** Claim a new server (claim code), or use a reset code: first the code, then the owner's first way in. */
export function Setup({ mode, open, code: given, onDone, onCreated, onBack }: { mode: "claim" | "reset"; open?: boolean; /** From a reset link. */ code?: string; onDone: () => void; onCreated?: () => void; onBack?: () => void }) {
  const [code, setCode] = useState(given ?? "");
  const [ticket, setTicket] = useState<SetupTicket | null>(null);
  const { busy, error, setError, attempt } = useAttempt();

  if (!ticket && mode === "claim" && open)
    return (
      <Page>
        <img src="/splash.svg" alt="An alligator resting at the surface, a gold g coin on its nose" className="auth-splash" />
        <h1>Keeping an eye on your money</h1>
        <p>Welcome. Create the owner account to set up gmoney.</p>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="primary wide" disabled={busy} onClick={() => attempt(async () => setTicket(await auth.openClaim()), (err) => (err.code === "already_claimed" || err.code === "code_required" ? (onDone(), true) : undefined))}>
          Get started
        </button>
      </Page>
    );
  if (!ticket)
    return (
      <Page>
        {mode === "claim" ? (
          <>
            <img src="/splash.svg" alt="An alligator resting at the surface, a gold g coin on its nose" className="auth-splash" />
            <h1>Keeping an eye on your money</h1>
            <p>This gmoney doesn't have an owner yet. Enter the claim code to set it up.</p>
          </>
        ) : (
          <>
            <h1>Get back in</h1>
            <p>Enter one of the recovery codes you saved when you set up gmoney. Each code works once.</p>
            <details className="auth-more">
              <summary>No recovery codes?</summary>
              <p>Whoever runs gmoney can set a new password on that machine. In Docker:</p>
              <pre className="auth-command">docker exec -it &lt;container&gt; /nodejs/bin/node /app/gmoney.mjs users reset-owner</pre>
              <p className="soft">
                From the container's own console, run <code>/nodejs/bin/node /app/gmoney.mjs users reset-owner</code>. From a source checkout, run{" "}
                <code>pnpm gmoney users reset-owner</code>. Add <code>--code</code> for a reset code to enter here instead.
              </p>
            </details>
          </>
        )}
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            attempt(async () => setTicket(await auth.check(code)), (err) => {
              if (err.code === "already_claimed") {
                onDone();
                return true;
              }
            });
          }}
        >
          <label className="field">
            {mode === "claim" ? "Claim code" : "Recovery or reset code"}
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder={mode === "claim" ? "XXXX-XXXX-XXXX-XXXX" : "XXXXX-XXXXX"} autoFocus autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
            {mode === "claim" && <span className="hint">It's in the server log (look for "claim code"), or it's the GMONEY_CLAIM_CODE you set.</span>}
          </label>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button className="primary wide" disabled={busy || !code.trim()}>
            Continue
          </button>
        </form>
        {onBack && (
          <button className="link" onClick={onBack}>
            Back to sign in
          </button>
        )}
      </Page>
    );

  return <Owner ticket={ticket} onDone={onDone} onCreated={onCreated} expired={() => { setTicket(null); setError("That took too long. Start again."); }} />;
}

/** "Your sign-in was also reset today at 6:02 PM.", for the uses before this one in the last 30 days. */
export function alsoReset(resets: { at: string }[], now = new Date()): string | undefined {
  const times = resets.slice(1).filter((r) => now.getTime() - Date.parse(r.at) < 30 * 86_400_000).map((r) => momentText(r.at, now));
  return times.length ? `Your sign-in was also reset ${times.join(" and ")}.` : undefined;
}

/** Why there's no passkey here, on the screens before the app. Plain HTTP isn't mentioned there, only in Settings. */
const passkeyNote = () => (window.isSecureContext ? noPasskeysReason() : null);

/** A first (or new) way to sign in, for a claimed server, a reset or recovery code, or an invite; then any recovery codes. */
export function Owner({ ticket, onDone, expired, onCreated, refused }: { ticket: SetupTicket; onDone: () => void; expired: () => void; /** The account exists now; recovery codes may still be on screen. */ onCreated?: () => void; /** An invite stopped working between checking it and using it. */ refused?: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [withPassword, setWithPassword] = useState(!passkeysAvailable());
  const [remember, setRemember] = useState(true);
  const { busy, error, attempt } = useAttempt();
  const [taken, setTaken] = useState("");
  const [earlier, setEarlier] = useState<string>();
  const invite = ticket.purpose === "invite";
  /** Someone new names themselves; a reset keeps the name they have. */
  const named = ticket.purpose === "claim" || invite;
  const failed = (e: AuthError) => {
    if (e.code === "bad_ticket") {
      expired();
      return true;
    }
    if (e.code === "bad_code" && refused) {
      refused();
      return true;
    }
    if (e.code === "name_taken") {
      setTaken(name);
      return true;
    }
  };
  // Someone new sees their recovery codes before the app.
  const finished = async (r: SetupDone) => {
    onCreated?.();
    if (!r.recoveryCodes?.length) return onDone();
    // Codes after a reset mean it was a link from whoever runs the server. Any other use lately is said now.
    setCodes(r.recoveryCodes);
    // Not waited for: the codes are shown once, and must not depend on this.
    if (ticket.purpose === "reset") auth.methods().then((m) => setEarlier(alsoReset(m.resets)), () => {});
  };
  if (codes) return <SaveRecoveryCodes codes={codes} note={earlier} onDone={onDone} />;
  const left = ticket.recoveryLeft;
  return (
    <Page>
      <h1>{invite ? "You're invited" : named ? "Who's the owner?" : `Welcome back, ${ticket.name}`}</h1>
      {invite && (
        <p>
          {ticket.invitedBy} invited you{" "}
          {ticket.household ? (
            <>
              to share the household <b>{ticket.household.name}</b>.
            </>
          ) : (
            "to gmoney."
          )}
        </p>
      )}
      {!named && <p>Choose a new way to sign in.{ticket.via === "recovery" ? " Passkeys you already have stay; remove any you don't trust in Settings." : " Afterwards, remove any passkey you don't trust in Settings."}</p>}
      {ticket.via === "recovery" && left !== undefined && (
        <p className="sub">
          That recovery code is now used up. {left === 0 ? "It was your last one, so make new ones" : left <= 3 ? `You have ${left} left; make new ones soon` : `You have ${left} left. Make new ones any time`} in Settings → Sign-in.
        </p>
      )}
      {named && (
        <label className="field">
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus autoComplete="username" />
          {taken && taken === name && <span className="auth-error" role="alert">Someone here already uses that name. Pick another.</span>}
          <span className="hint">{invite ? "Shown to people you share with." : "Shown in the top bar."} Up to 40 characters.</span>
        </label>
      )}
      {passkeysAvailable() && (
        <>
          <button
            className="primary wide"
            disabled={busy || (named && !name.trim())}
            onClick={() => attempt(async () => finished(await auth.setupPasskey({ ticket: ticket.ticket, name, remember, label: deviceLabel() })), failed)}
          >
            Use a passkey <span className="soft">(recommended)</span>
          </button>
          {!withPassword && (
            <>
              <div className="auth-or">or</div>
              <button className="wide" disabled={busy} onClick={() => setWithPassword(true)}>
                Use a password
              </button>
            </>
          )}
        </>
      )}
      {!passkeysAvailable() && passkeyNote() && <p className="sub">{passkeyNote()}</p>}
      {withPassword && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            attempt(async () => finished(await auth.setupPassword({ ticket: ticket.ticket, name, password, remember })), failed);
          }}
        >
          <label className="field">
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            <span className="hint">{passwordAdvice(password)}</span>
          </label>
          <button className={passkeysAvailable() ? "wide" : "primary wide"} disabled={busy || !password || (named && !name.trim())}>
            Create with a password
          </button>
        </form>
      )}
      <Remember value={remember} onChange={setRemember} days />
      {error && <div className="auth-error" role="alert">{error}</div>}
    </Page>
  );
}

/** The usual way in: a passkey, or a name and password. */
export function SignIn({ onDone, onReset, onInvite, overlay }: { onDone: () => void; onReset: () => void; onInvite?: () => void; overlay?: boolean }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const { busy, error, attempt } = useAttempt();
  const passkeys = passkeysAvailable();
  const body = (
    <>
      <h1>{overlay ? "You were signed out" : "Welcome back"}</h1>
      {overlay && <p>Sign in again and you'll be right where you were.</p>}
      {!passkeys && passkeyNote() && <p className="sub">{passkeyNote()}</p>}
      {passkeys && (
        <>
          <button className="primary wide" disabled={busy} onClick={() => attempt(async () => (await auth.signInPasskey(remember), onDone()))}>
            Sign in with a passkey
          </button>
          <div className="auth-or">or with a password</div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          attempt(async () => (await auth.signInPassword({ name, password, remember }), onDone()));
        }}
      >
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus={!passkeys} />
        </label>
        <label className="field">
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <button className={passkeys ? "wide" : "primary wide"} disabled={busy || !name.trim() || !password}>
          Sign in
        </button>
      </form>
      <Remember value={remember} onChange={setRemember} />
      {error && <div className="auth-error" role="alert">{error}</div>}
      <button className="link" onClick={onReset}>
        Use a recovery or reset code
      </button>
      {onInvite && (
        <button className="link" onClick={onInvite}>
          I have an invite code
        </button>
      )}
    </>
  );
  return overlay ? (
    // A dialog like any other, locked: opened last, so it's over whatever was open when the session ended.
    <Modal label="You were signed out" className="auth-overlay" locked onClose={() => {}}>
      <Page glen="wave">{body}</Page>
    </Modal>
  ) : (
    <Page glen="wave">{body}</Page>
  );
}
