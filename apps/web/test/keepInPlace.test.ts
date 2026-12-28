import { describe, expect, it } from "vitest";
import { keepInPlace } from "../src/keepInPlace.ts";

type R = { id: string; v?: number };
const r = (...ids: string[]): R[] => ids.map((id) => ({ id }));
const ids = (rows: R[]) => rows.map((t) => t.id).join(" ");

describe("rows kept in place after approving", () => {
  it("puts a kept row the server dropped back after the row it followed", () => {
    expect(ids(keepInPlace(r("a", "c", "d"), r("a", "b", "c", "d"), new Set(["b"]), new Map()))).toBe("a b c d");
  });

  it("keeps a run of approved rows in order, and the first row at the top", () => {
    expect(ids(keepInPlace(r("d"), r("a", "b", "c", "d"), new Set(["a", "b", "c"]), new Map()))).toBe("a b c d");
  });

  it("anchors on the nearest row still listed when a row between went away", () => {
    expect(ids(keepInPlace(r("a", "d"), r("a", "b", "c", "d"), new Set(["c"]), new Map()))).toBe("a c d");
  });

  it("shows the fetched version of a kept row, and drops one that was deleted", () => {
    const out = keepInPlace(r("a", "d"), r("a", "b", "c", "d"), new Set(["b", "c"]), new Map<string, R | null>([["b", { id: "b", v: 2 }], ["c", null]]));
    expect(ids(out)).toBe("a b d");
    expect(out[1].v).toBe(2);
  });

  it("leaves the list alone when nothing kept has left it", () => {
    const server = r("a", "b");
    expect(keepInPlace(server, r("a", "b"), new Set(["a"]), new Map())).toBe(server);
    expect(keepInPlace(server, r("a", "x", "b"), new Set(), new Map())).toBe(server);
  });
});

describe("rows held in place in a sorted list", () => {
  it("keeps an edited row where it was, with what the server now says, though the server moved it", () => {
    const server: R[] = [{ id: "a" }, { id: "c" }, { id: "b", v: 2 }];
    const out = keepInPlace(server, r("a", "b", "c"), new Set(["b"]), new Map(), true);
    expect(ids(out)).toBe("a b c");
    expect(out[1].v).toBe(2);
  });

  it("leaves a kept row that was never shown where the server has it", () => {
    expect(ids(keepInPlace(r("a", "b"), r("a"), new Set(["b"]), new Map(), true))).toBe("a b");
  });
});
