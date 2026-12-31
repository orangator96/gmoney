// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategorySetView, CategoryStepView } from "../src/api.ts";
import { CategoryChanges } from "../src/CategoryChanges.tsx";
import { grouped, stepFlags, stepWords } from "../src/categoryChanges.ts";

const step = (n: number, extra: Partial<CategoryStepView>): CategoryStepView => ({
  n, action: "create", reason: null, from: null, to: null, transactions: 0, inside: 0, goals: [], income: null, problem: null, ...extra,
});

describe("the words for a change", () => {
  it("says what each one does", () => {
    expect(stepWords(step(1, { action: "create", to: ["Home", "Garden"] }))).toBe("Home › Garden");
    expect(stepWords(step(1, { action: "rename", from: ["Home", "Power"], to: ["Home", "Electricity"] }))).toBe("Power → Electricity");
    expect(stepWords(step(1, { action: "move", from: ["Home", "Water"], to: ["Bills", "Water"] }))).toBe("Water · Home → Bills");
    expect(stepWords(step(1, { action: "move", from: ["Home", "Water"], to: ["Water"] }))).toBe("Water · Home → Top level");
    expect(stepWords(step(1, { action: "delete", from: ["Home", "Misc"] }))).toBe("Home › Misc");
  });
  it("flags what the line doesn't say", () => {
    expect(stepFlags(step(1, { from: ["Home"], income: "in", goals: ["Home"], inside: 3 }))).toEqual(["Becomes money in", "Its goal is removed", "With 3 inside it"]);
    expect(stepFlags(step(1, { from: ["Pay"], income: "out", goals: ["Bonus"] }))).toEqual(["No longer money in", "Goals removed: Bonus"]);
  });
  it("keeps the headings in order and drops empty ones", () => {
    expect(grouped([step(1, { action: "hide" }), step(2, { action: "create" })]).map((g) => g.title)).toEqual(["New", "Hide"]);
  });
});

const view = (leaveOut: number[]): CategorySetView => ({
  id: "p1", version: 1, summary: "Tidier.", basis: "b1", origin: { name: "Helper", model: null }, toDistribute: { now: 100, after: leaveOut.length ? 300 : 200 },
  steps: [
    step(1, { action: "create", to: ["Bills"] }),
    step(2, { action: "move", from: ["Home", "Water"], to: ["Bills", "Water"], transactions: 14, reason: "A bill" }),
    step(3, { action: "delete", from: ["Home", "Misc"], problem: leaveOut.includes(1) ? "Needs a change you unticked" : "Has 2 things inside it" }),
  ],
});

let sent: unknown[];
let asked: string[];
let waiting: boolean;
let stale: boolean;
beforeEach(() => {
  sent = [];
  asked = [];
  waiting = true;
  stale = false;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const at = new URL(url, "http://x");
    if (at.pathname === "/api/categories/changes") {
      asked.push(at.search);
      return Response.json(waiting ? view(at.searchParams.get("leaveOut")?.split(",").map(Number) ?? []) : null);
    }
    sent.push(JSON.parse(init!.body as string));
    if (stale) return Response.json({ error: "stale" }, { status: 409 });
    waiting = false;
    return Response.json({ actionId: "a1", undoable: true });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  const notify = vi.fn();
  render(<CategoryChanges seq={1} notify={notify} reload={async () => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  return { notify, dialog: within(screen.getByRole("dialog", { name: "Category changes" })) };
};

describe("reviewing suggested category changes", () => {
  it("applies what stays ticked, with the rest left out", async () => {
    const { notify, dialog } = await open();
    expect((dialog.getByRole("checkbox", { name: "Home › Misc" }) as HTMLInputElement).disabled).toBe(true);
    expect(dialog.getByRole("button", { name: "Apply 2 changes" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("checkbox", { name: "Bills" }));
    await waitFor(() => expect(asked.at(-1)).toBe("?leaveOut=1"));
    await dialog.findByText("Needs a change you unticked");
    fireEvent.click(await dialog.findByRole("button", { name: "Apply 1 change" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Applied 1 change", "done", "a1"));
    expect(sent[0]).toMatchObject({ type: "applyCategoryChanges", id: "p1", version: 1, basis: "b1", leaveOut: [1, 3] });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Review" })).toBeNull());
  });
  it("keeps the ticks when the categories changed underneath", async () => {
    const { dialog } = await open();
    fireEvent.click(dialog.getByRole("checkbox", { name: "Bills" }));
    stale = true;
    fireEvent.click(await dialog.findByRole("button", { name: "Apply 1 change" }));
    await dialog.findByText("Your categories changed. Check the list again.");
    expect((dialog.getByRole("checkbox", { name: "Bills" }) as HTMLInputElement).checked).toBe(false);
  });
  it("drops the whole set", async () => {
    const { dialog } = await open();
    fireEvent.click(dialog.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(sent[0]).toMatchObject({ type: "dismissProposals", ids: ["p1"] }));
  });
});
