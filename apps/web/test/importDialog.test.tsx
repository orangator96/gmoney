// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ImportDialog } from "../src/ImportDialog.tsx";
import type { ImportPreview } from "../src/api.ts";

afterEach(cleanup);

const preview = (rows: number, left: number) =>
  ({
    token: "t",
    fileName: "cut-off.ofx",
    format: "ofx",
    notes: [],
    statements: [
      {
        index: 0,
        account: { name: "Checking" },
        accountId: null,
        suggestedName: "Checking",
        suggestedType: "checking",
        rows,
        range: null,
        sample: [],
        skipped: left ? [{ reason: "rows without a readable date or amount", count: left }] : [],
        review: { reasons: [] },
      },
    ],
  }) as unknown as ImportPreview;
const show = (p: ImportPreview) => render(<ImportDialog preview={p} accounts={[]} categories={[]} onClose={() => {}} onDone={() => {}} />);
const button = () => screen.getByRole("button", { name: "Import" }) as HTMLButtonElement;

it("won't import a file whose every row was left out", () => {
  show(preview(0, 1));
  expect(screen.getByText(/1 row without a readable date or amount left out/)).toBeTruthy();
  expect(button().disabled).toBe(true);
});

it("still imports a statement that simply has no rows", () => {
  show(preview(0, 0));
  expect(button().disabled).toBe(false);
});

// A real <dialog>, so Escape closes it and the keyboard can't get behind it.
it("opens as a modal dialog", () => {
  show(preview(2, 0));
  expect(screen.getByRole("dialog", { name: "Import cut-off.ofx" }).tagName).toBe("DIALOG");
});
