import { getScopedPrisma } from "@/lib/session";
import type { JobFormValues } from "@/components/jobs/job-form";

export async function getJobDetail(id: string) {
  const db = await getScopedPrisma();
  return db.job.findUnique({
    where: { id },
    include: {
      client: true,
      vendor: true,
      sisterCompanySource: true,
      referrer: { select: { name: true } },
      createdBy: { select: { fullName: true } },
      assignments: {
        include: { recruiter: { select: { id: true, fullName: true } } },
        orderBy: { assignedAt: "asc" },
      },
      // D3/V-5: the earliest submission drives time-to-first-submission.
      submissions: {
        orderBy: { submittedAt: "asc" },
        take: 1,
        select: { submittedAt: true },
      },
    },
  });
}

/** Minimal job shape for the edit form — includes assigned recruiter IDs. */
export async function getJobForEdit(id: string) {
  const db = await getScopedPrisma();
  return db.job.findUnique({
    where: { id },
    include: { assignments: { select: { recruiterId: true } } },
  });
}

/** The edit-form values for a job (shared by Edit job + Edit requirement). */
export function toJobFormValues(
  job: NonNullable<Awaited<ReturnType<typeof getJobForEdit>>>,
): JobFormValues {
  const toDateInput = (d: Date | null | undefined) =>
    d ? d.toISOString().slice(0, 10) : "";

  return {
    id: job.id,
    title: job.title,
    clientId: job.clientId,
    vendorId: job.vendorId,
    sourceType: job.sourceType,
    jobBoard: job.jobBoard ?? "",
    referrerId: job.referrerId ?? "",
    sisterCompanySourceId: job.sisterCompanySourceId ?? "",
    sourceOther: job.sourceOther ?? "",
    status: job.status,
    location: job.location ?? "",
    clientRate: job.clientRate?.toString() ?? "",
    vendorRate: job.vendorRate?.toString() ?? "",
    description: job.description ?? "",
    notes: job.notes ?? "",
    positions: job.positions?.toString() ?? "",
    receivedAt: toDateInput(job.receivedAt),
    startDate: toDateInput(job.startDate),
    startDateEstimated: job.startDateEstimated,
    endDate: toDateInput(job.endDate),
    workMode: job.workMode ?? "",
    priority: job.priority ?? "",
    discipline: job.discipline ?? "",
    targetCloseDate: toDateInput(job.targetCloseDate),
    postingUrl: job.postingUrl ?? "",
    workAuthRequirement: job.workAuthRequirement ?? "",
    skills: job.skills.join(", "),
  };
}
