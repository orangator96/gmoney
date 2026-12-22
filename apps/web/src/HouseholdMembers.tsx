import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type Household, type Member, type MemberRole } from "./api.ts";
import { auth, type PendingInvite, type Person } from "./auth.ts";
import { expiryText } from "./dates.ts";
import { Dialog } from "./Dialog.tsx";
import { InviteReady, type NewInvite } from "./InviteDialog.tsx";
import { ROLE_LABELS, RoleChoice } from "./RoleChoice.tsx";
import { restartAtHome } from "./route.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;

export const PRIVACY_LINE = "Only people you add can see this household in gmoney. Whoever runs this server can still read its files outside the app.";
const CHANGED_FIRST = "Someone else changed this list. Here's how it looks now.";

type Asking = { kind: "add" } | { kind: "leave" } | { kind: "remove"; member: Member } | { kind: "step-down"; member: Member; role: MemberRole };

/** Who shares one household (board Households.dc.html): their roles, adding and removing them, and leaving. */
export function HouseholdMembers({ household, serverOwner, invites, onChanged, notify }: {
  household: Household;
  serverOwner: boolean;
  /** Invites into this household that nobody has used (only whoever runs the server has them). */
  invites: PendingInvite[];
  /** Your own role or the invites changed: read the households again. */
  onChanged: () => void;
  notify: Notify;
}) {
  const [members, setMembers] = useState<Member[]>();
  const [asking, setAsking] = useState<Asking>();
  const owner = household.role === "owner";
  const load = useCallback(() => api.members(household.id).then(setMembers, (e) => notify((e as Error).message, "trouble")), [household.id, notify]);
  useEffect(() => {
    load();
  }, [load, household.role]);

  /** A change to the list; whatever happens, what's shown afterwards is what the server has. */
  const change = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (e) {
      notify(e instanceof ApiError && e.body?.code === "stale" ? CHANGED_FIRST : (e as Error).message, "trouble");
    }
    setAsking(undefined);
    await load();
    onChanged();
  };

  /** Once you've left, nothing about that household can be read again, and the top bar mustn't offer it: start over. */
  const leave = async (me: Member) => {
    try {
      await api.removeMember(household.id, me.userId);
    } catch (e) {
      return change(() => Promise.reject(e));
    }
    restartAtHome();
  };

  if (!members) return null;
  const owners = members.filter((m) => m.role === "owner");
  const soleOwner = (m: Member) => m.role === "owner" && owners.length === 1;
  const setRole = (m: Member, role: MemberRole) => change(() => api.setRole(household.id, m.userId, role, m.version));

  return (
    <div className="members">
      {members.map((m) => (
        <div key={m.userId} className="person">
          <span className={`avatar ${m.you ? "" : "other"}`} aria-hidden="true">
            {[...m.name][0]?.toUpperCase()}
          </span>
          <div className="grow">
            <b>{m.name}</b> {m.you && <span className="sub">(you)</span>}
            {owner && m.you && soleOwner(m) && <div className="sub">The only owner, so this can't change. Make someone else an owner first.</div>}
          </div>
          {owner ? (
            <select
              aria-label={`Role for ${m.name}`}
              value={m.role}
              disabled={soleOwner(m)}
              onChange={(e) => {
                const role = e.target.value as MemberRole;
                if (m.you && m.role === "owner") setAsking({ kind: "step-down", member: m, role });
                else setRole(m, role);
              }}
            >
              {Object.entries(ROLE_LABELS).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <span>{ROLE_LABELS[m.role]}</span>
          )}
          {m.you ? !soleOwner(m) && <button onClick={() => setAsking({ kind: "leave" })}>Leave</button> : owner && <button onClick={() => setAsking({ kind: "remove", member: m })}>Remove</button>}
        </div>
      ))}
      {invites.map((i) => (
        <div key={i.id} className="person">
          <div className="grow">
            Pending invite {i.role && <span className="pill">{ROLE_LABELS[i.role]}</span>}
            <div className="sub">Expires {expiryText(i.expiresAt)}</div>
          </div>
          <button onClick={() => change(() => auth.cancelInvite(i.id))}>Cancel invite</button>
        </div>
      ))}
      <div className="person">
        {owner ? (
          <>
            <p className="sub grow">{members.length === 1 && PRIVACY_LINE}</p>
            <button onClick={() => setAsking({ kind: "add" })}>Add someone</button>
          </>
        ) : (
          <p className="sub grow">Only an owner can add people, change roles, rename the household or remove it.</p>
        )}
      </div>

      {asking?.kind === "add" && (
        <AddSomeone
          household={household}
          members={members}
          serverOwner={serverOwner}
          onClose={() => {
            setAsking(undefined);
            load();
            onChanged();
          }}
        />
      )}
      {asking?.kind === "leave" && (
        <Confirm
          title={`Leave ${household.name}?`}
          text={`You lose access right away, and your API tokens for ${household.name} stop working. Nothing in ${household.name} changes. To come back, an owner has to add you again.`}
          action={`Leave ${household.name}`}
          onClose={() => setAsking(undefined)}
          onConfirm={() => leave(members.find((m) => m.you)!)}
        />
      )}
      {asking?.kind === "remove" && (
        <Confirm
          title={`Remove ${asking.member.name} from ${household.name}?`}
          text={`${asking.member.name} loses access right away. They keep their sign-in and any other households.`}
          action={`Remove ${asking.member.name}`}
          onClose={() => setAsking(undefined)}
          onConfirm={() => change(() => api.removeMember(household.id, asking.member.userId))}
        />
      )}
      {asking?.kind === "step-down" && (
        <Confirm
          title={`Stop being an owner of ${household.name}?`}
          text="Only another owner can change it back."
          action="Stop being an owner"
          onClose={() => setAsking(undefined)}
          onConfirm={() => setRole(asking.member, asking.role)}
        />
      )}
    </div>
  );
}

function Confirm({ title, text, action, onClose, onConfirm }: { title: string; text: string; action: string; onClose: () => void; onConfirm: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose} busy={busy}>
      <p>{text}</p>
      <footer>
        <button onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
          }}
        >
          {action}
        </button>
      </footer>
    </Dialog>
  );
}

const NEW = "";

/**
 * Add someone who already signs in here, with no invite. Whoever runs the server picks from the list (or makes an invite
 * for someone new); any other owner types the name, since only the server owner sees who signs in here.
 */
function AddSomeone({ household, members, serverOwner, onClose }: { household: Household; members: Member[]; serverOwner: boolean; onClose: () => void }) {
  const [people, setPeople] = useState<Person[]>();
  const [picked, setPicked] = useState<string>();
  const [name, setName] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  const [invite, setInvite] = useState<NewInvite>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (serverOwner) auth.people().then((r) => setPeople(r.people), (e) => setError((e as Error).message));
  }, [serverOwner]);

  if (invite) return <InviteReady invite={invite} onClose={onClose} />;
  const others = people?.filter((p) => !members.some((m) => m.userId === p.id)) ?? [];
  const who = picked ?? others[0]?.id ?? NEW;
  const chosen = others.find((p) => p.id === who);
  const ready = serverOwner ? !!people : !!name.trim();

  return (
    <Dialog title={`Add someone to ${household.name}`} onClose={onClose} busy={busy}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready) return;
          setBusy(true);
          setError("");
          try {
            if (serverOwner && who === NEW) setInvite(await auth.createInvite({ householdId: household.id, role }));
            else {
              await api.addMember(household.id, serverOwner ? { userId: who } : { name }, role);
              return onClose();
            }
          } catch (err) {
            setError((err as Error).message);
          }
          setBusy(false);
        }}
      >
        {serverOwner ? (
          <label className="field">
            Who
            <select value={who} onChange={(e) => setPicked(e.target.value)} disabled={!people}>
              {others.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW}>New person</option>
            </select>
          </label>
        ) : (
          <label className="field">
            Their name in gmoney
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
          </label>
        )}
        <RoleChoice value={role} onChange={setRole} />
        {error && <div className="auth-error" role="alert">{error}</div>}
        <footer>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !ready}>
            {!serverOwner ? "Add" : who === NEW ? "Make the invite" : `Add ${chosen?.name}`}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
