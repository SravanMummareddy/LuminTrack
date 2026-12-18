import { z } from "zod";
import {
  optionalText,
  optionalNonNegativeNumber,
  emptyToUndefined,
} from "./common";

// Phase 1 (requirement merge, 2026-12-17): every VPR field is optional (blank =
// unknown). The `*Na` flags are still accepted from older posts but unused.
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
  location: optionalText,
  // PF-4: Bill rate + the pay rate(s) the engagement needs — each a value or an
  // explicit "pending". payRate = W2 pay, payRateC2c = C2C pay. Client rate is no
  // longer asked on the VPR (the column stays for existing rows).
  payRate: optionalNonNegativeNumber,
  payRateNa: naFlag,
  payRateC2c: optionalNonNegativeNumber,
  payRateC2cNa: naFlag,
  billRate: optionalNonNegativeNumber,
  billRateNa: naFlag,
  engagement: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(["C2C", "W2", "BOTH"] as const).optional(),
  ),
  vendorRecruiterName: optionalText,
  jobDuties: optionalText,
  teamLead: optionalText,
  submissionNotes: optionalText,
};

/** Which VPR pay rates an engagement uses (PF-4). Unset → both, so nothing hides. */
export function payRatesFor(engagement: string | null | undefined): {
  needsW2: boolean;
  needsC2c: boolean;
} {
  return { needsW2: engagement !== "C2C", needsC2c: engagement !== "W2" };
}

/** A new requirement — the job is required and fixed once chosen. */
export const requirementSchema = z
  .object({
    jobId: z.string().min(1, "Select a job."),
    ...requirementBase,
  })


/** Editing an OPEN requirement — the job stays fixed. */
export const requirementEditSchema = z
  .object({ ...requirementBase })


export type RequirementInput = z.infer<typeof requirementSchema>;
export type RequirementEditInput = z.infer<typeof requirementEditSchema>;
