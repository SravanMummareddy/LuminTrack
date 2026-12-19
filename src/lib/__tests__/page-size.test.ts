import { describe, expect, it } from "vitest";
import { PAGE_SIZE, parsePageSize } from "@/lib/filters";

describe("parsePageSize", () => {
  it("accepts the offered sizes", () => {
    expect([25, 50, 100, "50"].map(parsePageSize)).toEqual([25, 50, 100, 50]);
  });
  it.each([undefined, "", "10", "1000", "abc", -25])("falls back to the default for %s", (v) =>
    expect(parsePageSize(v)).toBe(PAGE_SIZE),
  );
});
