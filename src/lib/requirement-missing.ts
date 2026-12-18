import { payRatesFor } from "@/lib/validation/requirement";
import { richTextToPlain } from "@/lib/rich-text";

/** Field ids on the edit form, so each missing item can jump to its field. */
export type MissingDetail = { label: string; field: string };

/** What a requirement still lacks (phase 3 strip + list filter). Source is left
 *  out on purpose — "Not set" is an allowed answer. */
export function missingRequirementDetails(r: {
  description: string | null;
  location: string | null;
  engagement: string | null;
  billRate: unknown;
  payRate: unknown;
  payRateC2c: unknown;
  recruiterId: string | null;
}): MissingDetail[] {
  const out: MissingDetail[] = [];
  if (!richTextToPlain(r.description).trim())
    out.push({ label: "Job description", field: "description" });
  if (!r.location?.trim()) out.push({ label: "Location", field: "location" });
  if (!r.engagement) out.push({ label: "Engagement", field: "engagement" });
  if (r.billRate == null) out.push({ label: "Bill rate", field: "billRate" });
  const { needsW2, needsC2c } = payRatesFor(r.engagement);
  if (needsW2 && r.payRate == null)
    out.push({ label: "Pay rate (W2)", field: "payRate" });
  if (needsC2c && r.payRateC2c == null)
    out.push({ label: "Pay rate (C2C)", field: "payRateC2c" });
  if (!r.recruiterId) out.push({ label: "Recruiter", field: "recruiterId" });
  return out;
}
