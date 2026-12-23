import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, api, type Household, type Member, type MemberRole } from "./api.ts";
import { auth, type PendingInvite, type Person } from "./auth.ts";
import { expiryText } from "./dates.ts";
import { Dialog } from "./Dialog.tsx";
import { InviteReady, type NewInvite } from "./InviteDialog.tsx";
import { ROLE_LABELS, RoleChoice } from "./RoleChoice.tsx";
import { restartAtHome } from "./route.ts";
import { PHONE, useMedia } from "./layout.ts";
import { Avatar, Block, FIELD, Note, Row, RowName, Tag } from "./settings/Block.tsx";
import { Glyph } from "./settings/icons.tsx";
import { RowMenu } from "./settings/RowMenu.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble") => void;

export const PRIVACY_LINE = "You choose who joins this household. Whoever runs this server can still read its files and backups.";
const CHANGED_FIRST = "Someone else changed this list. Here's how it looks now.";

type Asking = { kind: "add" } | { kind: "leave" } | { kind: "remove"; member: Member } | { kind: "step-down"; member: Member; role: MemberRole };

/** Who shares one household (board Households.dc.html): their roles, adding and removing them, and leaving. */
export function HouseholdMembers({ household, serverOwner, invites, onChanged, notify, extra, sync, open, menu }: {
  household: Household;
  /** The heading's parts that are about the household rather than its people (Households.tsx). */
  extra?: ReactNode;
  sync?: ReactNode;
  open?: ReactNode;
  menu?: ReactNode;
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
  const phone = useMedia(PHONE);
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

  // The heading and its actions don't wait for the list.
  const list = members ?? [];
  const add = owner && members && (
    <Button variant={phone ? "primary" : "outline"} size="control" className={cn(phone && "tw:h-11 tw:w-full")} onClick={() => setAsking({ kind: "add" })}>
      Add someone
    </Button>
  );
  const owners = list.filter((m) => m.role === "owner");
  const soleOwner = (m: Member) => m.role === "owner" && owners.length === 1;
  const setRole = (m: Member, role: MemberRole) => change(() => api.setRole(household.id, m.userId, role, m.version));

  return (
    <div className="tw:flex tw:flex-col tw:gap-2">
      <Block
        title={household.name}
        extra={extra}
        actions={
          <>
            {!phone && sync}
            {open}
            {!phone && add}
            {menu}
          </>
        }
      >
        {list.map((m) => (
          <Row key={m.userId} className="tw:pl-2">
            <Avatar name={m.name} you={m.you} />
            <RowName
              name={
                <>
                  <b className="tw:font-normal">{m.name}</b> {m.you && <span className="tw:text-muted-foreground">(you)</span>}
                </>
              }
              sub={owner && m.you && soleOwner(m) && "The only owner, so this can't change. Make someone else an owner first."}
              className="tw:basis-24"
            />
            {owner ? (
              <select
                className={FIELD}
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
              <span className="tw:pr-2 tw:text-muted-foreground">{ROLE_LABELS[m.role]}</span>
            )}
            {m.you
              ? !soleOwner(m) && (
                  <Button variant="ghost" size="control" onClick={() => setAsking({ kind: "leave" })}>
                    Leave
                  </Button>
                )
              : owner &&
                (phone ? (
                  <RowMenu label={`Actions for ${m.name}`} items={[{ label: "Remove", danger: true, onSelect: () => setAsking({ kind: "remove", member: m }) }]} />
                ) : (
                  <Button variant="ghost" size="control" onClick={() => setAsking({ kind: "remove", member: m })}>
                    Remove
                  </Button>
                ))}
          </Row>
        ))}
        {invites.map((i) => (
          <Row key={i.id}>
            <RowName name="Pending invite" sub={`${phone && i.role ? `${ROLE_LABELS[i.role]} · expires` : "Expires"} ${expiryText(i.expiresAt)}`} />
            {!phone && i.role && <Tag plain>{ROLE_LABELS[i.role]}</Tag>}
            {phone ? (
              <Button variant="icon" size="icon" aria-label="Cancel invite" title="Cancel invite" onClick={() => change(() => auth.cancelInvite(i.id))}>
                <Glyph name="trash" />
              </Button>
            ) : (
              <Button variant="ghost" size="control" onClick={() => change(() => auth.cancelInvite(i.id))}>
                Cancel invite
              </Button>
            )}
          </Row>
        ))}
      </Block>
      {!owner && <Note>Only an owner can add people, change roles, rename the household or remove it.</Note>}
      {owner && members?.length === 1 && <Note>{PRIVACY_LINE}</Note>}
      {phone && sync}
      {phone && add}

      {asking?.kind === "add" && (
        <AddSomeone
          household={household}
          members={list}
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
          onConfirm={() => leave(list.find((m) => m.you)!)}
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
