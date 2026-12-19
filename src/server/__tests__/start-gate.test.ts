import { describe, it, expect, vi } from "vitest";

vi.mock("@/server/db", () => ({ prisma: {} }));

import { startGate } from "@/server/job-write";

const d = new Date("2027-01-12");

describe("startGate (Filled close-gate, PF-7)", () => {
  it("only gates Filled", () => {
    expect(startGate("CLOSED", null, false)).toBeNull();
    expect(startGate("OPEN", null, true)).toBeNull();
  });
  it("Filled always needs a start date", () => {
    expect(startGate("FILLED", null, false, true)).toMatch(/start date/);
  });
  it("an estimated date is refused without an accepted offer", () => {
    expect(startGate("FILLED", d, true)).toMatch(/confirmed/);
  });
  it("an estimated date is enough once someone accepted an offer", () => {
    expect(startGate("FILLED", d, true, true)).toBeNull();
  });
  it("a confirmed date always passes", () => {
    expect(startGate("FILLED", d, false)).toBeNull();
  });
});
