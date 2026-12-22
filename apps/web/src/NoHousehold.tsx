import { useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { UserContext } from "./auth.ts";
import { restartAtHome } from "./route.ts";
import { ResetBanner } from "./ResetBanner.tsx";
import { Page, useAttempt } from "./SignIn.tsx";
import { UserMenu } from "./UserMenu.tsx";

/** The app needs a household. Someone who is in none (a new account, or removed from their last) starts one first. */
export function NeedsHousehold({ children }: { children: ReactNode }) {
  const [none, setNone] = useState<boolean>();
  useEffect(() => {
    // If the list can't be read, the app says why on its own.
    api.households().then(
      (h) => setNone(h.households.length === 0),
      () => setNone(false),
    );
  }, []);
  if (none === undefined)
    return (
      <div className="splash">
        <img src="/loading.svg" alt="gmoney" />
      </div>
    );
  return none ? <StartHousehold /> : children;
}

/** Board Join.dc.html, "No household yet": the top bar with only the account menu, and one field. */
function StartHousehold() {
  const user = useContext(UserContext);
  const [name, setName] = useState(user ? `${user.name}'s money` : "");
  const { busy, error, attempt } = useAttempt();
  return (
    <>
      <div className="topbar" role="banner">
        <span className="grow" />
        <UserMenu />
      </div>
      <ResetBanner page="start" />
      <Page glen="wave">
        <h1>Start your own household</h1>
        <p>A household holds your accounts, budget and bank connections.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            attempt(async () => {
              await api.newHousehold(name);
              restartAtHome();
            });
          }}
        >
          <label className="field">
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <p className="sub">Only people you add can see this household in gmoney. Whoever runs this server can still read its files outside the app.</p>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button className="primary wide" disabled={busy || !name.trim()}>
            Create household
          </button>
        </form>
        <p className="sub">Joining someone else's instead? Ask them to add you.</p>
      </Page>
    </>
  );
}
