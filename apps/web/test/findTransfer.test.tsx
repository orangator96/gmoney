// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "../src/api.ts";
import { FindTransfer } from "../src/transactions/index.ts";

const t = { id: "t1", version: 3, account_id: "chk", account: "Riverbend Checking", amount: -100000, date: "2026-12-03", bank_description: "EXTERNAL TRANSFER TO HARBOR" } as Tx;
const candidate = (id: string, difference: number) => ({ id, version: 7, accountId: id, account: `Northwind ${id}`, date: "2026-12-05", amount: 100000 + difference, description: "DEPOSIT", difference, reasons: ["2 days later"] });
let urls: string[];

beforeEach(() => {
  urls = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ candidates: [candidate("near", -1500), candidate("same", 0)] }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async () => {
  const run = vi.fn(async (_cmd: Record<string, unknown>, _done?: unknown) => ({}));
  const onClose = vi.fn();
  render(<FindTransfer t={t} accounts={[{ id: "chk", name: "Riverbend Checking" }]} run={run} onClose={onClose} />);
  await screen.findByText("Northwind same");
  return { run, onClose };
};

describe("Find the other side", () => {
  it("picks the equal amount, and can't pick a near one", async () => {
    const { run, onClose } = await open();
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios[0].disabled).toBe(true);
    expect(screen.getByText(/\$15\.00 less, so it can't be linked/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link as transfer" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(run.mock.calls[0][0]).toEqual({ type: "linkTransfer", id: "t1", version: 3, otherId: "same", otherVersion: 7 });
  });

  it("widens the search, and sends the other answers", async () => {
    const { run } = await open();
    expect(urls[0]).toContain("days=7&within=2500");
    fireEvent.click(screen.getByRole("button", { name: "Widen search" }));
    await waitFor(() => expect(urls.at(-1)).toContain("days=30&within=10000"));
    await screen.findByText("Northwind same");
    fireEvent.click(screen.getByLabelText(/isn't in gmoney yet/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run).toHaveBeenCalled());
    expect(run.mock.calls[0][0]).toEqual({ type: "setTransferWait", id: "t1", version: 3, until: "account" });
  });
});
