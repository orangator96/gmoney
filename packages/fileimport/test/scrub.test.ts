import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyCsvMapping, decodeText, detectCsv, isGenericWord, parseOfx, scrubFile } from "../src/index.ts";

const dir = join(import.meta.dirname, "fixtures");
const parse = (text: string, name: string) => {
  if (/\.(ofx|qfx|qbo)$/.test(name)) return parseOfx(text);
  const d = detectCsv(text, name);
  return applyCsvMapping(d.rows, d.mapping, d.last4);
};

describe("scrubbing a file for the shared corpus", () => {
  for (const name of readdirSync(dir).filter((n) => /\.(ofx|qfx|qbo|csv)$/.test(n))) {
    it(`${name}: reads the same way, with nothing personal left`, () => {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const before = parse(decodeText(bytes), name);
      const r = scrubFile(bytes, name, { seed: "test" });
      const after = parse(r.text, name);
      expect(after.statements.length).toBe(before.statements.length);
      before.statements.forEach((b, i) => {
        const a = after.statements[i];
        expect(a.transactions.length).toBe(b.transactions.length);
        expect(a.transactions.map((t) => Math.sign(t.amount))).toEqual(b.transactions.map((t) => Math.sign(t.amount)));
        expect(a.account.type).toBe(b.account.type);
        b.transactions.forEach((t, j) => {
          expect(a.transactions[j].date).not.toBe(t.date);
          if (Math.abs(t.amount) >= 100) expect(a.transactions[j].amount).not.toBe(t.amount);
          const personal = (t.description.match(/[A-Za-z]{2,}/g) ?? []).filter((w) => !isGenericWord(w));
          if (personal.length) expect(a.transactions[j].description).not.toBe(t.description);
        });
        if (b.account.last4) expect(a.account.last4).not.toBe(b.account.last4);
      });
      expect(r.text).not.toMatch(/123456789|PAYROLL ACME|WALGREENS|Albert Heijn/);
    });
  }

  it("keeps generic banking words and the bank's name, and is repeatable with a seed", () => {
    const bytes = new Uint8Array(readFileSync(join(dir, "bank-sgml-102.ofx")));
    const a = scrubFile(bytes, "x.ofx", { seed: "s" }).text;
    expect(a).toContain("<ORG>Riverbend Savings Bank");
    expect(a).toMatch(/<NAME>POS PURCHASE/);
    expect(a).toBe(scrubFile(bytes, "x.ofx", { seed: "s" }).text);
    expect(a).not.toBe(scrubFile(bytes, "x.ofx", { seed: "t" }).text);
  });
});
