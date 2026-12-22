import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { FetchLike } from "./adapters/types.ts";
import { isPrivateAddress, type Lookup } from "./location.ts";

const systemResolve: Lookup = (host) =>
  new Promise((resolve, reject) => dnsLookup(host, { all: true }, (err, addrs) => (err ? reject(err) : resolve(addrs.map((a) => a.address)))));

/**
 * A fetch for providers classified "network": it connects only to addresses resolved and checked at connect time
 * (every one must be private or loopback), so a name that changes its answer after classification (DNS rebinding)
 * can't reach a public host. Redirects are never followed; the 3xx comes back as the response.
 */
export function pinnedFetch(resolve: Lookup = systemResolve): FetchLike {
  const checkedLookup = (host: string, options: any, cb: (...a: any[]) => void) => {
    const all = typeof options === "object" && options?.all;
    resolve(host).then(
      (addrs) => {
        const bad = addrs.find((a) => !isPrivateAddress(a));
        if (!addrs.length || bad) return cb(new Error(`${host} resolves outside your network (${bad ?? "no address"}); refusing to connect.`));
        const family = (a: string) => (a.includes(":") ? 6 : 4);
        if (all) cb(null, addrs.map((address) => ({ address, family: family(address) })));
        else cb(null, addrs[0], family(addrs[0]));
      },
      (err) => cb(err),
    );
  };
  return (url, init = {}) =>
    new Promise((resolveFetch, reject) => {
      const u = new URL(url);
      const mod = u.protocol === "https:" ? https : http;
      const headers: Record<string, string> = {};
      new Headers(init.headers as any).forEach((v, k) => (headers[k] = v));
      const body = init.body == null ? undefined : typeof init.body === "string" ? init.body : String(init.body);
      if (body != null) headers["content-length"] = String(Buffer.byteLength(body));
      const req = mod.request(u, { method: init.method ?? "GET", headers, lookup: checkedLookup as any, signal: init.signal ?? undefined }, (res) => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v != null) h.set(k, Array.isArray(v) ? v.join(", ") : v);
        const nullBody = [101, 204, 205, 304].includes(res.statusCode ?? 0);
        resolveFetch(new Response(nullBody ? null : (Readable.toWeb(res) as any), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
      });
      req.on("error", reject);
      req.end(body);
    });
}
