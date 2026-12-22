// Prints which modules of an invite's QR code Glen covers: the ones his outline touches, with glen-invite.svg drawn 19
// modules tall. Paste the rows into apps/web/src/qrCode.ts after changing the drawing. Run from the repo root with a
// Node that has Playwright: node scripts/brand/qr-glen-mask.cjs
const { readFileSync } = require("node:fs");
const { chromium } = require("playwright");

const TALL = 19;
const PER_MODULE = 20;
/** The part of the drawing with Glen in it (`GLEN_BOX` in apps/web/src/qrCode.ts). */
const BOX = "18 58 250 314";

(async () => {
  const svg = readFileSync("apps/web/public/glen-invite.svg", "utf8");
  const [, , width, height] = BOX.split(" ").map(Number);
  // A QR code is always an odd number of modules wide, so centred Glen falls on the same part of a module at every size.
  const drawn = (TALL * width) / height;
  const left = (49 - drawn) / 2;
  const first = Math.floor(left);
  const wide = Math.ceil(left + drawn) - first;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const rows = await page.evaluate(
    async ([src, TALL, PER, wide, drawn, inset]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = wide * PER;
      canvas.height = TALL * PER;
      const c = canvas.getContext("2d");
      c.drawImage(img, inset * PER, 0, drawn * PER, TALL * PER);
      const data = c.getImageData(0, 0, canvas.width, canvas.height).data;
      const out = [];
      for (let y = 0; y < TALL; y++) {
        let row = "";
        for (let x = 0; x < wide; x++) {
          let hit = false;
          for (let j = 0; j < PER && !hit; j++) for (let i = 0; i < PER && !hit; i++) hit = data[((y * PER + j) * canvas.width + x * PER + i) * 4 + 3] > 40;
          row += hit ? "#" : ".";
        }
        out.push(row);
      }
      return out;
    },
    [`data:image/svg+xml;base64,${Buffer.from(svg.replace(/viewBox="[^"]+"/, `viewBox="${BOX}" width="${width}" height="${height}"`)).toString("base64")}`, TALL, PER_MODULE, wide, drawn, left - first],
  );
  console.log(rows.map((r) => `  "${r}",`).join("\n"));
  const covered = rows.join("").split("#").length - 1;
  console.log(`// ${covered} of ${49 * 49} modules, ${((100 * covered) / 49 / 49).toFixed(1)}%; drawn ${drawn.toFixed(3)} modules wide`);
  await browser.close();
})();
