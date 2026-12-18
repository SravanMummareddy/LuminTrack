import { z } from "zod";
import type { RefinementCtx } from "zod";
import {
  optionalText,
  optionalNonNegativeNumber,
  emptyToUndefined,
} from "./common";

// Forms-discipline (Wave 3, mirroring the Job form #86): most fields are
// required, and a few carry an explicit "N-A / Not disclosed / pending" escape —
// the form posts `<field>__na="1"` when marked unknown, which satisfies the
// requirement while storing null. `enumRequired` + `naFlag` build those rules.
const enumRequired = <T extends readonly [string, ...string[]]>(
  values: T,
  message: string,
) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(values, { message }),
  );

const naFlag = z.preprocess((v) => v === "1", z.boolean().default(false));

// Fields shared by the create + edit requirement forms. Company is NOT captured
// here (it derives from the linked candidate's currentCompany). The candidate is
// chosen by the recruiter at submission time, so it stays optional (carried as a
// hidden passthrough on edit — the VPR form no longer picks one).
const requirementBase = {
  candidateId: z.preprocess(emptyToUndefined, z.string().optional()),
  // Marketing recruiter — required, or an explicit "unassigned" N/A.
  recruiterId: z.preprocess(emptyToUndefined, z.string().optional()),
  recruiterIdNa: naFlag,
  location: z.string().trim().min(1, "Enter a location (or Remote)."),
  // PF-4: Bill rate + the pay rate(s) the engagement needs — each a value or an
  // explicit "pending". payRate = W2 pay, payRateC2c = C2C pay. Client rate is no
  // longer asked on the VPR (the column stays for existing rows).
  payRate: optionalNonNegativeNumber,
  payRateNa: naFlag,
  payRateC2c: optionalNonNegativeNumber,
  payRateC2cNa: naFlag,
  billRate: optionalNonNegativeNumber,
  billRateNa: naFlag,
  engagement: enumRequired(["C2C", "W2", "BOTH"] as const, "Select C2C, W2, or Both."),
  vendorRecruiterName: z.string().trim().min(1, "Select who recruited this vendor."),
  jobDuties: optionalText,
  teamLead: z.string().trim().min(1, "Select a team lead."),
  submissionNotes: optionalText,
};

/** Which VPR pay rates an engagement uses (PF-4). Unset → both, so nothing hides. */
export function payRatesFor(engagement: string | null | undefined): {
  needsW2: boolean;
  needsC2c: boolean;
} {
  return { needsW2: engagement !== "C2C", needsC2c: engagement !== "W2" };
}

/** Each required-or-N/A field is satisfied by a value OR its explicit N/A flag. */
function refineRequired(
  val: {
    recruiterId?: string;
    recruiterIdNa: boolean;
    payRate?: number;
    payRateNa: boolean;
    payRateC2c?: number;
    payRateC2cNa: boolean;
    billRate?: number;
    billRateNa: boolean;
    engagement?: "C2C" | "W2" | "BOTH";
  },
  ctx: RefinementCtx,
) {
  if (!val.recruiterId && !val.recruiterIdNa)
    ctx.addIssue({ code: "custom", path: ["recruiterId"], message: "Pick a recruiter, or mark unassigned." });
  if (val.billRate == null && !val.billRateNa)
    ctx.addIssue({ code: "custom", path: ["billRate"], message: "Enter a rate, or mark pending." });
  const { needsW2, needsC2c } = payRatesFor(val.engagement);
  if (needsW2 && val.payRate == null && !val.payRateNa)
    ctx.addIssue({ code: "custom", path: ["payRate"], message: "Enter a rate, or mark pending." });
  if (needsC2c && val.payRateC2c == null && !val.payRateC2cNa)
    ctx.addIssue({ code: "custom", path: ["payRateC2c"], message: "Enter a rate, or mark pending." });
}

/** A new requirement — the job is required and fixed once chosen. */
export const requirementSchema = z
  .object({
    jobId: z.string().min(1, "Select a job."),
    ...requirementBase,
  })
  .superRefine(refineRequired);

/** Editing an OPEN requirement — the job stays fixed. */
export const requirementEditSchema = z
  .object({ ...requirementBase })
  .superRefine(refineRequired);

export type RequirementInput = z.infer<typeof requirementSchema>;
export type RequirementEditInput = z.infer<typeof requirementEditSchema>;
