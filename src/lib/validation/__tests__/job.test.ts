import { describe, it, expect } from "vitest";
import { jobSchema } from "../job";

// Phase 1 (requirement merge): only title, client and vendor are required.
describe("jobSchema — minimal required fields", () => {
  const minimal = { title: "Java Dev", clientId: "c1", vendorId: "v1", status: "OPEN" };

  it("accepts just title + client + vendor, everything else blank", () => {
    const r = jobSchema.safeParse({
      ...minimal,
      sourceType: "", location: "", description: "", receivedAt: "",
      workMode: "", priority: "", discipline: "", skills: "",
      targetCloseDate: "", workAuthRequirement: "",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.sourceType).toBeUndefined();
      expect(r.data.receivedAt).toBeInstanceOf(Date); // defaults to now
    }
  });

  it("still requires title, client and vendor", () => {
    const r = jobSchema.safeParse({ status: "OPEN", title: "", clientId: "", vendorId: "" });
    expect(r.success).toBe(false);
    if (!r.success) {
      const paths = r.error.issues.map((i) => i.path[0]);
      expect(paths).toEqual(expect.arrayContaining(["title", "clientId", "vendorId"]));
    }
  });

  it("a picked source still needs its detail", () => {
    const r = jobSchema.safeParse({ ...minimal, sourceType: "REFERRAL", referrerId: "" });
    expect(r.success).toBe(false);
  });

  it("an edit can post back a stored NOT_SET / DIRECT source", () => {
    expect(jobSchema.safeParse({ ...minimal, sourceType: "NOT_SET" }).success).toBe(true);
    expect(jobSchema.safeParse({ ...minimal, sourceType: "DIRECT" }).success).toBe(true);
  });
});
