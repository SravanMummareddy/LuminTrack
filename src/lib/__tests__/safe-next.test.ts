import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-next";

describe("safeNext", () => {
  it("keeps same-origin paths with their query", () => {
    expect(safeNext("/vendor-portal/abc?tab=subs")).toBe("/vendor-portal/abc?tab=subs");
  });
  it.each([undefined, null, "", "https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/login", "/login?next=/x"])(
    "falls back to / for %s",
    (v) => expect(safeNext(v)).toBe("/"),
  );
});
