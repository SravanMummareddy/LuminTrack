import { describe, it, expect } from "vitest";
import {
  requirementSchema,
  requirementEditSchema,
  payRatesFor,
} from "@/lib/validation/requirement";

// A complete, valid create payload (job + every required field satisfied by a
// value). Individual tests knock one field out to prove the required-or-N/A rule.
const full = {
  jobId: "job1",
  location: "Remote (US)",
  engagement: "BOTH",
  vendorRecruiterName: "Priya Nair",
  teamLead: "Sriman Udugula",
  recruiterId: "rec1",
  billRate: "82",
  payRate: "68",
  payRateC2c: "74",
};

describe("requirementSchema — required fields", () => {
  it("accepts a fully-filled requirement", () => {
    expect(requirementSchema.safeParse(full).success).toBe(true);
  });

  it("requires a job", () => {
    expect(requirementSchema.safeParse({ ...full, jobId: "" }).success).toBe(false);
  });

  // Phase 1: everything but the job is optional.
  it("accepts a requirement with only a job", () => {
    expect(
      requirementSchema.safeParse({
        jobId: "job1", location: "", engagement: "", vendorRecruiterName: "",
        teamLead: "", recruiterId: "", billRate: "", payRate: "", payRateC2c: "",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown engagement, accepts BOTH", () => {
    expect(requirementSchema.safeParse({ ...full, engagement: "FTE" }).success).toBe(false);
    expect(requirementSchema.safeParse({ ...full, engagement: "BOTH" }).success).toBe(true);
  });
});

describe("requirementSchema — rates", () => {
  it("no longer asks for a client rate", () => {
    expect(requirementSchema.safeParse(full).success).toBe(true);
  });

  it("payRatesFor maps engagement to the pay rates in play", () => {
    expect(payRatesFor("W2")).toEqual({ needsW2: true, needsC2c: false });
    expect(payRatesFor("C2C")).toEqual({ needsW2: false, needsC2c: true });
    expect(payRatesFor("BOTH")).toEqual({ needsW2: true, needsC2c: true });
    expect(payRatesFor(null)).toEqual({ needsW2: true, needsC2c: true });
  });

  it("rejects a negative rate even with a value", () => {
    expect(requirementSchema.safeParse({ ...full, billRate: "-5" }).success).toBe(
      false,
    );
  });
});

describe("requirementEditSchema — same rules, no jobId", () => {
  it("accepts the base fields without a job", () => {
    const { jobId: _jobId, ...noJob } = full;
    expect(requirementEditSchema.safeParse(noJob).success).toBe(true);
  });

  it("allows blank rates", () => {
    const { jobId: _jobId, ...noJob } = full;
    expect(requirementEditSchema.safeParse({ ...noJob, payRate: "" }).success).toBe(true);
  });
});
