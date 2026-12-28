import { describe, expect, it } from "vitest";
import { hourlyRun } from "../src/schedule.ts";

describe("the hourly run", () => {
  const run = async (o: { autoSync: boolean; hour: number }) => {
    const order: string[] = [];
    await hourlyRun({
      syncHour: 6, autoSync: o.autoSync, now: new Date(2026, 2, 10, o.hour),
      // A backup that takes a moment: the sync must still wait for it.
      backup: async () => { await new Promise((r) => setTimeout(r, 5)); order.push("backup"); },
      sync: async () => (order.push("sync"), []),
      fill: async () => void order.push("fill"),
    });
    return order;
  };

  it("backs up before it syncs, also with syncing off, and does nothing before the hour", async () => {
    expect(await run({ autoSync: true, hour: 7 })).toEqual(["backup", "sync", "fill"]);
    expect(await run({ autoSync: false, hour: 7 })).toEqual(["backup", "fill"]);
    expect(await run({ autoSync: true, hour: 5 })).toEqual([]);
  });
});
