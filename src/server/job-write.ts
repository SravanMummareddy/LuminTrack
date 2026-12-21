import type { Tx } from "@/server/db";
import { canEditJobRatesAndAssignment } from "@/lib/permissions";
import { logActivity } from "@/server/activity";
import { rememberLookup } from "@/server/lookups";
import { jobSchema, type JobInput } from "@/lib/validation/job";
import { isTerminalJobStatus } from "@/lib/job-flow";
import type { JobStatus } from "@/generated/prisma/enums";

type Actor = Parameters<typeof canEditJobRatesAndAssignment>[0] & {
  id: string;
  organizationId: string;
};

// Shared Job write helpers — used by the Job actions and by the merged
// Requirement form (phase 2), so both save a Job the same way. Not a
// "use server" module: these take a transaction and must not be callable
// from the client.

/** Resolve the source columns for a job's `sourceType`: keep only the relevant
 *  one set and null the rest, so the row's origin is unambiguous. `postingUrl`
 *  is handled separately (it doubles as the job-board link). */
export function resolveSource(d: JobInput) {
  const t = d.sourceType ?? ("NOT_SET" as const);
  return {
    sourceType: t,
    jobBoard: t === "JOB_BOARD" ? (d.jobBoard ?? null) : null,
    referrerId: t === "REFERRAL" ? (d.referrerId ?? null) : null,
    sisterCompanySourceId:
      t === "SISTER_COMPANY" ? (d.sisterCompanySourceId ?? null) : null,
    sourceOther: t === "OTHER" ? (d.sourceOther ?? null) : null,
  };
}

/** Close-gate for Filled: a start date is required. It must be confirmed
 *  (non-estimated) unless someone already accepted an offer (PF-7: the team
 *  closes on the verbal offer, before the start date is firm). */
export function startGate(
  next: string,
  startDate: Date | null,
  estimated: boolean,
  hasAcceptedOffer = false,
): string | null {
  // Only Filled needs it (someone was placed). A Closed job usually closed
  // unfilled and has no start date (owner decision 2026-12-18).
  if (next !== "FILLED") return null;
  if (!startDate) return "Set a start date before marking this Filled.";
  if (estimated && !hasAcceptedOffer)
    return "Set a confirmed (non-estimated) start date before marking this Filled — or move a submission to Offer accepted first.";
  return null;
}

/** PF-7: does this job have a submission at Offer accepted or Joined? */
export async function hasAcceptedOfferTx(tx: Tx, jobId: string): Promise<boolean> {
  const n = await tx.submission.count({
    where: { jobId, status: { in: ["OFFER_ACCEPTED", "JOINED"] } },
  });
  return n > 0;
}

export function parseSkillsCsv(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function readJob(formData: FormData) {
  return jobSchema.safeParse({
    title: formData.get("title") ?? "",
    clientId: formData.get("clientId") ?? "",
    vendorId: formData.get("vendorId") ?? "",
    sourceType: formData.get("sourceType") ?? "",
    jobBoard: formData.get("jobBoard") ?? "",
    referrerId: formData.get("referrerId") ?? "",
    sisterCompanySourceId: formData.get("sisterCompanySourceId") ?? "",
    sourceOther: formData.get("sourceOther") ?? "",
    status: formData.get("status") ?? "OPEN",
    location: formData.get("location") ?? "",
    clientRate: formData.get("clientRate") ?? "",
    vendorRate: formData.get("vendorRate") ?? "",
    description: formData.get("description") ?? "",
    notes: formData.get("notes") ?? "",
    positions: formData.get("positions") ?? "",
    startDate: formData.get("startDate") ?? "",
    startDateEstimated: formData.get("startDateEstimated") ?? "",
    endDate: formData.get("endDate") ?? "",
    receivedAt: formData.get("receivedAt") ?? "",
    workMode: formData.get("workMode") ?? "",
    priority: formData.get("priority") ?? "",
    discipline: formData.get("discipline") ?? "",
    targetCloseDate: formData.get("targetCloseDate") ?? "",
    targetCloseDateNa: formData.get("targetCloseDate__na") ?? "",
    workAuthRequirement: formData.get("workAuthRequirement") ?? "",
    workAuthRequirementNa: formData.get("workAuthRequirement__na") ?? "",
    postingUrl: formData.get("postingUrl") ?? "",
    skills: formData.get("skills") ?? "",
  });
}

/** Create a Job inside an existing transaction (audit + job-board lookup). */
export async function createJobTx(tx: Tx, user: Actor, d: JobInput) {
  // Rates are manager-only (the form hides them for recruiters) — force null for
  // anyone who can't edit them so a crafted POST can't set them.
  const canRates = canEditJobRatesAndAssignment(user);
  const estimated = d.startDate ? d.startDateEstimated : false;
  const src = resolveSource(d);
  const created = await tx.job.create({
    data: {
      title: d.title,
      clientId: d.clientId,
      vendorId: d.vendorId,
      ...src,
      status: d.status,
      location: d.location ?? null,
      clientRate: canRates ? (d.clientRate ?? null) : null,
      vendorRate: canRates ? (d.vendorRate ?? null) : null,
      description: d.description ?? null,
      notes: d.notes ?? null,
      positions: d.positions ?? null,
      startDate: d.startDate ?? null,
      startDateEstimated: estimated,
      endDate: d.endDate ?? null,
      receivedAt: d.receivedAt,
      workMode: d.workMode ?? null,
      priority: d.priority ?? null,
      discipline: d.discipline ?? null,
      targetCloseDate: d.targetCloseDate ?? null,
      postingUrl: d.postingUrl ?? null,
      workAuthRequirement: d.workAuthRequirement ?? null,
      skills: parseSkillsCsv(d.skills),
      createdById: user.id,
    },
  });
  await logActivity(tx, {
    entityType: "JOB",
    action: "JOB_CREATED",
    description: `Job "${created.title}" created`,
    performedById: user.id,
    jobId: created.id,
  });

  // Remember a newly-typed job board so it reappears in the picker next time
  // (no-op for a blank or a curated default). src.jobBoard is null unless the
  // source is JOB_BOARD.
  await rememberLookup(tx, user.organizationId, "JOB_BOARD", src.jobBoard);

  return created;
}

/** Update a Job inside an existing transaction. Returns an error string or null. */
export async function updateJobTx(
  tx: Tx,
  user: Actor,
  jobId: string,
  d: JobInput,
  /** Requirement edits: the status buttons own the status, so a form opened
   *  before someone closed it can't reopen it. */
  keepStatus = false,
): Promise<string | null> {
  const existing = await tx.job.findUnique({ where: { id: jobId } });
  if (!existing) return "This job no longer exists.";
  const src = resolveSource(d);

  const estimated = d.startDate ? d.startDateEstimated : false;

  // Recruiters may edit basic job details + status, but NOT the commercial
  // rates — those are manager/team-lead only. For a recruiter, force the rate
  // inputs back to their stored values so a hand-crafted POST can't change them
  // (the form also hides these controls). Recruiter ownership is a VPR concern.
  const canRates = canEditJobRatesAndAssignment(user);
  const effClientRate = canRates
    ? (d.clientRate ?? null)
    : existing.clientRate != null
      ? Number(existing.clientRate)
      : null;
  const effVendorRate = canRates
    ? (d.vendorRate ?? null)
    : existing.vendorRate != null
      ? Number(existing.vendorRate)
      : null;

  // Record which scalar fields actually changed, for a meaningful audit entry.
  const changed: string[] = [];
  const compare = (label: string, before: unknown, after: unknown) => {
    if (String(before ?? "") !== String(after ?? "")) changed.push(label);
  };
  compare("title", existing.title, d.title);
  compare("client", existing.clientId, d.clientId);
  compare("vendor", existing.vendorId, d.vendorId);
  compare("source type", existing.sourceType, src.sourceType);
  compare(
    "source",
    existing.jobBoard ??
      existing.referrerId ??
      existing.sisterCompanySourceId ??
      existing.sourceOther,
    src.jobBoard ??
      src.referrerId ??
      src.sisterCompanySourceId ??
      src.sourceOther,
  );
  if (!keepStatus) compare("status", existing.status, d.status);
  compare("location", existing.location, d.location);
  // Compare as numbers — existing.*Rate is a Prisma Decimal whose toString()
  // ("100.00") never string-equals the numeric form (100), so the old compare
  // flagged rates as changed on every edit.
  compare(
    "client rate",
    existing.clientRate != null ? Number(existing.clientRate) : null,
    effClientRate,
  );
  compare(
    "vendor rate",
    existing.vendorRate != null ? Number(existing.vendorRate) : null,
    effVendorRate,
  );
  compare("description", existing.description, d.description);
  compare("notes", existing.notes, d.notes);
  compare("positions", existing.positions, d.positions);
  compare(
    "projected start",
    existing.startDate?.toISOString(),
    d.startDate?.toISOString(),
  );
  compare("start estimate", existing.startDateEstimated, estimated);
  compare(
    "projected end",
    existing.endDate?.toISOString(),
    d.endDate?.toISOString(),
  );
  compare("work mode", existing.workMode, d.workMode);
  compare("priority", existing.priority, d.priority);
  compare("discipline", existing.discipline, d.discipline);
  compare(
    "target close date",
    existing.targetCloseDate?.toISOString(),
    d.targetCloseDate?.toISOString(),
  );
  compare("posting URL", existing.postingUrl, d.postingUrl);
  compare("work auth", existing.workAuthRequirement, d.workAuthRequirement);
  const nextSkills = parseSkillsCsv(d.skills);
  compare("skills", existing.skills.join(", "), nextSkills.join(", "));

  await tx.job.update({
    where: { id: jobId },
    data: {
      title: d.title,
      clientId: d.clientId,
      vendorId: d.vendorId,
      ...src,
      ...(keepStatus ? {} : { status: d.status }),
      location: d.location ?? null,
      clientRate: effClientRate,
      vendorRate: effVendorRate,
      description: d.description ?? null,
      notes: d.notes ?? null,
      positions: d.positions ?? null,
      startDate: d.startDate ?? null,
      startDateEstimated: estimated,
      endDate: d.endDate ?? null,
      receivedAt: d.receivedAt,
      workMode: d.workMode ?? null,
      priority: d.priority ?? null,
      discipline: d.discipline ?? null,
      targetCloseDate: d.targetCloseDate ?? null,
      postingUrl: d.postingUrl ?? null,
      workAuthRequirement: d.workAuthRequirement ?? null,
      skills: nextSkills,
    },
  });

  if (changed.length)
    await logActivity(tx, {
      entityType: "JOB",
      action: "JOB_UPDATED",
      description: `Job details updated (${changed.join(", ")})`,
      newValue: changed.join(", "),
      performedById: user.id,
      jobId,
    });

  // Learn a newly-typed job board (no-op for blank / default / non-JOB_BOARD).
  await rememberLookup(tx, user.organizationId, "JOB_BOARD", src.jobBoard);
  return null;
}

/**
 * Keep a job's requirements in step with the job status (phase 3 — the status
 * is set on the job only). Closing / filling / cancelling retires OPEN
 * requirements; moving back to Open / On hold reopens closed ones, so a
 * reopened requirement can take submissions again.
 */
export async function syncRequirementsTx(
  tx: Tx,
  jobId: string,
  next: JobStatus,
): Promise<{ closed: number; reopened: number }> {
  if (isTerminalJobStatus(next)) {
    const res = await tx.vendorRequirement.updateMany({
      where: { jobId, status: "OPEN" },
      data: { status: next === "FILLED" ? "CONVERTED" : "CANCELLED" },
    });
    return { closed: res.count, reopened: 0 };
  }
  const res = await tx.vendorRequirement.updateMany({
    where: { jobId, status: { not: "OPEN" } },
    data: { status: "OPEN" },
  });
  return { closed: 0, reopened: res.count };
}
