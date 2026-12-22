import { useEffect, useRef, useState } from "react";
import { auth, type SetupTicket } from "./auth.ts";
import { Owner, Page, useAttempt } from "./SignIn.tsx";

// Joining with an invite (design board Join.dc.html): a link or QR code carries the code, or it is typed. Then a new
// person picks a name and a way to sign in, on the same screen a new owner gets.

type Step = { kind: "checking" } | { kind: "type" } | { kind: "dead" } | { kind: "create"; ticket: SetupTicket };

export function Join({ code: fromLink, onDone, onCreated, onSignIn }: { code: string; onDone: (household?: string) => void; onCreated: () => void; onSignIn: () => void }) {
  const [code, setCode] = useState(fromLink);
  const [step, setStep] = useState<Step>(fromLink ? { kind: "checking" } : { kind: "type" });
  const { busy, error, setError, attempt } = useAttempt();
  const check = (link: boolean) =>
    attempt(
      async () => {
        const ticket = await auth.check(code);
        // A claim or reset code typed here still works: it gets its own screen.
        setStep({ kind: "create", ticket });
      },
      (e) => {
        // A link that no longer works has its own screen. A typed code stays, to be fixed.
        setStep({ kind: link && e.code === "bad_code" ? "dead" : "type" });
        return link && e.code === "bad_code";
      },
    );
  const checked = useRef(false);
  useEffect(() => {
    // Once: a wrong code counts against the setup rate limit.
    if (!fromLink || checked.current) return;
    checked.current = true;
    check(true);
  }, []);
  const retype = () => {
    setCode("");
    setError("");
    setStep({ kind: "type" });
  };

  if (step.kind === "create")
    return (
      <Owner
        ticket={step.ticket}
        onCreated={onCreated}
        onDone={() => onDone(step.ticket.household?.name)}
        expired={() => {
          setStep({ kind: "type" });
          setError("That took too long. Open the invite again.");
        }}
        refused={() => setStep({ kind: "dead" })}
      />
    );
  if (step.kind === "checking")
    return (
      <Page>
        <p role="status">Checking your invite…</p>
      </Page>
    );
  if (step.kind === "dead")
    return (
      <Page>
        <img src="/glen-puzzled.svg" alt="Glen the gator, puzzled" className="auth-glen" />
        <h1>That invite doesn't work any more</h1>
        <p>Invites work once and last 24 hours. Ask the person who sent it for a new one.</p>
        <button className="primary wide" onClick={onSignIn}>
          I've already joined: sign in
        </button>
        <button className="link" onClick={retype}>
          Enter a different code
        </button>
      </Page>
    );
  return (
    <Page>
      <h1>Enter your invite code</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          check(false);
        }}
      >
        <label className="field">
          Invite code
          <input className="auth-invite-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" autoFocus autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
          <span className="hint">Capitals and dashes don't matter.</span>
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="primary wide" disabled={busy || !code.trim()}>
          Continue
        </button>
      </form>
      <button className="link" onClick={onSignIn}>
        Back to sign in
      </button>
    </Page>
  );
}

/** An invite link opened by someone who is signed in (mostly the inviter trying their own). */
export function SignedInAlready({ name, reset, back, signOut }: { name: string; /** The link resets a sign-in; otherwise it's an invite. */ reset?: boolean; back: () => void; signOut: () => void }) {
  return (
    <Page>
      <h1>{reset ? "This link resets a sign-in" : "This invite is for someone new"}</h1>
      <p>
        You're signed in as {name}. {reset ? "Sign out to use it, or open it on the device of the person it's for." : "Sign out to make a new account with it, or open the link on the other person's device."}
      </p>
      <button className="primary wide" onClick={back}>
        Go back to gmoney
      </button>
      <button className="wide" onClick={signOut}>
        Sign out and use it
      </button>
    </Page>
  );
}
