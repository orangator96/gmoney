// Which kind of address the browser used. Plain HTTP on the user's own network (a home LAN, or Tailscale, which
// already encrypts traffic between devices) is fine for a password; only a public address needs HTTPS first.
// A copy of apps/server/src/auth/network.ts (the server applies the same rule): change both together.

export type AddressKind = "local" | "private" | "public";

const v4 = (h: string) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m ? m.slice(1).map(Number) : undefined;
};

/** `local` = this computer, `private` = a home network or tailnet, `public` = anything else. Takes a bare hostname. */
export function addressKind(hostname: string): AddressKind {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return "public";
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1") return "local";
  const n = v4(h);
  if (n) {
    const [a, b] = n as [number, number];
    if (a === 127) return "local";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
    if (a === 100 && b >= 64 && b <= 127) return "private"; // 100.64.0.0/10: Tailscale (carrier-grade NAT range)
    if (a === 169 && b === 254) return "private"; // link-local
    return "public";
  }
  if (h.includes(":")) {
    // IPv6: unique local fc00::/7 (Tailscale's fd7a:115c:a1e0::/48 is inside it) and link-local fe80::/10.
    if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return "private";
    return "public";
  }
  // A single-label name (a NAS, a Tailscale MagicDNS short name) or a name only home networks use.
  if (!h.includes(".")) return "private";
  if (/\.(ts\.net|local|lan|home|internal|home\.arpa|localdomain)$/.test(h)) return "private";
  return "public";
}
