import { describe, it, expect } from "vitest";
import { missingRequirementDetails } from "../requirement-missing";

const full = {
  description: "<p>Java</p>",
  location: "Dallas, TX",
  engagement: "W2",
  billRate: 80,
  payRate: 55,
  payRateC2c: null,
  recruiterId: "u1",
};

describe("missingRequirementDetails", () => {
  it("nothing missing on a complete W2 requirement (C2C pay not needed)", () => {
    expect(missingRequirementDetails(full)).toEqual([]);
  });
  it("Both needs both pay rates; an empty editor JD counts as missing", () => {
    const m = missingRequirementDetails({
      ...full,
      engagement: "BOTH",
      description: "<p></p>",
    });
    expect(m.map((x) => x.label)).toEqual([
      "Job description",
      "Pay rate (C2C)",
    ]);
  });
  it("no engagement: both pay rates and the engagement are missing", () => {
    const m = missingRequirementDetails({
      ...full,
      engagement: null,
      payRate: null,
    });
    expect(m.map((x) => x.field)).toEqual([
      "engagement",
      "payRate",
      "payRateC2c",
    ]);
  });
});
