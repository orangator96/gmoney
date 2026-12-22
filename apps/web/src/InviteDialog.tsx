import { useRef, useState } from "react";
import type { Household } from "./api.ts";
import { auth, type Role } from "./auth.ts";
import { CopyButton } from "./CopyButton.tsx";
import { expiryText } from "./dates.ts";
import { Dialog } from "./Dialog.tsx";
import { QrCode } from "./QrCode.tsx";
import { RoleChoice } from "./RoleChoice.tsx";

export interface NewInvite {
  code: string;
  expiresAt: string;
}

/** Invite someone new (board People.dc.html): what they join, then the dialog that hands the invite over. */
export function InviteDialog({ households, onClose }: { /** The ones you own, which you can invite someone into. */ households: Household[]; onClose: () => void }) {
  // Starts on the choice that shares nothing.
  const [share, setShare] = useState(false);
  const [householdId, setHouseholdId] = useState(households[0]?.id ?? "");
  const [role, setRole] = useState<Role>("owner");
  const [invite, setInvite] = useState<NewInvite>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (invite) return <InviteReady invite={invite} onClose={onClose} />;
  return (
    <Dialog title="Invite someone new" onClose={onClose} busy={busy}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            setInvite(await auth.createInvite(share ? { householdId, role } : {}));
          } catch (err) {
            setError((err as Error).message);
          }
          setBusy(false);
        }}
      >
        <fieldset className="choices">
          <legend>When they join</legend>
          <label className="choice">
            <input type="radio" name="start" checked={!share} onChange={() => setShare(false)} />
            <span>
              They start their own household
              <span className="sub">Private to them. You won't see it in gmoney.</span>
            </span>
          </label>
          {households.length > 0 && (
            <>
              <label className="choice">
                <input type="radio" name="start" checked={share} onChange={() => setShare(true)} />
                <span>They share one of yours</span>
              </label>
              {share && (
                <select aria-label="Household" value={householdId} onChange={(e) => setHouseholdId(e.target.value)}>
                  {households.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </fieldset>
        {share && <RoleChoice value={role} onChange={setRole} />}
        {error && <div className="auth-error" role="alert">{error}</div>}
        <footer>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Make the invite
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

/** An address that only reaches this computer, so no link made here is any use to anyone else. */
const onlyHere = () => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$|\.localhost$/.test(location.hostname);

/** The invite, shown once: a QR code, a link and the code to type. */
export function InviteReady({ invite, onClose }: { invite: NewInvite; onClose: () => void }) {
  return (
    <HandOver
      title="Your gmoney invite is ready"
      expiresAt={invite.expiresAt}
      link={`${location.origin}/#join=${invite.code}`}
      code={[invite.code.slice(0, 9), invite.code.slice(10)]}
      codeAt={`At ${location.host}, under "I have an invite code".`}
      warning="Anyone with this can join. Give it only to the person it's for."
      elsewhere="then invite from there"
      onClose={onClose}
    />
  );
}

/** A one-time link to hand to one person, as a QR code, a link and a code to type. Shown once. */
export function HandOver({ title, expiresAt, link, code, codeAt, warning, elsewhere, onClose }: {
  title: string;
  expiresAt: string;
  link: string;
  /** The code, one line of it each. */
  code: string[];
  codeAt: string;
  warning: string;
  /** What to do from the right address, when this one only works on this computer. */
  elsewhere: string;
  onClose: () => void;
}) {
  const linkBox = useRef<HTMLInputElement>(null);
  const canShare = typeof navigator.share === "function";
  return (
    // Not closed by accident: the code can't be shown again.
    <Dialog title={title} onClose={onClose} dismiss={false}>
      <p>Expires {expiryText(expiresAt)}</p>
      {onlyHere() ? (
        <p className="warn-box">This address only works on this computer. Open gmoney at the address other people use, {elsewhere}.</p>
      ) : (
        <>
          <div className="handover">
            <figure>
              <QrCode link={link} />
              <figcaption className="sub">Scan with their phone</figcaption>
            </figure>
            <div className="handover-ways">
              <label className="field">
                Or send the link
                <input ref={linkBox} className="mono" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              </label>
              <div className="buttons">
                <CopyButton text={link} shown={() => linkBox.current} className="primary" />
                {canShare && (
                  // Closing the share sheet rejects; nothing to say about it.
                  <button type="button" onClick={() => navigator.share({ url: link }).catch(() => {})}>
                    Share
                  </button>
                )}
              </div>
              <h4>Or type this code</h4>
              <div className="invite-code mono">
                {code.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
              <p className="sub">{codeAt}</p>
            </div>
          </div>
          <p className="warn-box">{warning}</p>
        </>
      )}
      <footer>
        {!onlyHere() && <span className="sub grow">You won't see this again.</span>}
        <button className="primary" onClick={onClose}>
          Done
        </button>
      </footer>
    </Dialog>
  );
}
