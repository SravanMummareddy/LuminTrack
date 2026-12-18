import { z } from "zod";
import { optionalNonNegativeNumber, emptyToUndefined } from "./common";
import { payRatesFor } from "./requirement";

// PF-5 bench quick submit: one save creates the requirement (job + VPR) and the
// submission. Job fields (title/client/vendor/location) are parsed by jobSchema;
// this covers the rest.
const eng = <const T extends readonly [string, ...string[]]>(vals: T) =>
  z.preprocess(emptyToUndefined, z.enum(vals).optional());

export const quickSubmitSchema = z
  .object({
    candidateId: z.string().min(1, "Missing candidate."),
    submittedOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date submitted."),
    /** What the requirement accepts. */
    engagement: eng(["W2", "C2C", "BOTH"] as const),
    /** How this candidate is submitted — needed only when the job takes both. */
    submitAs: eng(["W2", "C2C"] as const),
    billRate: optionalNonNegativeNumber,
    payRate: optionalNonNegativeNumber,
    payRateC2c: optionalNonNegativeNumber,
    candidateResumeId: z.preprocess(emptyToUndefined, z.string().optional()),
    overrideReason: z.string().trim().default(""),
  })
  .superRefine((v, ctx) => {
    if (new Date(`${v.submittedOn}T00:00:00Z`).getTime() > Date.now())
      ctx.addIssue({
        code: "custom",
        path: ["submittedOn"],
        message: "Date can't be in the future.",
      });
    if (v.engagement === "BOTH" && !v.submitAs)
      ctx.addIssue({
        code: "custom",
        path: ["submitAs"],
        message: "Pick W2 or C2C for this candidate.",
      });
  });

export type QuickSubmitInput = z.infer<typeof quickSubmitSchema>;

/** The submission's own engagement + pay rate, and the VPR's stored pay rates. */
export function quickSubmitTerms(d: QuickSubmitInput) {
  const { needsW2, needsC2c } = payRatesFor(d.engagement);
  const vprPayRate = needsW2 ? (d.payRate ?? null) : null;
  const vprPayRateC2c = needsC2c ? (d.payRateC2c ?? null) : null;
  const subEngagement =
    d.engagement === "BOTH" ? d.submitAs! : (d.engagement ?? null);
  const subPayRate =
    subEngagement === "W2"
      ? vprPayRate
      : subEngagement === "C2C"
        ? vprPayRateC2c
        : null;
  return { vprPayRate, vprPayRateC2c, subEngagement, subPayRate };
}

/** Stored timestamp: today → now; an earlier day → noon UTC (shows the same day in US time). */
export function submittedAtFrom(iso: string, now = new Date()): Date {
  return iso === now.toISOString().slice(0, 10)
    ? now
    : new Date(`${iso}T12:00:00Z`);
}
