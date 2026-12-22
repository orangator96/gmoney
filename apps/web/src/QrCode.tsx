import { useMemo } from "react";
import { GLEN_BOX, QUIET, inviteQr } from "./qrCode.ts";

/** An invite link as a QR code with Glen holding an invitation in the middle. Dark on white in dark mode too. */
export function QrCode({ link }: { link: string }) {
  const qr = useMemo(() => inviteQr(link), [link]);
  const path = useMemo(() => {
    let d = "";
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.dark(x, y)) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    return d;
  }, [qr]);
  const side = qr.size + 2 * QUIET;
  return (
    <svg className="qr" viewBox={`0 0 ${side} ${side}`} role="img" aria-label="QR code for this invite link, with Glen in the middle, holding an invitation">
      <rect width={side} height={side} fill="#ffffff" />
      <path d={path} fill="#163a2f" shapeRendering="crispEdges" />
      <svg x={qr.glen.x + QUIET} y={qr.glen.y + QUIET} width={qr.glen.width} height={qr.glen.height} viewBox={GLEN_BOX}>
        <image href="/glen-invite.svg" width="300" height="380" />
      </svg>
    </svg>
  );
}
