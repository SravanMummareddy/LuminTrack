"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type {
  ActivityAction,
  JobStatus,
  SubmissionStatus,
} from "@/generated/prisma/enums";
import { getScopedPrisma, requireUser } from "@/lib/session";
import {
  canSubmitForOthers,
  hasFullAccess,
  isManagerTier,
  canReattributeSubmission,
  canManageRequirements,
} from "@/lib/permissions";
import { logActivity } from "@/server/activity";
import {
  submissionSchema,
  submissionEditSchema,
  statusChangeSchema,
} from "@/lib/validation/submission";
import { toFieldErrors } from "@/lib/validation/common";
import {
  SUBMISSION_STATUS_LABEL,
  CANDIDATE_STATUS_LABEL,
  JOB_STATUS_LABEL,
} from "@/lib/labels";
import { rateChainWarnings } from "@/lib/rates";
import { formatDate } from "@/lib/format";
import type { FormState } from "@/lib/form-state";
import { createSubmissionRecord } from "@/server/submission-create";
import {
  applySubmissionStatus,
  backoutColumns,
  syncOfferSideEffects,
} from "@/server/submission-status";
import {
  backoutSummary,
  isPositionGone,
  parseBackout,
  type BackoutInput,
} from "@/lib/backout";
import { notifyNewSubmission } from "@/server/notify";
import {
  collectSubmissionGates,
  gatesFromCreateResult,
  workAuthExpiredOn,
} from "@/server/submission-gates";
import { STATUS_TRANSITION_ACTIONS } from "@/lib/analytics";
import { mergeEdit } from "@/lib/edit-merge";
import { editConflict, lastActor } from "@/server/edit-conflict";
import {
  getSubmissionForEdit,
  submissionEditValues,
  SUBMISSION_EDIT_LABEL,
} from "@/server/queries/submissions";
import { missingCandidateDetails } from "@/lib/bench-readiness";
import {
  branchActions,
  isBackwardCorrection,
  advanceBlock,
  branchBlock,
} from "@/lib/submission-flow";

function readSubmission(formData: FormData) {
  return submissionSchema.safeParse({
    candidateId: formData.get("candidateId") ?? "",
    jobId: formData.get("jobId") ?? "",
    submittedById: formData.get("submittedById") ?? "",
    submissionNotes: formData.get("submissionNotes") ?? "",
    resumeChoice: formData.get("resumeChoice") ?? "none",
    candidateResumeId: formData.get("candidateResumeId") ?? "",
    engagement: formData.get("engagement") ?? "",
    engagementNa: formData.get("engagement__na") ?? "",
    vendorRecruiterName: formData.get("vendorRecruiterName") ?? "",
    vendorRecruiterNameNa: formData.get("vendorRecruiterName__na") ?? "",
    jobDuties: formData.get("jobDuties") ?? "",
    payRate: formData.get("payRate") ?? "",
    payRateNa: formData.get("payRate__na") ?? "",
    billRate: formData.get("billRate") ?? "",
    billRateNa: formData.get("billRate__na") ?? "",
    clientRate: formData.get("clientRate") ?? "",
    clientRateNa: formData.get("clientRate__na") ?? "",
    teamLead: formData.get("teamLead") ?? "",
    teamLeadNa: formData.get("teamLead__na") ?? "",
  });
}

export async function createSubmission(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const parsed = readSubmission(formData);
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  const [job, candidate] = await Promise.all([
    db.job.findUnique({
      where: { id: d.jobId },
      select: {
        id: true,
        title: true,
        status: true,
      },
    }),
    db.candidate.findUnique({
      where: { id: d.candidateId },
      select: {
        id: true,
        fullName: true,
        status: true,
        isActive: true,
        deletedAt: true,
        technology: true,
        totalExperienceYears: true,
        workAuthorization: true,
        currentLocation: true,
        benchConsultant: { select: { marketingStatus: true } },
        documents: {
          where: { category: "WORK_AUTH" },
          select: { expiresAt: true },
        },
        resumes: {
          where: { isActive: true, kind: "ORIGINAL" },
          select: { id: true },
          take: 1,
        },
      },
    }),
  ]);
  if (!job) return { error: "This job no longer exists." };
  if (!candidate)
    return {
      error: "That candidate no longer exists.",
      fieldErrors: { candidateId: "Select a candidate." },
    };

  // Hard blocks the convert path already enforced but the direct form lacked
  // (WR-01): a job that's no longer accepting submissions, and an archived or
  // trashed candidate reached via a stale/crafted id.
  if (
    job.status === "CLOSED" ||
    job.status === "FILLED" ||
    job.status === "CANCELLED"
  )
    return {
      error: `"${job.title}" is ${JOB_STATUS_LABEL[job.status]} and no longer accepting submissions.`,
    };
  if (!candidate.isActive || candidate.deletedAt)
    return {
      error: `${candidate.fullName} has been ${candidate.deletedAt ? "deleted" : "archived"} — restore the candidate before submitting.`,
      fieldErrors: { candidateId: "Select an active candidate." },
    };

  // ── Collect EVERY soft gate up front, so the form shows them all at once ──
  // Assignment self-claim (recruiters), rate chain, candidate status, off-bench,
  // duplicate, iLabor closed/cap. Each drops off the stack once its reason is
  // supplied; only when the stack is empty do we create.
  const claim = String(formData.get("claim") ?? "") === "1";
  const isAdmin = hasFullAccess(user);
  const forOthers = canSubmitForOthers(user);

  // Attribution: crediting someone else needs `submission:submit_for_others`
  // (createSubmissionRecord forces everyone else to themselves regardless).
  // Validate the target so a crafted id returns a clean field error instead of an
  // unhandled Prisma FK violation.
  if (forOthers && d.submittedById && d.submittedById !== user.id) {
    const target = await db.user.findUnique({
      where: { id: d.submittedById },
      select: { id: true },
    });
    if (!target)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: { submittedById: "Pick a valid recruiter." },
      };
  }

  let hasAssignment = false;
  if (!isAdmin) {
    const assignment = await db.jobAssignment.findFirst({
      where: {
        jobId: d.jobId,
        recruiterId: forOthers ? d.submittedById : user.id,
      },
      select: { id: true },
    });
    hasAssignment = Boolean(assignment);
  }

  const rateOverrideReason = String(
    formData.get("rateOverrideReason") ?? "",
  ).trim();
  const candidateStatusOverrideReason = String(
    formData.get("candidateStatusOverrideReason") ?? "",
  ).trim();
  const workAuthOverrideReason = String(
    formData.get("workAuthOverrideReason") ?? "",
  ).trim();
  const originalResumeOverrideReason = String(
    formData.get("originalResumeOverrideReason") ?? "",
  ).trim();
  const benchOverrideReason = String(
    formData.get("benchOverrideReason") ?? "",
  ).trim();
  const incompleteProfileOverrideReason = String(
    formData.get("incompleteProfileOverrideReason") ?? "",
  ).trim();
  const duplicateReason = String(formData.get("duplicateReason") ?? "").trim();

  const rateWarnings = rateChainWarnings({
    payRate: d.payRate,
    billRate: d.billRate,
    clientRate: d.clientRate,
  });
  const candidateBlocked =
    candidate.status === "NOT_INTERESTED" ||
    candidate.status === "DO_NOT_CONTACT";
  const workAuthExpiry = workAuthExpiredOn(candidate.documents, new Date());
  const bench = candidate.benchConsultant;
  const notMarketed = !bench || bench.marketingStatus === "INACTIVE";
  // No résumé prompt at submit (phase 1), so pass hasResume:true — this
  // gate only nags the other four profile details.
  const incompleteFields = missingCandidateDetails({
    hasResume: true,
    totalExperienceYears: candidate.totalExperienceYears,
    technology: candidate.technology,
    workAuthorization: candidate.workAuthorization,
    currentLocation: candidate.currentLocation,
  });

  // Pre-check duplicate here (createSubmissionRecord re-checks under the advisory
  // lock as the race-safe net) so it joins the same stacked prompt.
  const existingDup = await db.submission.findFirst({
    where: { candidateId: d.candidateId, jobId: d.jobId },
    select: { id: true },
  });

  // Resolve a previously-saved résumé up front so a bad pick returns cleanly.
  let pickedResume: { id: string; blobUrl: string | null } | null = null;
  if (d.resumeChoice === "existing" && d.candidateResumeId) {
    const resume = await db.candidateResume.findUnique({
      where: { id: d.candidateResumeId },
      select: { id: true, blobUrl: true, candidateId: true },
    });
    if (!resume || resume.candidateId !== d.candidateId)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          candidateResumeId: "Pick a resume that belongs to this candidate.",
        },
      };
    pickedResume = { id: resume.id, blobUrl: resume.blobUrl };
  }

  const gates = collectSubmissionGates({
    isConvert: false,
    assignmentOk: isAdmin || hasAssignment || claim,
    incompleteFields,
    rateWarnings,
    candidateStatusLabel: candidateBlocked
      ? CANDIDATE_STATUS_LABEL[candidate.status]
      : null,
    workAuthExpiredOn: workAuthExpiry ? formatDate(workAuthExpiry) : null,
    notMarketed,
    convertWarnings: [],
    duplicateExistingId: existingDup?.id ?? null,
    reasons: {
      rate: rateOverrideReason,
      candidateStatus: candidateStatusOverrideReason,
      workAuth: workAuthOverrideReason,
      originalResume: originalResumeOverrideReason,
      bench: benchOverrideReason,
      convert: "",
      duplicate: duplicateReason,
      incompleteProfile: incompleteProfileOverrideReason,
    },
  });
  if (gates.length > 0)
    return {
      pendingGates: gates,
      error: `Review ${gates.length} item${gates.length === 1 ? "" : "s"} below, then submit.`,
    };

  // All gates satisfied — create. The helper re-checks the duplicate under the
  // advisory lock; a race that slips one in comes back as a stacked gate.
  const result = await db.$transaction((tx) =>
    createSubmissionRecord(tx, {
      candidateId: d.candidateId,
      jobId: d.jobId,
      submittedById: d.submittedById,
      submissionNotes: d.submissionNotes ?? null,
      engagement: d.engagement ?? null,
      vendorRecruiterName: d.vendorRecruiterName ?? null,
      jobDuties: d.jobDuties ?? null,
      payRate: d.payRate ?? null,
      billRate: d.billRate ?? null,
      clientRate: d.clientRate ?? null,
      teamLead: d.teamLead ?? null,
      pickedResume,
      duplicateReason,
      rateOverrideReason,
      candidateStatusOverrideReason,
      workAuthOverrideReason,
      originalResumeOverrideReason,
      benchOverrideReason,
      incompleteProfileOverrideReason,
      job,
      candidateFullName: candidate.fullName,
      actor: {
        id: user.id,
        fullName: user.fullName,
        isAdmin,
        canSubmitForOthers: forOthers,
      },
    }),
  );
  if (result.kind !== "created")
    return {
      pendingGates: gatesFromCreateResult(result),
      error: "Resolve the item below, then submit.",
    };
  const submissionId = result.submissionId;

  // Wave 7 — email the submitter's team lead (fire-and-forget; safe + bounded).
  await notifyNewSubmission(db, submissionId);

  revalidatePath("/submissions");
  revalidatePath(`/jobs/${d.jobId}`);
  revalidatePath(`/candidates/${d.candidateId}`);
  redirect(`/submissions/${submissionId}`);
}

function readSubmissionEdit(formData: FormData) {
  return submissionEditSchema.safeParse({
    submissionNotes: formData.get("submissionNotes") ?? "",
    submittedAt: formData.get("submittedAt") ?? "",
    submittedById: formData.get("submittedById") ?? "",
    resumeChoice: formData.get("resumeChoice") ?? "none",
    candidateResumeId: formData.get("candidateResumeId") ?? "",
    engagement: formData.get("engagement") ?? "",
    vendorRecruiterName: formData.get("vendorRecruiterName") ?? "",
    jobDuties: formData.get("jobDuties") ?? "",
    payRate: formData.get("payRate") ?? "",
    billRate: formData.get("billRate") ?? "",
    clientRate: formData.get("clientRate") ?? "",
    teamLead: formData.get("teamLead") ?? "",
  });
}

/**
 * Edits a submission's rate, résumé, and notes (spec §7.7). Candidate, job, and
 * submitting recruiter are fixed at creation and not editable here; status has
 * its own form (`changeSubmissionStatus`).
 */
export async function updateSubmission(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const submissionId = String(formData.get("id") ?? "").trim();
  if (!submissionId) return { error: "Missing submission reference." };

  // Keep what someone else changed since this form was opened.
  const latest = await getSubmissionForEdit(submissionId);
  if (!latest) return { error: "This submission no longer exists." };
  const conflicts = mergeEdit(
    formData,
    String(formData.get("baseline") ?? ""),
    submissionEditValues(latest, canReattributeSubmission(user)),
  );
  formData.set("resumeChoice", formData.get("candidateResumeId") ? "existing" : "none");

  const parsed = readSubmissionEdit(formData);
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  // Rate-chain soft block on edit — same as create: a broken chain needs a reason.
  const rateWarnings = rateChainWarnings({
    payRate: d.payRate,
    billRate: d.billRate,
    clientRate: d.clientRate,
  });
  const rateOverrideReason = rateWarnings.length
    ? String(formData.get("rateOverrideReason") ?? "").trim()
    : "";
  if (rateWarnings.length > 0 && !rateOverrideReason) {
    return {
      needsConfirm: "rate_chain",
      confirmData: { warnings: rateWarnings },
      error: "These rates break the rate chain. Add a reason to save anyway.",
    };
  }
  if (conflicts.length && formData.get("overwrite") !== "1")
    return editConflict(
      db,
      "submission",
      { submissionId, action: "SUBMISSION_UPDATED" },
      conflicts,
      SUBMISSION_EDIT_LABEL,
    );

  const existing = await db.submission.findUnique({
    where: { id: submissionId },
    include: {
      candidate: { select: { id: true, fullName: true } },
      job: { select: { id: true, title: true } },
      submittedBy: { select: { fullName: true } },
    },
  });
  if (!existing) return { error: "This submission no longer exists." };

  // Re-attribution of "Submitted by" is limited to full-access users
  // (managers / team leads). Recruiter scorecards key off submittedById, so a
  // mis-set submitter previously had no correction path. Recruiters never reach
  // this — the field is locked in their form.
  const canReattribute = canReattributeSubmission(user);
  let newSubmittedById: string | null = null;
  let newSubmitterName = "";
  if (
    canReattribute &&
    d.submittedById &&
    d.submittedById !== existing.submittedById
  ) {
    const target = await db.user.findUnique({
      where: { id: d.submittedById },
      select: { id: true, fullName: true },
    });
    if (!target)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: { submittedById: "Pick a valid user." },
      };
    newSubmittedById = target.id;
    newSubmitterName = target.fullName;
  }

  // Resolve a previously-saved résumé up front so a bad pick returns cleanly.
  let pickedResume: { id: string; blobUrl: string | null } | null = null;
  if (d.resumeChoice === "existing" && d.candidateResumeId) {
    const resume = await db.candidateResume.findUnique({
      where: { id: d.candidateResumeId },
      select: { id: true, blobUrl: true, candidateId: true },
    });
    if (!resume || resume.candidateId !== existing.candidateId)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          candidateResumeId: "Pick a resume that belongs to this candidate.",
        },
      };
    pickedResume = { id: resume.id, blobUrl: resume.blobUrl };
  }

  await db.$transaction(async (tx) => {
    // Settle the résumé: an existing library entry or none.
    const candidateResumeId = pickedResume?.id ?? null;
    const blobSnapshot = pickedResume?.blobUrl ?? null;

    // Record which fields actually changed, for a meaningful audit entry.
    const changed: string[] = [];
    const compare = (label: string, before: unknown, after: unknown) => {
      if (String(before ?? "") !== String(after ?? "")) changed.push(label);
    };
    compare("notes", existing.submissionNotes, d.submissionNotes);
    // Commercial terms + duties are written unconditionally below, so they must
    // be in the change detector too — otherwise an edit that touches ONLY a rate
    // (or engagement / team lead) commits with no audit row and silently drops
    // the rate-override reason. Money fields mutating with no trail is exactly
    // what the audit log exists to prevent.
    compare("engagement", existing.engagement, d.engagement);
    compare(
      "vendor recruiter",
      existing.vendorRecruiterName,
      d.vendorRecruiterName,
    );
    compare("job duties", existing.jobDuties, d.jobDuties);
    compare("pay rate", existing.payRate, d.payRate);
    compare("bill rate", existing.billRate, d.billRate);
    compare("client rate", existing.clientRate, d.clientRate);
    compare("team lead", existing.teamLead, d.teamLead);
    // Compare the submitted date at minute precision — the datetime-local input
    // only carries minutes, so a stored seconds component must not count as a change.
    if (
      Math.floor(existing.submittedAt.getTime() / 60000) !==
      Math.floor(d.submittedAt.getTime() / 60000)
    )
      changed.push("submitted date");
    if (
      String(existing.candidateResumeId ?? "") !==
        String(candidateResumeId ?? "") ||
      String(existing.resumeBlobUrl ?? "") !== String(blobSnapshot ?? "")
    )
      changed.push("resume");
    if (newSubmittedById) changed.push("submitted by");

    await tx.submission.update({
      where: { id: submissionId },
      data: {
        submissionNotes: d.submissionNotes ?? null,
        submittedAt: d.submittedAt,
        candidateResumeId,
        // Snapshot the résumé's blob URL so it survives library edits/deletes.
        resumeBlobUrl: blobSnapshot,
        // Attaching a résumé clears any "not required" waiver (tidy state).
        ...(candidateResumeId
          ? { resumeWaivedAt: null, resumeWaivedById: null }
          : {}),
        engagement: d.engagement ?? null,
        vendorRecruiterName: d.vendorRecruiterName ?? null,
        jobDuties: d.jobDuties ?? null,
        payRate: d.payRate ?? null,
        billRate: d.billRate ?? null,
        clientRate: d.clientRate ?? null,
        teamLead: d.teamLead ?? null,
        ...(newSubmittedById ? { submittedById: newSubmittedById } : {}),
      },
    });

    // Log whenever a tracked field changed, OR a rate-override reason was
    // supplied (a broken chain saved with justification must always be recorded,
    // even in the edge case where the offending rate equals its prior value).
    if (changed.length || rateOverrideReason) {
      const summary = changed.length ? changed.join(", ") : "rate override";
      // Spell out the re-attribution (old → new) so the audit trail is
      // legible without cross-referencing — scorecards depend on it.
      const reattrNote = newSubmittedById
        ? `; submitted-by changed from ${existing.submittedBy.fullName} to ${newSubmitterName}`
        : "";
      await logActivity(tx, {
        entityType: "SUBMISSION",
        action: "SUBMISSION_UPDATED",
        description: `${existing.candidate.fullName} on "${existing.job.title}": submission updated (${summary})${reattrNote}`,
        newValue: summary,
        note: rateOverrideReason ? `rate-override:${rateOverrideReason}` : null,
        performedById: user.id,
        submissionId,
      });
    }
  });

  revalidatePath("/submissions");
  revalidatePath(`/submissions/${submissionId}`);
  revalidatePath(`/jobs/${existing.jobId}`);
  revalidatePath(`/candidates/${existing.candidateId}`);
  redirect(`/submissions/${submissionId}`);
}

/**
 * Manual submission status change from the submission detail page (spec §9.8).
 * Optionally records when the event really happened, a note, and (for Rejected
 * / On Hold) a reason category. Returns a `FormState` so the caller can
 * surface validation errors instead of silently dropping the click.
 */
export async function changeSubmissionStatus(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const parsed = statusChangeSchema.safeParse({
    id: formData.get("id") ?? "",
    status: formData.get("status") ?? "",
    eventAt: formData.get("eventAt") ?? "",
    note: formData.get("note") ?? "",
    reason: formData.get("reason") ?? "",
    expectedJoinDate: formData.get("expectedJoinDate") ?? "",
    actualJoinDate: formData.get("actualJoinDate") ?? "",
  });
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  const submission = await db.submission.findUnique({
    where: { id: d.id },
    include: {
      candidate: { select: { id: true, fullName: true, status: true } },
      job: { select: { title: true } },
      placement: { select: { id: true, status: true } },
      // SB-5 strict gate reads the interview/screening records to decide whether
      // a forward advance is allowed.
      interviewRounds: {
        select: { interviewType: true, result: true, roundOrder: true },
      },
    },
  });
  if (!submission) return { error: "This submission no longer exists." };
  if (submission.status === d.status)
    return { error: "Status is already set to that value." };
  const next = d.status as SubmissionStatus;
  const prev = submission.status;

  // SB-5: a stage can't be reached without its interview/screening record, an
  // outcome, or the required join date — the owner's "be strict" rule. Branch
  // outcomes and corrections are exempt (advanceBlock only gates forward moves).
  const from = String(formData.get("from") ?? "");
  const changedMeanwhile = async () => {
    revalidatePath(`/submissions/${d.id}`);
    revalidatePath("/submissions");
    const now = await db.submission.findUnique({
      where: { id: d.id },
      select: { status: true },
    });
    const who = await lastActor(db, {
      submissionId: d.id,
      action: { in: [...STATUS_TRANSITION_ACTIONS] },
    });
    return {
      error: `${who} changed this to ${SUBMISSION_STATUS_LABEL[now?.status ?? prev]} since you opened it. Check it, then try again.`,
    };
  };
  // The page this came from showed another status: don't act on a stale view.
  if (from && from !== prev) return changedMeanwhile();

  const notAllowed = branchBlock(prev, next);
  if (notAllowed) return { error: notAllowed };

  const block = advanceBlock(prev, next, submission.interviewRounds, {
    hasExpectedJoinDate: Boolean(d.expectedJoinDate),
    hasActualJoinDate: Boolean(d.actualJoinDate),
  });
  if (block) return { error: block };

  // Résumé is optional (owner 2026-12-18): a missing one is flagged as a to-do
  // on the submission, never a block on advancing.

  // SB-6: a backward correction must carry a written reason — who/when/why then
  // lands on the activity timeline. Branch outcomes and the on-hold resume are
  // exempt (they capture their own reason / are legitimate re-entries).
  const backward = isBackwardCorrection(prev, next);
  if (backward && !d.note?.trim())
    return { error: "Add a reason to move this submission back a stage." };

  // Backed out = they never started. It always records who and why, and is
  // refused once the placement shows they did work.
  let backout: BackoutInput | null = null;
  if (next === "BACKED_OUT") {
    if (prev === "JOINED" && submission.placement && submission.placement.status !== "ACTIVE")
      return {
        error:
          submission.placement.status === "EXTENDED"
            ? "This placement was extended, so they did start work. Use End placement instead."
            : "This placement has already ended, so it can't be backed out.",
      };
    const b = parseBackout(formData);
    if (!b.success)
      return {
        error: "Say who backed out and why.",
        fieldErrors: toFieldErrors(b.error),
      };
    backout = b.data;
  }

  // The reason category only applies to the Rejected / On Hold outcomes.
  const reason = backout
    ? backoutSummary(backout.by, backout.reason)
    : next === "REJECTED" || next === "ON_HOLD"
      ? (d.reason ?? null)
      : null;

  // Surfaced in the success toast — set when JOINED creates/reactivates a placement.
  let placementSeq: number | null = null;
  let jobNow: JobStatus | null = null;

  // The status update + audit + placement lifecycle all run through the shared
  // transition so this manual path and the round-driven coupling stay identical.
  const applied = await db.$transaction(async (tx) => {
    // Two people at the same instant: the row must still be at `prev`. This also
    // locks it, so a second change waits and then finds it moved.
    const held = await tx.submission.updateMany({
      where: { id: d.id, status: prev },
      data: { status: prev },
    });
    if (held.count === 0) return false;
    ({ placementSeq, jobNow } = await applySubmissionStatus(tx, submission, next, {
      actorId: user.id,
      note: d.note ?? null,
      reason,
      eventAt: backout?.date ?? d.eventAt ?? null,
      backout,
      expectedJoinDate: d.expectedJoinDate ?? null,
      actualJoinDate: d.actualJoinDate ?? null,
      backward,
    }));
    return true;
  });
  if (!applied) return changedMeanwhile();

  revalidatePath("/submissions");
  revalidatePath(`/submissions/${d.id}`);
  revalidatePath(`/jobs/${submission.jobId}`);
  revalidatePath(`/candidates/${submission.candidateId}`);
  revalidatePath("/vendor-portal", "layout");
  revalidatePath("/placements", "layout");

  // PF-7: offer to close the requirement on the accepted offer.
  let offerClose: FormState["offerClose"];
  // Also on Joined, for a deal that skipped Offer accepted or kept it open then.
  if ((next === "OFFER_ACCEPTED" || next === "JOINED") && canManageRequirements(user)) {
    const job = await db.job.findUnique({
      where: { id: submission.jobId },
      select: { status: true },
    });
    if (job && (job.status === "OPEN" || job.status === "ON_HOLD"))
      offerClose = {
        jobId: submission.jobId,
        jobTitle: submission.job.title,
        candidateName: submission.candidate.fullName,
        expectedStart:
          (next === "JOINED" ? d.actualJoinDate : d.expectedJoinDate)
            ?.toISOString()
            .slice(0, 10) ?? null,
        joined: next === "JOINED",
      };
  }
  return {
    ok: true,
    celebrate: next === "JOINED",
    offerClose,
    toast: {
      title: `Status updated to ${SUBMISSION_STATUS_LABEL[next]}`,
      description:
        placementSeq != null
          ? `Placement PLC-${String(placementSeq).padStart(3, "0")} created — set its rates next.`
          : jobNow === "OPEN"
            ? "The requirement was reopened — the offer fell through."
            : jobNow === "CANCELLED"
              ? "The requirement was marked Cancelled — the position is gone."
              : undefined,
    },
  };
}

/** Dedupe + cap the `ids` list a bulk action operates on. */
function bulkIds(formData: FormData): string[] {
  const raw = formData
    .getAll("ids")
    .map((v) => String(v).trim())
    .filter(Boolean);
  return [...new Set(raw)].slice(0, 200);
}

// The only statuses a bulk change may target. These are the "branch" outcomes
// (see branchActions in submission-flow.ts) — none of them is JOINED, so bulk
// can never trigger the placement-creation cascade; and JOINED is terminal, so
// none of the *source* rows can be JOINED either (branchActions returns [] for
// terminals), so bulk can never trigger a placement teardown. That keeps the
// pipeline invariants intact without re-implementing the gates.
const BULK_STATUS_TARGETS = ["ON_HOLD", "REJECTED", "BACKED_OUT"] as const;
type BulkStatusTarget = (typeof BULK_STATUS_TARGETS)[number];

function isBulkStatusTarget(value: string): value is BulkStatusTarget {
  return (BULK_STATUS_TARGETS as readonly string[]).includes(value);
}

export type BulkStatusResult = { changed: number; skipped: number; error?: string };

/**
 * Bulk status change from the submissions list. Deliberately limited to the safe
 * branch outcomes (On hold / Rejected / Backed out): a submission is only touched
 * when `branchActions(current)` allows the target — so terminal rows, JOINED rows,
 * and rows already at the target are silently skipped, and no placement cascade
 * ever fires. Advance / Mark-joined stay per-submission (they run the iLabor,
 * duplicate, and rate-chain gates + the placement cascade, which shouldn't be
 * bypassed in bulk). Each changed row gets its own audit entry.
 *
 * Returns the real changed/skipped counts so the caller's toast reflects what
 * actually happened rather than how many rows were selected.
 */
export async function bulkChangeSubmissionStatus(
  formData: FormData,
): Promise<BulkStatusResult> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const ids = bulkIds(formData);
  // Bulk status is restricted to the Manager/Admin tier — the blast radius (many
  // rows across the whole team's pipeline in one click) is larger than a team
  // lead or recruiter should wield. Single-submission status changes stay open to
  // all; team leads still change statuses one at a time.
  if (!isManagerTier(user)) return { changed: 0, skipped: ids.length };
  const target = String(formData.get("status") ?? "").trim();
  if (ids.length === 0 || !isBulkStatusTarget(target))
    return { changed: 0, skipped: ids.length };
  const next = target as SubmissionStatus;

  // One who / why / when for the whole selection.
  let backout: BackoutInput | null = null;
  if (next === "BACKED_OUT") {
    const b = parseBackout(formData);
    if (!b.success)
      return { changed: 0, skipped: ids.length, error: "Say who backed out and why." };
    backout = b.data;
  }

  const submissions = await db.submission.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      status: true,
      jobId: true,
      candidateId: true,
      candidate: { select: { fullName: true } },
      job: { select: { title: true } },
    },
  });

  const action: ActivityAction =
    next === "REJECTED" ? "CANDIDATE_REJECTED" : "SUBMISSION_STATUS_CHANGED";
  // REJECTED / ON_HOLD carry an optional preset reason category, mirroring the
  // single-status form.
  const reason = backout
    ? backoutSummary(backout.by, backout.reason)
    : next === "REJECTED" || next === "ON_HOLD"
      ? String(formData.get("reason") ?? "").trim() || null
      : null;

  let changed = 0;
  const touched: { jobId: string; candidateId: string }[] = [];
  for (const s of submissions) {
    // Only apply when the target is a valid branch outcome from this row's
    // current status — this is the invariant guard.
    if (!branchActions(s.status).includes(next)) continue;

    const applied = await db.$transaction(async (tx) => {
      // Optimistic-concurrency guard: the update only lands if the row is still
      // at the status we validated against. If it raced (e.g. into JOINED, which
      // owns a placement) since the read above, `count` is 0 and we skip it —
      // so bulk can never flip a row past its lifecycle hooks on a stale snapshot.
      const res = await tx.submission.updateMany({
        where: { id: s.id, status: s.status },
        data: {
          status: next,
          // An earlier rejection's note doesn't explain this one.
          ...(next === "REJECTED" ? { rejectionReason: null } : {}),
          ...backoutColumns(s.status, next, backout),
        },
      });
      if (res.count === 0) return false;
      await logActivity(tx, {
        entityType: "SUBMISSION",
        action,
        description: `${s.candidate.fullName} on "${s.job.title}": status changed from ${SUBMISSION_STATUS_LABEL[s.status]} to ${SUBMISSION_STATUS_LABEL[next]} (bulk)`,
        oldValue: SUBMISSION_STATUS_LABEL[s.status],
        newValue: SUBMISSION_STATUS_LABEL[next],
        reason,
        note: backout?.note ?? null,
        eventAt: backout?.date ?? null,
        performedById: user.id,
        submissionId: s.id,
      });
      await syncOfferSideEffects(tx, {
        prev: s.status,
        next,
        candidateId: s.candidateId,
        jobId: s.jobId,
        candidateName: s.candidate.fullName,
        actorId: user.id,
        positionGone: isPositionGone(backout?.reason),
      });
      return true;
    });

    if (applied) {
      changed++;
      touched.push({ jobId: s.jobId, candidateId: s.candidateId });
    }
  }

  revalidatePath("/submissions");
  for (const t of new Set(touched.map((x) => x.jobId)))
    revalidatePath(`/jobs/${t}`);
  for (const c of new Set(touched.map((x) => x.candidateId)))
    revalidatePath(`/candidates/${c}`);

  return { changed, skipped: ids.length - changed };
}

// ─── Résumé waiver ("no résumé needed") ──────────────────────────────────────

/** Load a submission for a résumé-waiver change + gate the actor. Waiving is
 *  allowed for the submission's recruiter-of-record OR any full-access user
 *  (manager / team lead). Returns the loaded row, or a FormState error. */
async function loadForResumeWaiver(submissionId: string) {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const submission = await db.submission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      submittedById: true,
      candidateResumeId: true,
      resumeBlobUrl: true,
      resumeWaivedAt: true,
      candidateId: true,
      jobId: true,
      candidate: { select: { fullName: true } },
      job: { select: { title: true } },
    },
  });
  if (!submission) return { error: "Submission not found." as const };
  if (!hasFullAccess(user) && user.id !== submission.submittedById)
    return {
      error:
        "Only the submitting recruiter or an admin can change the résumé requirement." as const,
    };
  return { user, submission };
}

function revalidateSubmission(
  submissionId: string,
  jobId: string,
  candidateId: string,
) {
  revalidatePath("/submissions");
  revalidatePath(`/submissions/${submissionId}`);
  revalidatePath(`/jobs/${jobId}`);
  revalidatePath(`/candidates/${candidateId}`);
  revalidatePath("/"); // dashboard "needs attention"
}

/** Mark a résumé-less submission as "résumé not required" — drops it off the
 *  missing-résumé worklist. No-op (friendly) if a résumé is already attached. */
export async function waiveSubmissionResume(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const id = String(formData.get("id") ?? "").trim();
  const loaded = await loadForResumeWaiver(id);
  if ("error" in loaded) return { error: loaded.error };
  const { user, submission } = loaded;

  if (submission.candidateResumeId || submission.resumeBlobUrl)
    return { error: "This submission already has a résumé." };
  if (submission.resumeWaivedAt)
    return { ok: true, toast: { title: "Already marked not required" } };

  await db.$transaction(async (tx) => {
    await tx.submission.update({
      where: { id },
      data: { resumeWaivedAt: new Date(), resumeWaivedById: user.id },
    });
    await logActivity(tx, {
      entityType: "SUBMISSION",
      action: "SUBMISSION_UPDATED",
      description: `${submission.candidate.fullName} on "${submission.job.title}": résumé marked not required`,
      newValue: "resume waived",
      performedById: user.id,
      submissionId: id,
    });
  });

  revalidateSubmission(id, submission.jobId, submission.candidateId);
  return { ok: true, toast: { title: "Marked — résumé not required" } };
}

/** Undo a résumé waiver — the submission returns to the missing-résumé worklist. */
export async function unwaiveSubmissionResume(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const id = String(formData.get("id") ?? "").trim();
  const loaded = await loadForResumeWaiver(id);
  if ("error" in loaded) return { error: loaded.error };
  const { user, submission } = loaded;

  if (!submission.resumeWaivedAt)
    return { ok: true, toast: { title: "Not waived" } };

  await db.$transaction(async (tx) => {
    await tx.submission.update({
      where: { id },
      data: { resumeWaivedAt: null, resumeWaivedById: null },
    });
    await logActivity(tx, {
      entityType: "SUBMISSION",
      action: "SUBMISSION_UPDATED",
      description: `${submission.candidate.fullName} on "${submission.job.title}": résumé waiver removed`,
      newValue: "resume waiver removed",
      performedById: user.id,
      submissionId: id,
    });
  });

  revalidateSubmission(id, submission.jobId, submission.candidateId);
  return { ok: true, toast: { title: "Waiver removed" } };
}
