import { describe, it, expect } from "vitest";
import { clockToInstant, instantToClock } from "@/lib/zone-time";
import { formatDateInZone } from "@/lib/format";

describe("zone time", () => {
  it.each([
    ["2026-12-15T14:00", "America/New_York", "2026-12-15T19:00:00.000Z"],
    ["2026-07-15T14:00", "America/New_York", "2026-07-15T18:00:00.000Z"],
    ["2026-12-15T14:00", "Asia/Kolkata", "2026-12-15T08:30:00.000Z"],
    ["2026-12-31T20:00", "America/Los_Angeles", "2027-01-01T04:00:00.000Z"],
    // Morning of the spring change, and the evening before it.
    ["2026-03-08T09:00", "America/New_York", "2026-03-08T13:00:00.000Z"],
    ["2026-03-07T21:00", "America/New_York", "2026-03-08T02:00:00.000Z"],
    ["2026-11-01T00:00", "America/New_York", "2026-11-01T04:00:00.000Z"],
  ])("%s in %s", (clock, tz, iso) => {
    expect(clockToInstant(clock, tz).toISOString()).toBe(iso);
    expect(instantToClock(iso, tz)).toBe(clock);
  });

  it("an evening interview keeps its own calendar day", () => {
    expect(formatDateInZone("2026-12-23T01:00:00Z", "America/New_York")).toBe("Dec 22, 2026");
  });
});
