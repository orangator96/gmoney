import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The socket's address, which tests otherwise don't have: taken from a test-only header.
vi.mock("@hono/node-server/conninfo", () => ({
  getConnInfo: (c: any) => ({ remote: { address: c.req.header("x-test-socket") } }),
}));
import { fromOwnNetwork, setGatewayForTests } from "../src/auth/origin.ts";
import { Hono } from "hono";

const app = new Hono().get("/", (c) => c.json({ home: fromOwnNetwork(c) }));
const home = async (headers: Record<string, string>) => (await (await app.request("http://x/", { headers })).json()).home as boolean;

const saved = process.env.GMONEY_TRUST_PROXY;
beforeEach(() => {
  delete process.env.GMONEY_TRUST_PROXY;
  setGatewayForTests(["172.17.0.1", "fd00:0:0:1:0:0:0:1".split(":").map((g) => parseInt(g, 16).toString(16)).join(":")]);
});
afterEach(() => {
  saved === undefined ? delete process.env.GMONEY_TRUST_PROXY : (process.env.GMONEY_TRUST_PROXY = saved);
  setGatewayForTests(undefined);
});

describe("fromOwnNetwork, from the socket's address", () => {
  it("a direct visit from the LAN, a tailnet or this machine is home", async () => {
    expect(await home({ "x-test-socket": "192.168.1.20", host: "192.168.1.5:3000", origin: "http://192.168.1.5:3000" })).toBe(true);
    expect(await home({ "x-test-socket": "::ffff:100.101.1.2", host: "nas.tail1234.ts.net:3000" })).toBe(true);
    expect(await home({ "x-test-socket": "::1", host: "localhost:3000" })).toBe(true);
  });

  it("the container's default gateway (which can stand for every outside client) is not", async () => {
    expect(await home({ "x-test-socket": "172.17.0.1", host: "192.168.1.5:3000" })).toBe(false);
    expect(await home({ "x-test-socket": "::ffff:172.17.0.1", host: "192.168.1.5:3000" })).toBe(false);
    expect(await home({ "x-test-socket": "fd00:0:0:1::1", host: "192.168.1.5:3000" })).toBe(false);
    expect(await home({ "x-test-socket": "fd00:0:0:1::2", host: "192.168.1.5:3000" })).toBe(true);
  });

  it("a request that came through a proxy or tunnel is not, unless the proxy is trusted", async () => {
    for (const h of ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "via", "x-forwarded-host"])
      expect(await home({ "x-test-socket": "127.0.0.1", host: "homeserver:3000", [h]: "something" }), h).toBe(false);
  });

  it("a public address named anywhere, or a public socket, is not", async () => {
    expect(await home({ "x-test-socket": "192.168.1.20", host: "money.example.com", origin: "http://homeserver" })).toBe(false);
    expect(await home({ "x-test-socket": "203.0.113.9", host: "192.168.1.5:3000", origin: "http://192.168.1.5:3000" })).toBe(false);
    expect(await home({ "x-test-socket": "2001:db8::5", host: "192.168.1.5:3000" })).toBe(false);
  });
});
