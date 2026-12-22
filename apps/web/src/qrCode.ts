// The QR code of an invite link, drawn here so the link (a key to this server) never goes to an outside service. Glen
// sits in the middle and only the modules his outline touches are left out, so this asks for the most error correction
// (H) and at least version 8, where he costs about half of what can be corrected. test/qrCode.test.ts decodes it.
import qrcode from "qrcode-generator";

/** The part of glen-invite.svg with Glen in it, and how many modules tall he is drawn. */
export const GLEN_BOX = "18 58 250 314";
export const GLEN_TALL = 19;
export const QUIET = 4;
const MIN_VERSION = 8;

/** Which modules Glen's outline touches (# = left out), from scripts/brand/qr-glen-mask.cjs. */
const GLEN_ROWS = [
  "......######.....",
  ".....#########...",
  ".....###########.",
  "....############.",
  "....############.",
  ".....###########.",
  ".....###########.",
  "....##########...",
  "....###########..",
  "....###########..",
  "....###########..",
  "....###########..",
  "....##########...",
  "....#########....",
  "....#########....",
  "...##########....",
  ".########.###....",
  ".########.###....",
  ".....#########...",
];

export interface InviteQr {
  /** Modules along each side, without the quiet border. */
  size: number;
  /** Is this module drawn dark? False where Glen is. */
  dark: (x: number, y: number) => boolean;
  /** Where Glen is drawn, in modules from the code's corner. */
  glen: { x: number; y: number; width: number; height: number };
}

export function inviteQr(text: string): InviteQr {
  const code = build(text);
  const size = code.getModuleCount();
  const [, , w, h] = GLEN_BOX.split(" ").map(Number);
  const width = (GLEN_TALL * w!) / h!;
  const glen = { x: (size - width) / 2, y: (size - GLEN_TALL) / 2, width, height: GLEN_TALL };
  const left = Math.floor(glen.x);
  const covered = (x: number, y: number) => GLEN_ROWS[y - glen.y]?.[x - left] === "#";
  return { size, glen, dark: (x, y) => !covered(x, y) && code.isDark(y, x) };
}

/** The smallest version from 8 up that holds the text. */
function build(text: string) {
  for (let version = MIN_VERSION; ; version++) {
    const code = qrcode(version as Parameters<typeof qrcode>[0], "H");
    code.addData(text);
    try {
      code.make();
      return code;
    } catch (e) {
      // Too long for this version; past 40 the library itself refuses.
      if (version >= 40) throw e;
    }
  }
}
