import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { notices } from "../scripts/notices.ts";

describe("third-party notices in the image", () => {
  it("holds the license text of what is bundled, and of what is copied into the source", () => {
    const text = notices(join(import.meta.dirname, ".."));
    for (const name of ["## hono ", "## react ", "## react-dom ", "## zod ", "## shadcn/ui", "## Lucide"]) expect(text).toContain(name);
    expect(text).toContain("Permission is hereby granted");
    expect(text).not.toContain("## @gmoney/");
  });
});
