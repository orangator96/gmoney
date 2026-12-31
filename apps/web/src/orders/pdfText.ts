// The text of a receipt saved or printed as a PDF, one line per row of the page, so the receipt readers take it like a
// copy. It is read here in the browser: the file is never sent to the server, since it holds the member and card numbers.

export interface PdfPiece {
  str: string;
  /** The last two are where it starts, measured from the page's bottom left */
  transform: number[];
  width: number;
  height: number;
}
type Pdfjs = Pick<typeof import("pdfjs-dist"), "getDocument">;

/** A receipt is a page or two; anything far longer isn't one. */
const MAX_PAGES = 10;
const MAX_BYTES = 10 * 1024 * 1024;

/** A page's pieces as lines: those at about one height make a line, read left to right. */
export function pdfLines(pieces: PdfPiece[]): string {
  const rows: { y: number; pieces: PdfPiece[] }[] = [];
  for (const p of [...pieces].filter((p) => p.str.trim()).sort((a, b) => b.transform[5] - a.transform[5])) {
    const row = rows.at(-1);
    if (row && row.y - p.transform[5] <= p.height * 0.5) row.pieces.push(p);
    else rows.push({ y: p.transform[5], pieces: [p] });
  }
  return rows
    .map((row) => {
      let line = "";
      let end = 0;
      for (const p of row.pieces.sort((a, b) => a.transform[4] - b.transform[4])) {
        // A word may come in several pieces that touch; a gap is a space.
        line += (line && p.transform[4] - end > p.height * 0.15 ? " " : "") + p.str;
        end = p.transform[4] + p.width;
      }
      return line.trim();
    })
    .join("\n");
}

/** The library is large, so it is fetched only when a PDF is first opened. */
async function loadPdfjs(): Promise<Pdfjs> {
  // The "legacy" build is the one that also runs on browsers a few years old.
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

export async function pdfText(file: Blob, load: () => Promise<Pdfjs> = loadPdfjs): Promise<string> {
  if (file.size > MAX_BYTES) throw new Error("That PDF is too large to be a receipt.");
  const pdfjs = await load();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      pages.push(pdfLines(content.items.filter((i) => "str" in i) as PdfPiece[]));
    }
    return pages.join("\n");
  } catch {
    throw new Error("Couldn't read this PDF.");
  } finally {
    await task.destroy();
  }
}
