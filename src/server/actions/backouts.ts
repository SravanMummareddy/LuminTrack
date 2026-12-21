"use server";

import { revalidatePath } from "next/cache";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { logActivity } from "@/server/activity";
import { ensurePlacementOnJoined } from "@/server/placement-lifecycle";
import { syncOfferSideEffects } from "@/server/submission-status";
import { NO_BACKOUT } from "@/lib/backout";
import { formatDate } from "@/lib/format";
import { JOB_STATUS_LABEL, SUBMISSION_STATUS_LABEL } from "@/lib/labels";
import type { FormState } from "@/lib/form-state";

function revalidateDeal(s: { id: string; jobId: string; candidateId: string }) {
  revalidatePath("/placements", "layout");
  revalidatePath("/submissions");
  revalidatePath(`/submissions/${s.id}`);
  revalidatePath(`/jobs/${s.jobId}`);
  revalidatePath(`/candidates/${s.candidateId}`);
  revalidatePath("/vendor-portal", "layout");
}

/**
 * A wrong click, or the deal is back on: put the submission back exactly where
 * it was before the backout, with its placement, candidate and bench status.
 * The requirement is left as it is — it may have been refilled since.
 */
export async function undoBackout(submissionId: string): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const s = await db.submission.findUnique({
    where: { id: submissionId },
    include: {
      candidate: { select: { fullName: true, status: true } },
      job: { select: { title: true, status: true } },
    },
  });
  if (!s) return { error: "This submission no longer exists." };
  const back = s.backedOutFrom;
  if (s.status !== "BACKED_OUT" || !back)
    return { error: "There's no backout to undo here." };

  const done = await db.$transaction(async (tx) => {
    // Only if it's still backed out — a second click or another tab no-ops.
    const res = await tx.submission.updateMany({
      where: { id: s.id, status: "BACKED_OUT" },
      data: { status: back, ...NO_BACKOUT },
    });
    if (res.count === 0) return false;
    // No `newValue`: the scorecard counts a logged "Offer accepted" as a new
    // closure, and this deal already has one.
    await logActivity(tx, {
      entityType: "SUBMISSION",
      action: "SUBMISSION_STATUS_CHANGED",
      description: `${s.candidate.fullName} on "${s.job.title}": backout undone, back to ${SUBMISSION_STATUS_LABEL[back]}`,
      oldValue: SUBMISSION_STATUS_LABEL.BACKED_OUT,
      performedById: user.id,
      submissionId: s.id,
    });
    if (back === "JOINED")
      await ensurePlacementOnJoined(tx, {
        submissionId: s.id,
        candidateId: s.candidateId,
        jobId: s.jobId,
        payRate: s.payRate,
        billRate: s.billRate,
        clientRate: s.clientRate,
        candidateFullName: s.candidate.fullName,
        jobTitle: s.job.title,
        candidateStatus: s.candidate.status,
        performedById: user.id,
      });
    await syncOfferSideEffects(tx, {
      prev: "BACKED_OUT",
      next: back,
      candidateId: s.candidateId,
      jobId: s.jobId,
      candidateName: s.candidate.fullName,
      actorId: user.id,
    });
    return true;
  });
  if (!done) return { error: "Someone already changed this one. Refresh to see it." };

  revalidateDeal(s);
  return {
    ok: true,
    toast: {
      title: `Backout undone — back to ${SUBMISSION_STATUS_LABEL[back]}`,
      description: `The requirement is still ${JOB_STATUS_LABEL[s.job.status]}. Change it if needed.`,
    },
  };
}

/**
 * The start slipped but the deal is still on. Moves the expected join date of an
 * accepted offer, or the start date of a placement that hasn't begun.
 */
export async function changeStartDate(
  submissionId: string,
  date: string,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const next = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00Z`) : null;
  if (!next || Number.isNaN(next.getTime())) return { error: "Pick a date." };

  const s = await db.submission.findUnique({
    where: { id: submissionId },
    include: {
      candidate: { select: { fullName: true } },
      job: { select: { title: true } },
      placement: { select: { id: true, status: true, startDate: true } },
    },
  });
  if (!s) return { error: "This submission no longer exists." };
  const offer = s.status === "OFFER_ACCEPTED";
  const placement =
    s.status === "JOINED" && s.placement?.status === "ACTIVE" ? s.placement : null;
  if (!offer && !placement)
    return { error: "Only someone who's still due to start can have their date moved." };
  const old = placement ? placement.startDate : s.expectedJoinDate;

  await db.$transaction(async (tx) => {
    await tx.submission.update({
      where: { id: s.id },
      data: offer ? { expectedJoinDate: next } : { actualJoinDate: next },
    });
    if (placement)
      await tx.placement.update({
        where: { id: placement.id },
        data: { startDate: next },
      });
    await logActivity(tx, {
      entityType: "SUBMISSION",
      action: "SUBMISSION_UPDATED",
      description: `${s.candidate.fullName} on "${s.job.title}": start date moved${old ? ` from ${formatDate(old)}` : ""} to ${formatDate(next)}`,
      oldValue: old ? formatDate(old) : null,
      newValue: formatDate(next),
      performedById: user.id,
      submissionId: s.id,
    });
  });

  revalidateDeal(s);
  return { ok: true, toast: { title: `Start date moved to ${formatDate(next)}` } };
}
