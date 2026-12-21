"use server";

import { revalidatePath } from "next/cache";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { logActivity } from "@/server/activity";
import {
  placementUpdateSchema,
  placementExtendSchema,
  placementEndSchema,
} from "@/lib/validation/placement";
import { toFieldErrors } from "@/lib/validation/common";
import { endOfPlacementCascade } from "@/server/placement-lifecycle";
import { syncBenchOnPlacement } from "@/server/bench-lifecycle";
import { mergeEdit } from "@/lib/edit-merge";
import { editConflict } from "@/server/edit-conflict";
import { formatDate } from "@/lib/format";
import { PLACEMENT_EDIT_LABEL, placementEditValues } from "@/server/queries/placements";
import { canManageRequirements, hasFullAccess } from "@/lib/permissions";
import type { UserRole } from "@/generated/prisma/enums";
import type { FormState } from "@/lib/form-state";

const END_REASON_LABEL: Record<string, string> = {
  COMPLETED: "Completed",
  TERMINATED_BY_CLIENT: "Terminated by client",
  RESIGNED: "Resigned",
  PERFORMANCE: "Performance",
  OTHER: "Other",
};

// R4.2 — rate-edit permission. Managers / team leads (full access) always pass;
// otherwise the user must be the submission's recruiter-of-record. Non-eligible
// users may still edit non-rate fields (manager, PO #, etc.).
function canEditRates(args: {
  userRole: UserRole;
  userId: string;
  submittedById: string;
}): boolean {
  return (
    hasFullAccess({ role: args.userRole }) || args.userId === args.submittedById
  );
}

function fmtRate(value: unknown): string {
  if (value === null || value === undefined) return "$0";
  return `$${Number(value).toFixed(2)}`;
}

export async function updatePlacement(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const existing = await db.placement.findUnique({
    where: { id },
    include: {
      submission: { select: { submittedById: true } },
      candidate: { select: { fullName: true } },
      extensions: { orderBy: { startDate: "desc" }, take: 1, select: { startDate: true } },
    },
  });
  if (!existing) return { error: "This placement no longer exists." };

  const mayEditRates = canEditRates({
    userRole: user.role,
    userId: user.id,
    submittedById: existing.submission.submittedById,
  });
  // Keep what someone else changed since this form was opened.
  const conflicts = mergeEdit(
    formData,
    String(formData.get("baseline") ?? ""),
    placementEditValues(existing, mayEditRates),
  );

  const parsed = placementUpdateSchema.safeParse({
    id,
    billRate: formData.get("billRate") ?? "",
    payRate: formData.get("payRate") ?? "",
    clientRate: formData.get("clientRate") ?? "",
    startDate: formData.get("startDate") ?? "",
    endDate: formData.get("endDate") ?? "",
    endDateNa: formData.get("endDate__na") ?? "",
    clientPoNumber: formData.get("clientPoNumber") ?? "",
    clientPoNumberNa: formData.get("clientPoNumber__na") ?? "",
    invoiceRef: formData.get("invoiceRef") ?? "",
    invoiceRefNa: formData.get("invoiceRef__na") ?? "",
    onsiteManagerName: formData.get("onsiteManagerName") ?? "",
    onsiteManagerNameNa: formData.get("onsiteManagerName__na") ?? "",
    onsiteManagerEmail: formData.get("onsiteManagerEmail") ?? "",
    onsiteManagerEmailNa: formData.get("onsiteManagerEmail__na") ?? "",
    organisation: formData.get("organisation") ?? "",
    organisationNa: formData.get("organisation__na") ?? "",
    teamLead: formData.get("teamLead") ?? "",
    teamLeadNa: formData.get("teamLead__na") ?? "",
    interviewDate: formData.get("interviewDate") ?? "",
    interviewDateNa: formData.get("interviewDate__na") ?? "",
    placementDate: formData.get("placementDate") ?? "",
    placementDateNa: formData.get("placementDate__na") ?? "",
    remarks: formData.get("remarks") ?? "",
  });
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;
  if (conflicts.length && formData.get("overwrite") !== "1")
    return editConflict(
      db,
      "placement",
      { candidateId: existing.candidateId, action: "PLACEMENT_UPDATED" },
      [...new Set(conflicts.map((f) => f.replace(/__na$/, "")))],
      PLACEMENT_EDIT_LABEL,
    );

  const finished = existing.status === "ENDED" || existing.status === "TERMINATED";
  const dateError = (endDate: string) => ({
    error: "Please fix the highlighted fields.",
    fieldErrors: { endDate },
  });
  if (finished && !d.endDate)
    return dateError("A finished placement keeps its end date.");
  if (d.endDate && d.endDate < d.startDate)
    return dateError("The end date can't be before the start date.");
  const lastExt = existing.extensions[0]?.startDate;
  if (d.endDate && lastExt && d.endDate < lastExt)
    return dateError(
      `An extension starts ${formatDate(lastExt)}. To stop earlier, use End placement.`,
    );

  // Build a diff string for the audit description — recruiters see meaningful
  // entries on the timeline instead of generic "updated."
  const changed: string[] = [];
  const compare = (label: string, before: unknown, after: unknown) => {
    if (String(before ?? "") !== String(after ?? "")) changed.push(label);
  };

  // Apply rate fields only when the caller is allowed to set them AND when the
  // form actually carried a value. Empty submits leave rates untouched.
  const data: Record<string, unknown> = {
    startDate: d.startDate,
    endDate: d.endDate ?? null,
    clientPoNumber: d.clientPoNumber ?? null,
    invoiceRef: d.invoiceRef ?? null,
    onsiteManagerName: d.onsiteManagerName ?? null,
    onsiteManagerEmail: d.onsiteManagerEmail ?? null,
    organisation: d.organisation ?? null,
    teamLead: d.teamLead ?? null,
    interviewDate: d.interviewDate ?? null,
    placementDate: d.placementDate ?? null,
    remarks: d.remarks ?? null,
  };
  if (mayEditRates) {
    if (d.billRate !== undefined) {
      compare(
        `bill rate ${fmtRate(existing.billRate)} → ${fmtRate(d.billRate)}`,
        existing.billRate.toString(),
        d.billRate.toString(),
      );
      data.billRate = d.billRate;
    }
    if (d.payRate !== undefined) {
      compare(
        `pay rate ${fmtRate(existing.payRate)} → ${fmtRate(d.payRate)}`,
        existing.payRate.toString(),
        d.payRate.toString(),
      );
      data.payRate = d.payRate;
    }
    if (d.clientRate !== undefined) {
      compare(
        `client rate ${fmtRate(existing.clientRate ?? null)} → ${fmtRate(d.clientRate)}`,
        existing.clientRate?.toString() ?? "",
        d.clientRate.toString(),
      );
      data.clientRate = d.clientRate;
    }
  }

  compare("start date", existing.startDate.toISOString().slice(0, 10), d.startDate.toISOString().slice(0, 10));
  compare(
    "end date",
    existing.endDate?.toISOString().slice(0, 10) ?? "",
    d.endDate?.toISOString().slice(0, 10) ?? "",
  );
  compare("client PO #", existing.clientPoNumber, d.clientPoNumber);
  compare("invoice ref", existing.invoiceRef, d.invoiceRef);
  compare("onsite manager", existing.onsiteManagerName, d.onsiteManagerName);
  compare("onsite email", existing.onsiteManagerEmail, d.onsiteManagerEmail);
  compare("organisation", existing.organisation, d.organisation);
  compare("lead", existing.teamLead, d.teamLead);
  compare(
    "interview date",
    existing.interviewDate?.toISOString().slice(0, 10) ?? "",
    d.interviewDate?.toISOString().slice(0, 10) ?? "",
  );
  compare(
    "placement date",
    existing.placementDate?.toISOString().slice(0, 10) ?? "",
    d.placementDate?.toISOString().slice(0, 10) ?? "",
  );
  compare("remarks", existing.remarks, d.remarks);

  if (!changed.length) return { ok: true };

  await db.$transaction(async (tx) => {
    await tx.placement.update({ where: { id: d.id }, data });
    await logActivity(tx, {
      entityType: "CANDIDATE",
      action: "PLACEMENT_UPDATED",
      description: `${existing.candidate.fullName}: placement updated (${changed.join(", ")})`,
      newValue: changed.join(", "),
      performedById: user.id,
      candidateId: existing.candidateId,
    });
  });

  revalidatePath(`/placements/${d.id}`);
  revalidatePath("/placements");
  return { ok: true };
}

export async function extendPlacement(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const parsed = placementExtendSchema.safeParse({
    id: formData.get("id") ?? "",
    startDate: formData.get("startDate") ?? "",
    endDate: formData.get("endDate") ?? "",
    newBillRate: formData.get("newBillRate") ?? "",
    newPayRate: formData.get("newPayRate") ?? "",
    note: formData.get("note") ?? "",
  });
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  const existing = await db.placement.findUnique({
    where: { id: d.id },
    include: {
      submission: { select: { submittedById: true } },
      candidate: { select: { fullName: true } },
      extensions: {
        orderBy: { endDate: "desc" },
        take: 1,
        select: { endDate: true },
      },
    },
  });
  if (!existing) return { error: "This placement no longer exists." };
  if (existing.status === "ENDED" || existing.status === "TERMINATED")
    return { error: "This placement has already ended — can't extend." };

  // No overlap with the current term or prior extensions. The action also
  // enforces this so the UI can't sneak through invalid extensions even with
  // a manipulated form post.
  const lastEnd = existing.extensions[0]?.endDate ?? existing.endDate ?? existing.startDate;
  // A planned end the extension replaces doesn't count as the term.
  const plannedEnd = existing.endReason !== null;
  if (d.startDate < lastEnd) {
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: {
        startDate: `Extension must start on or after ${lastEnd.toISOString().slice(0, 10)}.`,
      },
    };
  }

  const mayEditRates = canEditRates({
    userRole: user.role,
    userId: user.id,
    submittedById: existing.submission.submittedById,
  });

  // The rate history lives in the log: say what the extension changed.
  const rateChange: string[] = [];
  if (mayEditRates && d.newBillRate !== undefined && Number(existing.billRate) !== d.newBillRate)
    rateChange.push(`bill rate ${fmtRate(existing.billRate)} → ${fmtRate(d.newBillRate)}`);
  if (mayEditRates && d.newPayRate !== undefined && Number(existing.payRate) !== d.newPayRate)
    rateChange.push(`pay rate ${fmtRate(existing.payRate)} → ${fmtRate(d.newPayRate)}`);

  await db.$transaction(async (tx) => {
    await tx.placementExtension.create({
      data: {
        placementId: d.id,
        startDate: d.startDate,
        endDate: d.endDate,
        note: d.note ?? null,
      },
    });
    await tx.placement.update({
      where: { id: d.id },
      data: {
        endDate: d.endDate,
        status: "EXTENDED",
        ...(plannedEnd ? { endReason: null, endNote: null, replacementSubmissionId: null } : {}),
        // Optional new rates carry across the extension; honored only when the
        // caller has rate-edit permission.
        ...(mayEditRates && d.newBillRate !== undefined
          ? { billRate: d.newBillRate }
          : {}),
        ...(mayEditRates && d.newPayRate !== undefined
          ? { payRate: d.newPayRate }
          : {}),
      },
    });
    await logActivity(tx, {
      entityType: "CANDIDATE",
      action: "PLACEMENT_EXTENDED",
      description: `${existing.candidate.fullName}: placement extended through ${formatDate(d.endDate)}${rateChange.length ? ` (${rateChange.join(", ")})` : ""}`,
      newValue: d.endDate.toISOString().slice(0, 10),
      note: d.note ?? null,
      performedById: user.id,
      candidateId: existing.candidateId,
    });
  });

  revalidatePath(`/placements/${d.id}`);
  revalidatePath("/placements");
  return { ok: true };
}

export async function endPlacement(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const parsed = placementEndSchema.safeParse({
    id: formData.get("id") ?? "",
    endReason: formData.get("endReason") ?? "",
    endNote: formData.get("endNote") ?? "",
    endDate: formData.get("endDate") ?? "",
    replacementSubmissionId: formData.get("replacementSubmissionId") ?? "",
  });
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  const existing = await db.placement.findUnique({
    where: { id: d.id },
    include: {
      candidate: { select: { id: true, fullName: true, status: true } },
      job: { select: { id: true, title: true, status: true } },
    },
  });
  if (!existing) return { error: "This placement no longer exists." };
  if (existing.status !== "ACTIVE" && existing.status !== "EXTENDED")
    return { error: "This placement has already ended. Refresh to see it." };
  if (d.endDate < existing.startDate)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: {
        endDate: `They started ${formatDate(existing.startDate)}. The end can't be before that.`,
      },
    };

  // Replacement submission must exist and target the same job as this placement.
  if (d.replacementSubmissionId) {
    const replacement = await db.submission.findUnique({
      where: { id: d.replacementSubmissionId },
      select: { id: true, jobId: true, replacementFor: { select: { id: true } } },
    });
    if (!replacement || replacement.jobId !== existing.jobId) {
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          replacementSubmissionId: "Pick a submission for the same job.",
        },
      };
    }
    if (replacement.replacementFor && replacement.replacementFor.id !== existing.id) {
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          replacementSubmissionId: "That submission is already the replacement for another placement.",
        },
      };
    }
  }

  // A date after today plans the end: they keep working (and stay Placed) until
  // then, and a reminder asks to confirm it on the day.
  const planned = d.endDate.toISOString().slice(0, 10) > new Date().toISOString().slice(0, 10);
  // ENDED = clean completion; TERMINATED = early/forced end. The reason picks
  // the bucket — only `COMPLETED` maps to ENDED, the rest are TERMINATED.
  const nextStatus = d.endReason === "COMPLETED" ? "ENDED" : "TERMINATED";

  const done = await db.$transaction(async (tx) => {
    // Only while it's still live: a second click or an older tab no-ops.
    const res = await tx.placement.updateMany({
      where: { id: d.id, status: { in: ["ACTIVE", "EXTENDED"] } },
      data: {
        ...(planned ? {} : { status: nextStatus }),
        endReason: d.endReason,
        endNote: d.endNote ?? null,
        endDate: d.endDate,
        replacementSubmissionId: d.replacementSubmissionId ?? null,
      },
    });
    if (res.count === 0) return false;
    await logActivity(tx, {
      entityType: "CANDIDATE",
      action: planned ? "PLACEMENT_UPDATED" : "PLACEMENT_ENDED",
      description: planned
        ? `${existing.candidate.fullName}: placement set to end ${formatDate(d.endDate)} (${END_REASON_LABEL[d.endReason]})`
        : `${existing.candidate.fullName}: placement ended (${END_REASON_LABEL[d.endReason]})`,
      // The end date it replaced, so Undo can put it back.
      oldValue: existing.endDate?.toISOString() ?? "",
      newValue: planned ? "PLANNED_END" : nextStatus,
      note: d.endNote ?? null,
      reason: END_REASON_LABEL[d.endReason],
      performedById: user.id,
      candidateId: existing.candidateId,
      jobId: existing.jobId,
    });
    if (!planned)
      await endOfPlacementCascade(tx, {
        candidateId: existing.candidateId,
        candidateFullName: existing.candidate.fullName,
        candidateStatus: existing.candidate.status,
        performedById: user.id,
      });
    return true;
  });
  if (!done) return { error: "This placement has already ended. Refresh to see it." };

  revalidatePath(`/placements/${d.id}`);
  revalidatePath("/placements");
  revalidatePath(`/candidates/${existing.candidateId}`);
  return {
    ok: true,
    toast: planned
      ? {
          title: `Ends ${formatDate(d.endDate)}`,
          description: `${existing.candidate.fullName} stays Placed until then. You'll get a reminder to confirm it.`,
        }
      : { title: "Placement ended" },
    // Nobody's in the seat now: the requirement may need someone new.
    reopenJob:
      !planned && existing.job.status === "FILLED" && canManageRequirements(user)
        ? { jobId: existing.job.id, jobTitle: existing.job.title }
        : undefined,
  };
}

/**
 * Ended by mistake: put the placement back as it was. Only for one ended with
 * End placement while the submission is still Joined (moving the submission
 * off Joined has its own way back: Joined again).
 */
export async function undoEndPlacement(id: string): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const p = await db.placement.findUnique({
    where: { id },
    include: {
      candidate: { select: { fullName: true, status: true, deletedAt: true } },
      submission: { select: { status: true } },
      extensions: { orderBy: { endDate: "desc" }, take: 1, select: { endDate: true } },
    },
  });
  if (!p || (p.status !== "ENDED" && p.status !== "TERMINATED"))
    return { error: "This placement isn't ended. Refresh to see it." };
  if (p.submission.status !== "JOINED")
    return {
      error: "The submission was moved off Joined. To bring this back, set it to Joined again.",
    };
  if (p.candidate.deletedAt) return { error: "This candidate is in trash. Restore them first." };
  const other = await db.placement.count({
    where: { candidateId: p.candidateId, id: { not: p.id }, status: { in: ["ACTIVE", "EXTENDED"] } },
  });
  if (other)
    return { error: `${p.candidate.fullName} is on another live placement now.` };

  // The end date before End placement replaced it.
  const ended = await db.activity.findFirst({
    where: {
      action: "PLACEMENT_ENDED",
      candidateId: p.candidateId,
      jobId: p.jobId,
      newValue: p.status,
    },
    orderBy: { createdAt: "desc" },
    select: { oldValue: true },
  });
  const prevEnd = ended?.oldValue
    ? new Date(ended.oldValue)
    : (p.extensions[0]?.endDate ?? null);

  const done = await db.$transaction(async (tx) => {
    const res = await tx.placement.updateMany({
      where: { id: p.id, status: p.status },
      data: {
        status: p.extensions.length ? "EXTENDED" : "ACTIVE",
        endReason: null,
        endNote: null,
        endDate: prevEnd,
        replacementSubmissionId: null,
      },
    });
    if (res.count === 0) return false;
    await logActivity(tx, {
      entityType: "CANDIDATE",
      action: "PLACEMENT_UPDATED",
      description: `${p.candidate.fullName}: placement end undone, active again`,
      performedById: user.id,
      candidateId: p.candidateId,
      jobId: p.jobId,
    });
    if (p.candidate.status !== "PLACED") {
      await tx.candidate.update({ where: { id: p.candidateId }, data: { status: "PLACED" } });
      await logActivity(tx, {
        entityType: "CANDIDATE",
        action: "CANDIDATE_STATUS_CHANGED",
        description: `${p.candidate.fullName}: status changed from ${p.candidate.status} to PLACED (placement end undone)`,
        oldValue: p.candidate.status,
        newValue: "PLACED",
        performedById: user.id,
        candidateId: p.candidateId,
      });
    }
    await syncBenchOnPlacement(tx, {
      candidateId: p.candidateId,
      marketingStatus: "PLACED",
      performedById: user.id,
    });
    return true;
  });
  if (!done) return { error: "Someone already changed this one. Refresh to see it." };

  revalidatePath(`/placements/${p.id}`);
  revalidatePath("/placements");
  revalidatePath(`/candidates/${p.candidateId}`);
  return { ok: true, toast: { title: "Placement active again" } };
}
