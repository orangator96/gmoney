import { describe, expect, it } from "vitest";
import { ProviderStore, Users } from "@gmoney/core";
import { historyAllowance } from "../src/eval-consent.ts";

const lookup = async (h: string) => (h === "home.lan" ? ["192.168.1.5"] : ["8.8.8.8"]);

describe("a test on your own transactions from the command line", () => {
  const users = Users.memory();
  users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES ('u', 'u', 't', 't')").run();
  const store = new ProviderStore(users.db);
  const add = (name: string, baseUrl: string) => store.create("u", { name, adapter: "openai", baseUrl, location: "network", models: ["m"] }).id as string;

  it("needs --allow-cloud for a cloud provider, even one saved as on the network", async () => {
    const cloud = add("Cloud", "https://api.example.com/v1");
    await expect(historyAllowance(store, cloud, false, lookup)).rejects.toThrow(/--allow-cloud/);
    const allowed = await historyAllowance(store, cloud, true, lookup);
    expect(allowed).toEqual({ providerId: cloud, epoch: store.get(cloud)!.consent_epoch });
    expect(store.get(cloud)!.location).toBe("cloud");
  });

  it("needs none on your network", async () => {
    expect(await historyAllowance(store, add("Home", "http://home.lan:11434/v1"), false, lookup)).toBeUndefined();
  });
});
