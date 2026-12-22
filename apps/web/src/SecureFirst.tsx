import { useRef } from "react";
import { plainHttpAtHome } from "./auth.ts";
import { CopyButton } from "./CopyButton.tsx";

/** The command that puts HTTPS in front of gmoney with Tailscale (design board SignIn.dc.html, screen 1). */
export const TAILSCALE_COMMAND = "tailscale serve --bg 3000";

/** Shown instead of the sign-in screens on plain HTTP to a public address (a home network or tailnet signs in as usual). */
export function SecureFirst({ onContinue }: { onContinue: () => void }) {
  const command = useRef<HTMLElement>(null);
  const local = `http://localhost:${location.port || 3000}`;
  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="secure-h">
        <img src="/glen-puzzled.svg" alt="Glen the gator looking puzzled" className="auth-glen" />
        <h1 id="secure-h">Let's secure this first</h1>
        <p>
          You're reaching gmoney over plain HTTP at a public address. Anyone along the way could read a password and your balances, and passkeys need a secure page. With Tailscale it's one command on the machine that runs gmoney:
        </p>
        <div className="auth-code">
          <code ref={command}>{TAILSCALE_COMMAND}</code>
          <CopyButton className="link" text={TAILSCALE_COMMAND} shown={() => command.current} />
        </div>
        <p className="sub">Then open the https:// address it prints. HTTPS certificates must be on for your tailnet.</p>
        <p className="sub">
          On the same computer as gmoney? <a href={local}>Use localhost</a>, which counts as secure.
        </p>
        <button className="link" onClick={onContinue}>
          Continue without HTTPS
        </button>
      </section>
    </main>
  );
}

/**
 * Above the top bar while plain HTTP to a public address is allowed on purpose: a warning on every screen. On a home
 * network or tailnet there is no banner (the sign-in screens only say that passkeys need HTTPS).
 */
export function HttpBanner() {
  if (window.isSecureContext) return null;
  if (plainHttpAtHome()) return null;
  return (
    <div className="http-banner" role="status">
      <b>This connection isn't encrypted.</b> Passwords and balances can be read along the way, and passkeys aren't available.
      <a href="https://tailscale.com/kb/1242/tailscale-serve" target="_blank" rel="noreferrer noopener">
        How to secure it
      </a>
    </div>
  );
}
