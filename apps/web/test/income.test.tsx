// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type Category, type MoneyReport, type ReportLine } from "../src/api.ts";
import { Categories } from "../src/Categories.tsx";
import { ReportTable } from "../src/reports/ReportTable.tsx";
import * as undo from "../src/undo.ts";

const category = (id: string, name: string, over: Partial<Category> = {}): Category => ({
  id, name, parent_id: null, path: [name], depth: 1, sort: 0, hidden: false, visible: true, leaf: true, version: 1, role: null, income: false,
  usage: { transactions: 0, splits: 0, rules: 0 }, ...over,
});

afterEach(() => (cleanup(), vi.restoreAllMocks()));

describe("moving a category into income", () => {
  const list = [
    category("rta", "Ready to Assign", { role: "ready_to_assign", income: true }),
    category("side", "Side work", { usage: { transactions: 2, splits: 0, rules: 0 } }),
    category("new", "Fresh"),
  ];
  let sent: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.spyOn(api, "categoryUsage").mockResolvedValue(list);
    vi.spyOn(api, "categorySchemes").mockResolvedValue([]);
    sent = vi.spyOn(undo, "sendUndoable").mockResolvedValue({ undoable: true, actionId: "a" } as never);
  });
  const indent = async (name: string) => {
    render(<Categories seq={0} notify={() => {}} reload={async () => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Indent" }));
  };

  it("asks first when it has transactions", async () => {
    await indent("Side work");
    expect(screen.getByText("Count Side work as money in?")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ type: "moveCategory", id: "side", parentId: "rta" }), expect.anything());
  });

  it("asks before a move out of income", async () => {
    vi.spyOn(api, "categoryUsage").mockResolvedValue([list[0]!, category("pay", "Pay", { parent_id: "rta", depth: 2, income: true, usage: { transactions: 1, splits: 0, rules: 0 } })]);
    render(<Categories seq={0} notify={() => {}} reload={async () => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Pay" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Outdent" }));
    expect(screen.getByText("Stop counting Pay as money in?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(sent).not.toHaveBeenCalled();
  });

  it("asks on a drop, where only a category inside has transactions", async () => {
    vi.spyOn(api, "categoryUsage").mockResolvedValue([list[0]!, category("work", "Work", { leaf: false }), category("gig", "Gig", { parent_id: "work", depth: 2, usage: { transactions: 0, splits: 1, rules: 0 } })]);
    render(<Categories seq={0} notify={() => {}} reload={async () => {}} />);
    const target = (await screen.findByText("Ready to Assign")).closest('[role="treeitem"]')!;
    const dataTransfer = { setData: () => {}, effectAllowed: "" };
    fireEvent.dragStart(screen.getByText("Work").closest('[role="treeitem"]')!, { dataTransfer });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: -10, height: 20 } as DOMRect);
    fireEvent.dragOver(target, { clientY: 0 });
    fireEvent.drop(target);
    expect(screen.getByText("Count Work as money in?")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("offers New inside on Ready to Assign", async () => {
    render(<Categories seq={0} notify={() => {}} reload={async () => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Ready to Assign" }));
    expect((screen.getByRole("menuitem", { name: "New inside" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("doesn't ask for a move that changes no past figure", async () => {
    vi.spyOn(api, "categoryUsage").mockResolvedValue([list[0]!, list[2]!]);
    await indent("Fresh");
    expect(screen.queryByText(/as money in/)).toBeNull();
    expect(sent).toHaveBeenCalled();
  });
});

describe("money in by category", () => {
  const line = (id: string, name: string, total: number, parentId: string | null, own?: number): ReportLine => ({
    id, name, parentId, total, amounts: [total], ...(own === undefined ? {} : { own: { total: own, amounts: [own] } }),
  });
  const side = (total: number, categories: ReportLine[], uncategorized: ReportLine | null = null) => ({ total, amounts: [total], categories, uncategorized, tracking: [] });
  const report = (categories: ReportLine[], uncategorized: ReportLine | null): MoneyReport => ({
    columns: [{ from: "2026-12-01", to: "2026-12-31" }], interval: "month", accountIds: [], categoryId: null,
    totals: { in: 2500, out: 0, net: 2500 }, in: side(2500, categories, uncategorized), out: side(0, []),
  }) as unknown as MoneyReport;

  it.each([false, true])("lists the income categories, the rest and uncategorized under Money in (phone %s)", (totals) => {
    const lines = [line("rta", "Ready to Assign", 2300, null, 300), line("salary", "Salary", 2000, "rta")];
    render(<ReportTable report={report(lines, { ...line("", "Uncategorized", 200, null), id: null })} totals={totals} openList={() => {}} />);
    const rows = screen.getAllByRole("rowheader").map((r) => r.textContent);
    expect(rows.slice(0, 5)).toEqual(["Money in", "Salary", "Ready to Assign, other", "Uncategorized", "Money out"]);
  });

  it("stays as it was with no income categories", () => {
    render(<ReportTable report={report([line("rta", "Ready to Assign", 2500, null)], null)} openList={() => {}} />);
    expect(screen.getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["Money in", "Money out", "Difference"]);
  });
});
