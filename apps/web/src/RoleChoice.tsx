import type { Role } from "./auth.ts";

export const ROLE_LABELS: Record<Role, string> = { owner: "Owner", member: "Member", "view-only": "View only" };
const WHAT: Record<Role, string> = {
  owner: "Everything you can, including banks, adding people, and removing any member, you too.",
  member: "Categorize, edit, import files and sync. Can't connect banks or manage people.",
  "view-only": "Look at everything and ask Glen. Can't change anything.",
};

/** "What they can do": the three roles with what each means (boards People and Households). */
export function RoleChoice({ value, onChange }: { value: Role; onChange: (role: Role) => void }) {
  return (
    <fieldset className="choices">
      <legend>What they can do</legend>
      {(Object.keys(ROLE_LABELS) as Role[]).map((role) => (
        <label key={role} className="choice">
          <input type="radio" name="role" checked={value === role} onChange={() => onChange(role)} />
          <span>
            {ROLE_LABELS[role]}
            <span className="sub">{WHAT[role]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
