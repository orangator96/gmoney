import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../src/markdown.ts";

describe("Ask Glen markdown", () => {
  it("reads paragraphs, bold, lists and tables", () => {
    const blocks = parseMarkdown("You spent **$12.50** here.\nSecond line.\n\n- one\n- **two**\n\n1. first\n2. second\n\n| Month | Spent |\n|---|---:|\n| May | $3.00 |\n| June | $4.00 |");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "ul", "ol", "table"]);
    expect(blocks[0]).toMatchObject({ inline: [{ text: "You spent ", bold: false }, { text: "$12.50", bold: true }, { text: " here. Second line.", bold: false }] });
    expect(blocks[1]).toMatchObject({ items: [[{ text: "one" }], [{ text: "two", bold: true }]] });
    const table = blocks[3] as Extract<(typeof blocks)[number], { kind: "table" }>;
    expect(table.head.map((c) => c[0].text)).toEqual(["Month", "Spent"]);
    expect(table.rows).toHaveLength(2);
  });

  it("keeps anything else as plain text", () => {
    const [b] = parseMarkdown("<b>hi</b> [x](http://y)");
    expect(b).toMatchObject({ kind: "p", inline: [{ text: "<b>hi</b> [x](http://y)", bold: false }] });
  });
});
