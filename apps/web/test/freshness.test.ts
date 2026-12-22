import { describe, expect, it } from "vitest";
import { importedText, mostOverdue, needsFile } from "../src/freshness.ts";

const now = new Date(2026, 11, 15, 21, 0);
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).toISOString();
const file = (name: string, last_import_at: string | null, synced = 0) =>
  ({ account_id: name, account_name: name, last_import_at, last_through: "2026-11-14", download_url: null, synced }) as any;

describe("how fresh a file account is", () => {
  it("goes by the last import, not the newest row in the file", () => {
    const f = file("Harbor Card", at(12, 15, 20));
    expect(needsFile(f, now)).toBe(false);
    expect(importedText(f, now)).toBe("Imported today");
  });

  it("needs a file after 30 days, or when it never had one", () => {
    expect(needsFile(file("A", at(11, 15)), now)).toBe(false);
    expect(needsFile(file("A", at(11, 14)), now)).toBe(true);
    expect(needsFile(file("A", null), now)).toBe(true);
    expect(importedText(file("A", null), now)).toBe("No file yet");
    expect(importedText(file("A", at(12, 14)), now)).toBe("Imported yesterday");
    expect(importedText(file("A", at(12, 9)), now)).toBe("Imported 12/09/2026");
  });

  it("never asks for a file when a connection also syncs the account", () => {
    expect(needsFile(file("A", at(1, 2), 1), now)).toBe(false);
    expect(mostOverdue([file("A", at(1, 2), 1)], now)).toBeUndefined();
  });

  it("picks the account waiting longest, one with no file first", () => {
    const [old, older, fresh, never] = [file("Old", at(10, 20)), file("Older", at(9, 1)), file("Fresh", at(12, 10)), file("Never", null)];
    expect(mostOverdue([old, fresh, older], now)?.account_name).toBe("Older");
    expect(mostOverdue([old, older, never], now)?.account_name).toBe("Never");
    expect(mostOverdue([fresh], now)).toBeUndefined();
  });
});
