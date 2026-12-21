import { describe, it, expect } from "vitest";
import { phoneKey, samePhone } from "@/lib/phone";

describe("samePhone", () => {
  it("ignores formatting, country code and extension", () => {
    for (const p of ["(555) 010-2233", "555.010.2233", "+1-555-010-2233", "1 555 010 2233", "555) 010-2233", "5550102233 ext 14"])
      expect(samePhone("5550102233", p), p).toBe(true);
  });
  it("different or unusable numbers don't match", () => {
    expect(samePhone("5550102233", "5550102234")).toBe(false);
    expect(samePhone("N/A", "tbd")).toBe(false);
    expect(samePhone("", "")).toBe(false);
    expect(phoneKey("N/A")).toBe("");
  });
});
