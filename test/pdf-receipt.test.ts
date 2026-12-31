import { describe, expect, it } from "vitest";
import * as pdfjs from "../apps/web/node_modules/pdfjs-dist/legacy/build/pdf.mjs";
import { readCostcoPage, type CostcoCopy } from "../apps/web/src/orders/costcoPage.ts";
import { pdfLines, pdfText } from "../apps/web/src/orders/pdfText.ts";

// A made-up receipt as a PDF, each line drawn in columns as a printed web page draws them.

const RECEIPT = [
  ["MADE UP WAREHOUSE #0000"],
  ["E", "1000001 OLIVE OIL", "15.99 N"],
  ["", "300001 / 1000001", "3.00-"],
  ["2 @ 4.99"],
  ["E", "1000002 SPARKLING WATER", "9.98 N"],
  ["", "SUBTOTAL", "22.97"],
  ["", "TAX", "0.00"],
  ["****", "TOTAL", "22.97"],
  ["VISA", "", "22.97"],
  ["CHANGE", "", "0"],
  ["12/20/202613:05 1234567890"],
  ["Whse: 1 Trm: 22 Trn: 333"],
];

function pdf(rows: string[][]): Blob {
  const text = rows.flatMap((cells, row) => cells.map((cell, col) => (cell ? `BT /F1 10 Tf ${[20, 60, 260][col]} ${700 - row * 14} Td (${cell}) Tj ET` : ""))).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((body, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([out], { type: "application/pdf" });
}

describe("a receipt PDF", () => {
  it("is read row by row, like a pasted copy", async () => {
    const copy = readCostcoPage("", await pdfText(pdf(RECEIPT), async () => pdfjs)) as CostcoCopy;
    expect(copy).toMatchObject({ date: "2026-12-20", total: 2297, cardTotal: 2297 });
    expect(copy.items.map((i) => [i.product, i.quantity, i.price])).toEqual([["1000001", 1, 1299], ["1000002", 2, 998]]);
  });

  it("joins pieces that touch, spaces those apart, and keeps rows apart", () => {
    const piece = (str: string, x: number, y: number, width: number) => ({ str, transform: [10, 0, 0, 10, x, y], width, height: 10 });
    expect(pdfLines([piece("9.98 N", 100, 49.2, 30), piece("1000002 WAT", 10, 50, 66), piece("ER", 76, 50, 12), piece("TAX", 10, 36, 18)])).toBe("1000002 WATER 9.98 N\nTAX");
  });

  it("says when the file isn't a PDF", async () => {
    await expect(pdfText(new Blob(["not one"]), async () => pdfjs)).rejects.toThrow("Couldn't read this PDF.");
  });
});
