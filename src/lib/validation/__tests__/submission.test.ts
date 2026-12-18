import { describe, it, expect } from "vitest";
import {
  submissionSchema,
  submissionEditSchema,
  statusChangeSchema,
  termsFromRequirement,
  payRateForEngagement,
} from "@/lib/validation/submission";

// Every commercial term is now required-or-N/A on create; a minimal valid
// submission marks them all N/A. Individual tests knock a flag out or supply a
// real value instead.
const allTermsNa = {
  engagementNa: "1",
  vendorRecruiterNameNa: "1",
  payRateNa: "1",
  billRateNa: "1",
  clientRateNa: "1",
  teamLeadNa: "1",
};

const baseCreate = {
  candidateId: "cand1",
  jobId: "job1",
  submittedById: "user1",
  resumeChoice: "none",
  ...allTermsNa,
};

describe("submissionSchema — identity fields", () => {
  it("accepts a minimal valid submission with no résumé", () => {
    const r = submissionSchema.safeParse(baseCreate);
    expect(r.success).toBe(true);
  });

  it("requires candidate, job, and submitting recruiter", () => {
    for (const field of ["candidateId", "jobId", "submittedById"] as const) {
      const r = submissionSchema.safeParse({ ...baseCreate, [field]: "" });
      expect(r.success, `${field} should be required`).toBe(false);
    }
  });
});

describe("submissionSchema — résumé choice cross-field rules", () => {
  it("'existing' requires a candidateResumeId", () => {
    expect(
      submissionSchema.safeParse({ ...baseCreate, resumeChoice: "existing" })
        .success,
    ).toBe(false);
    expect(
      submissionSchema.safeParse({
        ...baseCreate,
        resumeChoice: "existing",
        candidateResumeId: "res1",
      }).success,
    ).toBe(true);
  });

  it("'existing' requires a candidateResumeId", () => {
    expect(
      submissionSchema.safeParse({
        ...baseCreate,
        resumeChoice: "existing",
      }).success,
    ).toBe(false); // missing candidateResumeId
  });

  it("an unknown resumeChoice falls back to 'none' (never throws)", () => {
    const r = submissionSchema.safeParse({
      ...baseCreate,
      resumeChoice: "garbage",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.resumeChoice).toBe("none");
  });
});

describe("submissionSchema — commercial terms are required-or-N/A", () => {
  const noTerms = {
    candidateId: "cand1",
    jobId: "job1",
    submittedById: "user1",
    resumeChoice: "none",
  };

  it("a submission with no terms and no N/A flags fails", () => {
    expect(submissionSchema.safeParse(noTerms).success).toBe(false);
  });

  it("all-N/A is the minimal valid submission (terms parse to undefined)", () => {
    const r = submissionSchema.safeParse(baseCreate);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.engagement).toBeUndefined();
      expect(r.data.payRate).toBeUndefined();
    }
  });

  it.each([
    ["engagement", "engagementNa"],
    ["vendorRecruiterName", "vendorRecruiterNameNa"],
    ["payRate", "payRateNa"],
    ["billRate", "billRateNa"],
    ["clientRate", "clientRateNa"],
    ["teamLead", "teamLeadNa"],
  ] as const)("%s: blank without its N/A flag fails", (_field, naField) => {
    const r = submissionSchema.safeParse({ ...baseCreate, [naField]: "" });
    expect(r.success).toBe(false);
  });

  it("a real value satisfies a term without its N/A flag", () => {
    const r = submissionSchema.safeParse({
      ...baseCreate,
      engagementNa: "",
      engagement: "C2C",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.engagement).toBe("C2C");
  });

  it("engagement only accepts C2C / W2", () => {
    expect(
      submissionSchema.safeParse({ ...baseCreate, engagement: "C2C" }).success,
    ).toBe(true);
    expect(
      submissionSchema.safeParse({ ...baseCreate, engagement: "1099" }).success,
    ).toBe(false);
    // PF-3: "Both" is VPR-only — a submission is the candidate's actual one.
    expect(
      submissionSchema.safeParse({ ...baseCreate, engagement: "BOTH" }).success,
    ).toBe(false);
  });

  it("prefill from a requirement picks the matching pay rate (PF-3/PF-4)", () => {
    const vpr = { payRate: "50", payRateC2c: "60" };
    expect(termsFromRequirement({ ...vpr, engagement: "BOTH" })).toEqual({
      engagement: "", engagementNa: false, payRate: "", payRateNa: false,
    });
    expect(termsFromRequirement({ ...vpr, engagement: "W2" })).toEqual({
      engagement: "W2", engagementNa: false, payRate: "50", payRateNa: false,
    });
    expect(termsFromRequirement({ ...vpr, engagement: "C2C" })).toEqual({
      engagement: "C2C", engagementNa: false, payRate: "60", payRateNa: false,
    });
    // A pending (blank) VPR pay rate carries over as N/A.
    expect(termsFromRequirement({ engagement: "C2C", payRate: "", payRateC2c: "" })).toEqual({
      engagement: "C2C", engagementNa: false, payRate: "", payRateNa: true,
    });
    expect(payRateForEngagement("C2C", vpr)).toBe("60");
    expect(payRateForEngagement("W2", vpr)).toBe("50");
  });

  it("rejects negative pay/bill rates and coerces numeric strings", () => {
    expect(
      submissionSchema.safeParse({ ...baseCreate, payRate: "-5" }).success,
    ).toBe(false);
    const ok = submissionSchema.safeParse({ ...baseCreate, billRate: "85" });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.billRate).toBe(85);
  });

  it("rejects a non-numeric rate", () => {
    expect(
      submissionSchema.safeParse({ ...baseCreate, payRate: "abc" }).success,
    ).toBe(false);
  });
});

describe("statusChangeSchema", () => {
  it("accepts every SubmissionStatus including the newer BACKED_OUT", () => {
    for (const status of ["JOINED", "BACKED_OUT", "OFFER_ACCEPTED"]) {
      expect(
        statusChangeSchema.safeParse({ id: "s1", status }).success,
        `${status} should be accepted`,
      ).toBe(true);
    }
  });

  it("rejects an unknown status", () => {
    expect(
      statusChangeSchema.safeParse({ id: "s1", status: "WITHDRAWN" }).success,
    ).toBe(false);
  });

  it("requires an id", () => {
    expect(
      statusChangeSchema.safeParse({ id: "", status: "JOINED" }).success,
    ).toBe(false);
  });
});

describe("submissionEditSchema", () => {
  it("requires a parseable submittedAt date", () => {
    expect(
      submissionEditSchema.safeParse({ resumeChoice: "none", submittedAt: "" })
        .success,
    ).toBe(false);
    expect(
      submissionEditSchema.safeParse({
        resumeChoice: "none",
        submittedAt: "2026-06-01T10:00",
      }).success,
    ).toBe(true);
  });

  it("leaves submittedById optional (absent = unchanged)", () => {
    const r = submissionEditSchema.safeParse({
      resumeChoice: "none",
      submittedAt: "2026-06-01T10:00",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.submittedById).toBeUndefined();
  });
});
