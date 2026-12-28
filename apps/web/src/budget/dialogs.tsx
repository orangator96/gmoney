/** The budget's own dialogs: Move money from the top, a new category, and the settings. */
import { useState, type FormEvent } from "react";
import type { BudgetView, Category } from "../api.ts";
import { Dialog } from "../Dialog.tsx";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import { MoveForm } from "./MoveForm.tsx";
import type { Run } from "./parts.tsx";

export function MoveDialog({ view, run, onClose }: { view: BudgetView; run: Run; onClose: () => void }) {
  return (
    <Dialog title="Move money" onClose={onClose}>
      <MoveForm view={view} run={run} from="td" to={view.lines.find((l) => l.kind === "envelope") ? `c:${view.lines.find((l) => l.kind === "envelope")!.categoryId}` : "td"} amount={0} verb="Move" choose={{ from: (e) => e.key === "td" || e.has > 0, to: () => true }} onDone={onClose} />
    </Dialog>
  );
}

export function AddCategoryDialog({ categories, run, onClose }: { categories: Category[]; run: Run; onClose: () => void }) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const done = await run({ type: "createCategory", parentId: parent || null, name: name.trim() });
    if (done !== undefined) onClose();
  };
  return (
    <Dialog title="New category" onClose={onClose}>
      <form className="tw:flex tw:flex-col tw:gap-2" onSubmit={(e) => void save(e)}>
        <Field label="Name">
          <input aria-label="Name" autoFocus className="tw:w-full" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Under">
          <select aria-label="Under" className="tw:w-full tw:min-w-0" value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">Top level</option>
            {categories.filter((c) => c.visible && c.role !== "ready_to_assign").map((c) => (
              <option key={c.id} value={c.id}>{c.path.join(" › ")}</option>
            ))}
          </select>
        </Field>
        <div className="tw:flex tw:justify-end tw:gap-2">
          <Button type="button" variant="ghost" size="control" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="control" disabled={!name.trim()}>Add</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SettingsDialog({ run, onClose, onStopped }: { run: Run; onClose: () => void; onStopped: () => void }) {
  const [sure, setSure] = useState(false);
  const stop = async () => {
    const done = await run({ type: "stopBudget" });
    if (done === undefined) return;
    onStopped();
    onClose();
  };
  return (
    <Dialog title="Budget settings" onClose={onClose}>
      {sure && <p className="tw:m-0 tw:text-sm">Everything in your envelopes goes back to To distribute. Money set aside on cards stays.</p>}
      <div className="tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-2">
        <Button variant="ghost" size="control" className="tw:text-destructive" onClick={() => (sure ? void stop() : setSure(true))}>
          Stop budgeting
        </Button>
        <Button variant="ghost" size="control" onClick={onClose}>Cancel</Button>
      </div>
    </Dialog>
  );
}
