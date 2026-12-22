import { describe, expect, it } from "vitest";
import { classify, isPrivateAddress } from "../src/index.ts";

const dns = (map: Record<string, string[]>) => async (h: string) => {
  if (!map[h]) throw new Error("nxdomain");
  return map[h];
};

describe("classify", () => {
  it("treats local and private addresses as on your network", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.5", "172.31.255.1", "192.168.1.9", "100.64.0.1", "100.127.1.1", "169.254.1.1", "::1", "fd12::1", "fe80::1", "::ffff:192.168.0.2"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
      expect(await classify(`http://[${ip}]:11434/v1`, dns({})).catch(() => "x")).not.toBe("x");
    }
    expect(await classify("http://192.168.1.50:11434/v1")).toBe("network");
    expect(await classify("http://[::1]:11434")).toBe("network");
  });

  it("treats everything else as cloud", async () => {
    for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "11.0.0.1", "2001:db8::1"]) expect(isPrivateAddress(ip), ip).toBe(false);
    expect(await classify("https://api.openai.com/v1", dns({ "api.openai.com": ["104.18.1.1"] }))).toBe("cloud");
  });

  it("decides names by what they resolve to, never by how they look", async () => {
    const lookup = dns({ localhost: ["127.0.0.1", "::1"], ollama: ["172.18.0.2"], "evil.localhost.example.com": ["1.2.3.4"], mixed: ["10.0.0.1", "8.8.8.8"], tricky: ["8.8.8.8"] });
    expect(await classify("http://localhost:11434/v1", lookup)).toBe("network");
    expect(await classify("http://ollama:11434", lookup)).toBe("network");
    expect(await classify("https://evil.localhost.example.com", lookup)).toBe("cloud");
    expect(await classify("http://mixed", lookup)).toBe("cloud");
    expect(await classify("http://tricky", lookup)).toBe("cloud");
    expect(await classify("http://nowhere", lookup)).toBe("cloud");
    expect(await classify("not a url", lookup)).toBe("cloud");
  });
});
