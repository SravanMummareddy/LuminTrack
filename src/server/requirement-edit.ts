import type { EditValues } from "@/lib/edit-merge";
import { getJobForEdit, toJobFormValues } from "@/server/queries/jobs";
import { getVendorRequirement } from "@/server/queries/requirements";

const rateStr = (v: number | null) => (v === null ? "" : String(v));

/** What the Edit requirement form opens with. The save action loads it again to
 *  see what changed in between, so both must come from here. Null when the
 *  requirement is gone or in trash. */
export async function loadRequirementEdit(id: string) {
  const requirement = await getVendorRequirement(id);
  const jobRow = requirement && (await getJobForEdit(requirement.job.id));
  if (!requirement || !jobRow || jobRow.deletedAt) return null;

  const values = toJobFormValues(jobRow);
  // Legacy rows: the requirement may carry a location / duties the job lacks.
  values.location ||= requirement.location ?? "";
  values.description ||= requirement.jobDuties ?? "";
  const defaults = {
    candidateId: requirement.candidateId ?? "",
    recruiterId: requirement.recruiterId ?? "",
    payRate: rateStr(requirement.payRate),
    payRateC2c: rateStr(requirement.payRateC2c),
    billRate: rateStr(requirement.billRate),
    engagement: requirement.engagement ?? "",
    vendorRecruiterName: requirement.vendorRecruiterName ?? "",
    teamLead: requirement.teamLead ?? "",
    submissionNotes: requirement.submissionNotes ?? "",
  };

  // Status isn't part of the form: only the status buttons change it.
  const { id: _id, status: _status, startDateEstimated, ...text } = values;
  void _id;
  void _status;
  const editable: EditValues = {
    ...text,
    ...defaults,
    startDateEstimated: startDateEstimated ? "1" : "",
  };
  return { requirement, jobId: jobRow.id, status: jobRow.status, values, defaults, editable };
}

/** Field names as the form labels them, for "someone else changed…". */
export const EDIT_FIELD_LABEL: Record<string, string> = {
  title: "Job title",
  clientId: "Client",
  vendorId: "Vendor",
  sourceType: "Source type",
  jobBoard: "Job board",
  referrerId: "Referrer",
  sisterCompanySourceId: "Sister company",
  sourceOther: "Where from",
  location: "Location",
  clientRate: "Client rate",
  description: "Job description",
  notes: "Notes",
  positions: "Positions",
  receivedAt: "Received date",
  startDate: "Projected start",
  startDateEstimated: "Projected start (estimated)",
  endDate: "Projected end",
  workMode: "Work mode",
  priority: "Priority",
  discipline: "Discipline",
  targetCloseDate: "Target hire-by",
  postingUrl: "Posting URL",
  workAuthRequirement: "Work-auth requirement",
  skills: "Skills",
  recruiterId: "Marketing recruiter",
  payRate: "Pay rate (W2)",
  payRateC2c: "Pay rate (C2C)",
  billRate: "Bill rate",
  engagement: "Engagement",
  vendorRecruiterName: "Vendor recruiter",
  teamLead: "Team lead",
  submissionNotes: "Submission notes",
};
