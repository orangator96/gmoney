import { useRef, useState } from "react";
import { showMoment } from "./dates.ts";
import { CopyButton } from "./CopyButton.tsx";

// A fresh set of one-time recovery codes, shown once: after creating the owner account, and from Settings → Sign-in.
// Each code gets the owner back in from the sign-in page ("Use a recovery or reset code") with no access to the
// machine gmoney runs on.

const fileText = (codes: string[]) =>
  [
    "gmoney recovery codes",
    `Made ${showMoment(new Date().toISOString())} for ${location.host}`,
    "",
    "Each code works once. On the sign-in page choose \"Use a recovery or reset code\".",
    "Making new codes in Settings → Sign-in stops these from working.",
    "",
    ...codes,
    "",
  ].join("\n");

export function RecoveryCodeList({ codes }: { codes: string[] }) {
  const list = useRef<HTMLOListElement>(null);
  const download = () => {
    const url = URL.createObjectURL(new Blob([fileText(codes)], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "gmoney-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="recovery-codes">
      <ol aria-label="Recovery codes" ref={list}>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="buttons">
        <button type="button" onClick={download}>
          Download
        </button>
        <CopyButton text={fileText(codes)} shown={() => list.current} />
      </div>
    </div>
  );
}

/** The step after creating the owner account: save the codes, then go on. */
export function SaveRecoveryCodes({ codes, note, onDone }: { codes: string[]; /** Something the person has to be told while they are here. */ note?: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <main className="auth-page">
      <section className="auth-card recovery-step">
        <h1>Save your recovery codes</h1>
        {note && <p className="warn-box">{note}</p>}
        <p>If you ever forget your password or lose your passkey, one of these codes gets you back in from the sign-in page. Each works once.</p>
        <p className="sub">Keep them somewhere safe away from this device, such as a password manager or a printed page. Anyone with a code can get into gmoney.</p>
        <RecoveryCodeList codes={codes} />
        <label className="auth-check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've saved these codes
        </label>
        <button className="primary wide" disabled={!saved} onClick={onDone}>
          Continue
        </button>
        <p className="sub">You can make new ones any time in Settings → Sign-in.</p>
      </section>
    </main>
  );
}
