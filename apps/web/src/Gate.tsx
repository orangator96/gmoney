import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AuthError, SIGNED_IN_EVENT, UserContext, auth, continueWithoutHttps, continuedWithoutHttps, onSignedOut, plainHttpAtHome, type AuthStatus } from "./auth.ts";
import { forgetHousehold } from "./api.ts";
import { forgetConversation } from "./askConversation.ts";
import { Join, SignedInAlready } from "./Join.tsx";
import { dropFragment, inviteInAddress, resetInAddress } from "./route.ts";
import { SecureFirst } from "./SecureFirst.tsx";
import { SignIn, Setup } from "./SignIn.tsx";

type Phase = { kind: "loading" } | { kind: "blocked"; message: string } | { kind: "error"; message: string } | { kind: "ready"; status: AuthStatus };

/**
 * Picks the screen before the app shell: a blocked users database, "secure this first" on plain HTTP to a public address, claiming a new
 * server, signing in, a reset code, or joining by invite. Otherwise the app. A session that ends while the app is open puts the sign-in
 * screen over it (the app stays mounted, so the view and filters come back after signing in).
 */
export function Gate({ children }: { children: (user: { id: string; name: string }, joined?: string) => ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [reset, setReset] = useState(false);
  const [plainOk, setPlainOk] = useState(continuedWithoutHttps());
  const [expired, setExpired] = useState(false);
  /** An invite link's code ("" when one is to be typed), or null when nobody is joining. */
  const [invite, setInvite] = useState<string | null>(inviteInAddress);
  /** The household someone has just joined, to say so once the app opens. */
  const [joined, setJoined] = useState<string>();
  /** A reset link's code, or null. */
  const [link, setLink] = useState<string | null>(resetInAddress);

  const load = useCallback(async () => {
    try {
      setPhase({ kind: "ready", status: await auth.status() });
    } catch (e) {
      if (e instanceof AuthError && e.code === "users_blocked") setPhase({ kind: "blocked", message: e.message });
      else setPhase({ kind: "error", message: (e as Error).message });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => onSignedOut(() => setExpired(true)), []);
  // A link opened in a tab that already shows gmoney changes only the fragment.
  useEffect(() => {
    const read = () => {
      // Only an arriving code counts: dropping a used one leaves the recovery codes on screen.
      const code = inviteInAddress();
      const reset = resetInAddress();
      // The link that just arrived is the one meant: an older one, or an open invite screen, gives way.
      if (code !== null) {
        setInvite(code);
        setLink(null);
      }
      if (reset !== null) {
        setLink(reset);
        setInvite(null);
      }
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const stopJoining = () => {
    dropFragment();
    setInvite(null);
    setLink(null);
  };

  if (phase.kind === "loading")
    return (
      <div className="splash">
        <img src="/loading.svg" alt="gmoney" />
      </div>
    );
  if (phase.kind === "blocked")
    return (
      <main className="auth-page">
        <section className="auth-card" role="alert">
          <img src="/glen-puzzled.svg" alt="Glen the gator looking puzzled" className="auth-glen" />
          <h1>gmoney can't open its sign-in data yet</h1>
          <p>{phase.message}</p>
          <p className="sub">The server's log says which setting decides it. Nothing in your households was touched.</p>
        </section>
      </main>
    );
  if (phase.kind === "error")
    return (
      <main className="auth-page">
        <section className="auth-card" role="alert">
          <h1>Can't reach gmoney</h1>
          <p>{phase.message}</p>
          <button className="primary" onClick={() => { setPhase({ kind: "loading" }); load(); }}>
            Try again
          </button>
        </section>
      </main>
    );

  const { status } = phase;
  // Only plain HTTP to a public address stops first; on a home network or a tailnet a password is fine as it is.
  const needsSecure = !window.isSecureContext && !plainHttpAtHome() && !status.httpAllowed && !plainOk && !status.user;
  // Someone signed in can't use an invite. It isn't used up, and they choose what to do.
  if (status.user && (invite !== null || link !== null))
    return (
      <SignedInAlready
        name={status.user.name}
        reset={link !== null}
        back={stopJoining}
        signOut={async () => {
          await auth.signOut().catch(() => {});
          forgetConversation();
          forgetHousehold();
          // A "You were signed out" that was waiting belongs to the account being left, not the next one.
          setExpired(false);
          await load();
        }}
      />
    );
  if (status.user) {
    const user = status.user;
    return (
      <UserContext.Provider value={user}>
        {children(user, joined)}
        {expired && (
          <SignIn
            overlay
            onReset={() => {
              // A reset code ends every session anyway, so leave the app for the full reset screen.
              setExpired(false);
              forgetHousehold();
              setReset(true);
              setPhase({ kind: "ready", status: { ...phase.status, user: null } });
            }}
            onDone={async () => {
              const s = await auth.status();
              setPhase({ kind: "ready", status: s });
              setExpired(false);
              window.dispatchEvent(new Event(SIGNED_IN_EVENT));
            }}
          />
        )}
      </UserContext.Provider>
    );
  }
  if (needsSecure)
    return (
      <SecureFirst
        onContinue={() => {
          continueWithoutHttps();
          setPlainOk(true);
        }}
      />
    );
  if (!status.claimed) return <Setup mode="claim" open={!!status.claimOpen} onDone={load} />;
  if (invite !== null)
    return (
      <Join
        key={invite}
        code={invite}
        onSignIn={stopJoining}
        // Gone as soon as the account exists, so reloading over the recovery codes doesn't offer the invite again.
        onCreated={dropFragment}
        onDone={async (household) => {
          setJoined(household);
          await load();
          setInvite(null);
        }}
      />
    );
  if (reset || link !== null)
    return (
      <Setup
        key={link}
        mode="reset"
        code={link ?? undefined}
        // Gone as soon as it's used, so reloading over the recovery codes doesn't offer it again.
        onCreated={dropFragment}
        onDone={async () => {
          await load();
          setReset(false);
          setLink(null);
        }}
        onBack={() => {
          stopJoining();
          setReset(false);
        }}
      />
    );
  return <SignIn onDone={load} onReset={() => setReset(true)} onInvite={() => setInvite("")} />;
}
