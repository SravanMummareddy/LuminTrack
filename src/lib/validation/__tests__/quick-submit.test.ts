import { describe, it, expect } from "vitest";
import {
  quickSubmitSchema,
  quickSubmitTerms,
  submittedAtFrom,
} from "../quick-submit";

const base = { candidateId: "c1", submittedOn: "2026-12-01" };

describe("PF-5 quick submit", () => {
  it("Both needs a W2/C2C pick for the candidate", () => {
    expect(
      quickSubmitSchema.safeParse({ ...base, engagement: "BOTH" }).success,
    ).toBe(false);
    expect(
      quickSubmitSchema.safeParse({
        ...base,
        engagement: "BOTH",
        submitAs: "C2C",
      }).success,
    ).toBe(true);
  });

  it("rejects a future date", () => {
    expect(
      quickSubmitSchema.safeParse({ ...base, submittedOn: "2999-01-01" })
        .success,
    ).toBe(false);
  });

  it("Both: VPR keeps both pay rates, submission takes the picked one", () => {
    const d = quickSubmitSchema.parse({
      ...base,
      engagement: "BOTH",
      submitAs: "C2C",
      payRate: "50",
      payRateC2c: "65",
    });
    expect(quickSubmitTerms(d)).toEqual({
      vprPayRate: 50,
      vprPayRateC2c: 65,
      subEngagement: "C2C",
      subPayRate: 65,
    });
  });

  it("W2 only: the C2C pay is dropped", () => {
    const d = quickSubmitSchema.parse({
      ...base,
      engagement: "W2",
      payRate: "50",
      payRateC2c: "65",
    });
    expect(quickSubmitTerms(d)).toEqual({
      vprPayRate: 50,
      vprPayRateC2c: null,
      subEngagement: "W2",
      subPayRate: 50,
    });
  });

  it("today keeps the time; a past day stores noon UTC", () => {
    const now = new Date("2026-12-18T15:30:00Z");
    expect(submittedAtFrom("2026-12-18", now)).toBe(now);
    expect(submittedAtFrom("2026-12-10", now).toISOString()).toBe(
      "2026-12-10T12:00:00.000Z",
    );
  });
});
