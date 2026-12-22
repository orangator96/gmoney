/**
 * The little markdown Ask Glen's answers may use: paragraphs, lists, **bold** and tables. Nothing else is ever
 * rendered (no links, images or HTML), so a reply can't leak data through an address. Parsing is separate from
 * drawing so it can be tested.
 */
export type Inline = { text: string; bold: boolean };
export type Block =
  | { kind: "p"; inline: Inline[] }
  | { kind: "ul" | "ol"; items: Inline[][] }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] };

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const parts = text.split(/\*\*(.+?)\*\*/g);
  parts.forEach((part, i) => {
    if (part) out.push({ text: part, bold: i % 2 === 1 });
  });
  return out;
}

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const isRule = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", inline: parseInline(para.join(" ")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      flush();
    } else if (line.includes("|") && i + 1 < lines.length && isRule(lines[i + 1]) && line.trim().startsWith("|")) {
      flush();
      const head = cells(line).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]).map(parseInline));
      i--;
      blocks.push({ kind: "table", head, rows });
    } else if (/^\s*(?:[-*•]|\d+[.)])\s+/.test(line)) {
      flush();
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: Inline[][] = [];
      while (i < lines.length && /^\s*(?:[-*•]|\d+[.)])\s+/.test(lines[i])) items.push(parseInline(lines[i++].replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")));
      i--;
      blocks.push({ kind: ordered ? "ol" : "ul", items });
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}
