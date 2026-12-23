import { useCallback, useEffect, useState } from "react";
import { api, type Household } from "./api.ts";
import { auth, type PendingInvite, type Person, type Removal } from "./auth.ts";
import { daysAgo, expiryText, localToday, relativeDay, showDate } from "./dates.ts";
import { Dialog } from "./Dialog.tsx";
import { HandOver, InviteDialog } from "./InviteDialog.tsx";
import { ROLE_LABELS } from "./RoleChoice.tsx";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const signedIn = (p: Person) => {
  if (p.you) return "signed in now";
  if (!p.lastSignIn) return "never signed in";
  const day = localToday(new Date(p.lastSignIn));
  return `last signed in ${daysAgo(day) <= 0 ? "today" : relativeDay(day)}`;
};

/** Settings → People (board People.dc.html), for whoever runs this server: who can sign in, and inviting someone new. */
export function PeopleSettings({ notify }: { notify: Notify }) {
  const [data, setData] = useState<{ people: Person[]; invites: PendingInvite[] }>();
  const [households, setHouseholds] = useState<Household[]>([]);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Person>();
  const [resetting, setResetting] = useState<Person>();

  const load = useCallback(async () => {
    try {
      const [people, h] = await Promise.all([auth.people(), api.households()]);
      setData(people);
      setHouseholds(h.households);
    } catch (e) {
      notify((e as Error).message, "trouble");
    }
  }, [notify]);
  useEffect(() => {
    load();
  }, [load]);

  const cancel = async (id: string) => {
    try {
      await auth.cancelInvite(id);
    } catch (e) {
      notify((e as Error).message, "trouble");
    }
    await load();
  };

  if (!data) return null;
  return (
    <>
      <div className="people-head">
        <div className="grow">
          <h2>People</h2>
          <p className="hint">You can add and remove people. Their own households aren't shown to you, but backups include them.</p>
        </div>
        <button className="primary" onClick={() => setInviting(true)}>
          Invite someone
        </button>
      </div>
      <div className="card people-list">
        {data.people.map((p) => (
          <div key={p.id} className="person">
            <span className={`avatar ${p.you ? "" : "other"}`} aria-hidden="true">
              {[...p.name][0]?.toUpperCase()}
            </span>
            <div className="grow">
              <b>{p.name}</b> {p.you && <span className="sub">(you)</span>} {p.you && <span className="pill">Runs this server</span>}
              <div className="sub">
                Added {showDate(p.createdAt)} · {signedIn(p)} · {count(p.households, "household")}
              </div>
            </div>
            {!p.you && <button onClick={() => setResetting(p)}>Reset sign-in</button>}
            {!p.you && <button onClick={() => setRemoving(p)}>Remove</button>}
          </div>
        ))}
        {data.people.length === 1 && <p className="sub">It's just you here. Invite someone to share a household, or to keep one of their own.</p>}
      </div>

      {data.invites.length > 0 && (
        <>
          <h3>Pending invites</h3>
          <div className="card people-list">
            {data.invites.map((i) => (
              <div key={i.id} className="person">
                <div className="grow">
                  <b>{i.householdId ? `New person, joining ${households.find((h) => h.id === i.householdId)?.name ?? "a household"}` : "New person, starting their own household"}</b>{" "}
                  {i.role && <span className="pill">{ROLE_LABELS[i.role]}</span>}
                  <div className="sub">Expires {expiryText(i.expiresAt)}</div>
                </div>
                <button onClick={() => cancel(i.id)}>Cancel invite</button>
              </div>
            ))}
          </div>
        </>
      )}

      {inviting && (
        <InviteDialog
          households={households.filter((h) => h.role === "owner")}
          onClose={() => {
            setInviting(false);
            load();
          }}
        />
      )}
      {resetting && <ResetDialog person={resetting} onClose={() => setResetting(undefined)} />}
      {removing && (
        <RemoveDialog
          person={removing}
          onClose={() => setRemoving(undefined)}
          onRemoved={(kept) => {
            setRemoving(undefined);
            if (kept) notify(`${removing.name} was removed. ${count(kept, "household")} of theirs couldn't be removed and ${kept === 1 ? "was" : "were"} left on the server.`, "trouble");
            else notify(`${removing.name} was removed.`, "done");
            load();
          }}
        />
      )}
    </>
  );
}

/** A one-time link for someone who can't sign in: asked first, then handed over like an invite. */
function ResetDialog({ person, onClose }: { person: Person; onClose: () => void }) {
  const [made, setMade] = useState<{ code: string; expiresAt: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const make = async () => {
    setBusy(true);
    setError("");
    try {
      setMade(await auth.createResetLink(person.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (made)
    return (
      <HandOver
        title={`${person.name}'s reset link is ready`}
        expiresAt={made.expiresAt}
        link={`${location.origin}/#reset=${made.code}`}
        code={[made.code.slice(0, 11), made.code.slice(12)]}
        codeAt={`At ${location.host}, under "Use a recovery or reset code".`}
        warning={`Anyone with this can sign in as ${person.name}. Give it only to ${person.name}.`}
        elsewhere="then make the link from there"
        onClose={onClose}
      />
    );
  return (
    <Dialog title={`Reset ${person.name}'s sign-in?`} onClose={onClose} busy={busy}>
      <p>
        You get a link to give {person.name}. Using it replaces their password, passkeys, recovery codes and API tokens. {person.name} is told each time a link is used.
      </p>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <footer>
        <button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="primary" disabled={busy} onClick={make}>
          Make the link
        </button>
      </footer>
    </Dialog>
  );
}

const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** What removing someone takes, asked before anything changes. Household names are never shown: they may not be yours. */
function RemoveDialog({ person, onClose, onRemoved }: { person: Person; onClose: () => void; onRemoved: (kept: number) => void }) {
  const [preview, setPreview] = useState<Removal>();
  const [typed, setTyped] = useState("");
  const [own, setOwn] = useState(false);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => auth.removal(person.id).then(setPreview, (e) => setError((e as Error).message)), [person.id]);
  useEffect(() => {
    read();
  }, [read]);

  const ready =
    !!preview &&
    typed.trim().toLowerCase() === person.name.toLowerCase() &&
    (!preview.privateHouseholds || own) &&
    preview.shared.every((h) => h.members.some((m) => m.userId === owners[h.id]));

  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await auth.removePerson(person.id, { confirm: typed, removeHouseholds: own, newOwners: owners });
      onRemoved(r.householdsKept);
    } catch (e) {
      setError((e as Error).message);
      // Their households may have changed since the dialog opened.
      await read();
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Remove ${person.name}?`} onClose={onClose} busy={busy}>
      <p>
        {person.name} is signed out everywhere and can't sign in again. Changes they made keep their name, so the name can't be used again.
        {preview && preview.aiModels > 0 && " Their AI models are removed too."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) remove();
        }}
      >
        {preview && preview.privateHouseholds > 0 && (
          <label className="choice">
            <input type="checkbox" checked={own} onChange={(e) => setOwn(e.target.checked)} />
            <span>
              Also remove their {preview.privateHouseholds} private {preview.privateHouseholds === 1 ? "household" : "households"}
              <span className="sub">
                {preview.privateHouseholds === 1
                  ? "Needed to go on, because nobody else is in it. Its file is moved aside on the server, not deleted."
                  : "Needed to go on, because nobody else is in them. Their files are moved aside on the server, not deleted."}
              </span>
            </span>
          </label>
        )}
        {preview?.shared.map((h) => (
          <label key={h.id} className="field">
            New owner of the household {person.name} shares with {and(h.members.map((m) => m.name))}
            <select value={owners[h.id] ?? ""} onChange={(e) => setOwners((o) => ({ ...o, [h.id]: e.target.value }))}>
              <option value="">Choose someone</option>
              {h.members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="field">
          Type {person.name} to confirm
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <footer>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="danger" disabled={busy || !ready}>
            Remove {person.name}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
