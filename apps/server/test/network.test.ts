import { describe, expect, it } from "vitest";
import { addressKind } from "../src/auth/network.ts";
import { addressKind as webAddressKind } from "../../web/src/network.ts";

const CASES: [string, string][] = [
  ["localhost", "local"],
  ["app.localhost", "local"],
  ["127.0.0.1", "local"],
  ["::1", "local"],
  ["[::1]", "local"],
  ["10.0.0.4", "private"],
  ["172.16.0.1", "private"],
  ["172.31.255.255", "private"],
  ["172.32.0.1", "public"],
  ["192.168.1.20", "private"],
  ["100.64.0.1", "private"],
  ["100.127.255.254", "private"],
  ["100.128.0.1", "public"],
  ["169.254.10.10", "private"],
  ["fd7a:115c:a1e0::1", "private"],
  ["fe80::1", "private"],
  ["2001:db8::1", "public"],
  ["fd::1", "public"],
  ["fe8::1", "public"],
  ["fdab::1", "private"],
  ["homeserver", "private"],
  ["homeserver.tail1234.ts.net", "private"],
  ["nas.local", "private"],
  ["router.lan", "private"],
  ["box.home.arpa", "private"],
  ["money.example.com", "public"],
  ["8.8.8.8", "public"],
  ["ts.net.example.com", "public"],
  ["", "public"],
];

describe("addressKind", () => {
  it.each(CASES)("%s is %s", (host, kind) => {
    expect(addressKind(host)).toBe(kind);
  });
  it("the web app's copy agrees on every case", () => {
    for (const [host] of CASES) expect(webAddressKind(host)).toBe(addressKind(host));
  });
});
