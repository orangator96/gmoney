import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, openDb } from "@gmoney/core";
import { callTool } from "../src/index.ts";
import { HELP_TOPICS, HELP_TOPIC_IDS } from "../src/help.ts";

const WEB = join(import.meta.dirname, "../../../apps/web/src");
const source = (readdirSync(WEB, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => readFileSync(join(WEB, f), "utf8"))
  .join("\n");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name as a label of its own (a string or the text of an element, maybe followed by … or a count), not part of another word. */
const onScreen = (name: string) => new RegExp(`(["'\`>}]|^[ \\t]*)${escape(name)}(…|["'\`<{]| \\{|[ \\t]*$)`, "m").test(source);

describe("app help", () => {
  it.each(HELP_TOPIC_IDS)("%s names only screens and buttons the web app has", (id) => {
    const names = [...HELP_TOPICS[id].text.join("\n").matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]!);
    expect(names.filter((n) => !onScreen(n))).toEqual([]);
  });

  it("answers one topic, and refuses one it doesn't have", () => {
    const ctx = { ledger: new Ledger(openDb(":memory:")), households: { list: () => [], current: () => "" } };
    expect(callTool("app_help", { topic: "export-and-backups" }, ctx)).toMatchObject({ ok: true, value: { help: expect.stringContaining("Backups and data") } });
    expect(callTool("app_help", { topic: "budgets" }, ctx)).toMatchObject({ ok: false });
  });
});
