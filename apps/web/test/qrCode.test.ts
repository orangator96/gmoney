/** The QR code of an invite link still reads with Glen over its middle. */
import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import { QUIET, inviteQr } from "../src/qrCode.ts";

/** The code as pixels, `scale` to a module, with `glen` as the color of everything his rectangle's touched modules show. */
function pixels(link: string, scale: number, glen: "light" | "dark") {
  const qr = inviteQr(link);
  const side = (qr.size + 2 * QUIET) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const paint = (x: number, y: number) => {
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) data.fill(0, ((y + QUIET) * scale + j) * side * 4 + ((x + QUIET) * scale + i) * 4, ((y + QUIET) * scale + j) * side * 4 + ((x + QUIET) * scale + i) * 4 + 3);
  };
  const inGlen = (x: number, y: number) => x >= qr.glen.x && x + 1 <= qr.glen.x + qr.glen.width && y >= qr.glen.y && y + 1 <= qr.glen.y + qr.glen.height;
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.dark(x, y) || (glen === "dark" && inGlen(x, y))) paint(x, y);
  return { data, side, qr };
}

const read = (link: string, glen: "light" | "dark") => {
  // At least 240px wide, as the app draws it.
  const scale = Math.ceil(240 / (inviteQr(link).size + 2 * QUIET));
  const { data, side } = pixels(link, scale, glen);
  return jsQR(data, side, side)?.data;
};

describe("the invite QR code", () => {
  const links = [
    "https://money.example.ts.net/#join=7K2M-9QXR-4TBN-W8HD",
    "http://192.168.1.10:3000/#join=7K2M-9QXR-4TBN-W8HD",
    `https://a-rather-long-host-name.some-tailnet-name.ts.net:8443/#join=7K2M-9QXR-4TBN-W8HD`,
  ];

  it.each(links)("decodes to %s whether Glen is light or dark over it", (link) => {
    // "dark" is worse than any drawing of him: every module of his whole rectangle, not only under his outline.
    expect(read(link, "light")).toBe(link);
    expect(read(link, "dark")).toBe(link);
  });

  it("is at least version 8", () => {
    expect(inviteQr("x").size).toBe(49);
  });

  it("leaves out only what Glen's outline touches", () => {
    const qr = inviteQr(links[0]!);
    // A corner of his rectangle is outside his outline: those modules are still the code's.
    const x = Math.ceil(qr.glen.x);
    const corner = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => qr.dark(x + i, qr.glen.y + j)));
    expect(corner).toContain(true);
  });
});
