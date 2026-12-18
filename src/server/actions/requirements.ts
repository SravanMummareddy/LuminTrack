"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { canManageRequirements, hasFullAccess } from "@/lib/permissions";
import { logActivity } from "@/server/activity";
import { deriveTeamLead } from "@/server/team-lead";
import { notifyRecruiterAssigned } from "@/server/notify";
import {
  createSubmissionRecord,
  type CreateSubmissionResult,
} from "@/server/submission-create";
import {
  collectSubmissionGates,
  gatesFromCreateResult,
  workAuthExpiredOn,
} from "@/server/submission-gates";
import { missingCandidateDetails } from "@/lib/bench-readiness";
import { formatDate } from "@/lib/format";
import {
  requirementEditSchema,
  payRatesFor,
} from "@/lib/validation/requirement";
import { submissionSchema } from "@/lib/validation/submission";
import {
  quickSubmitSchema,
  quickSubmitTerms,
  submittedAtFrom,
} from "@/lib/validation/quick-submit";
import { toFieldErrors } from "@/lib/validation/common";
import {
  readJob,
  startGate,
  createJobTx,
  updateJobTx,
} from "@/server/job-write";
import type { Tx } from "@/server/db";
import { JOB_STATUS_LABEL, CANDIDATE_STATUS_LABEL } from "@/lib/labels";
import type { FormState } from "@/lib/form-state";

/** PF-4: store only the pay rate(s) the engagement uses; clear the other so a
 *  hidden field can't leave a stale value. Client rate isn't written (not on
 *  the form any more), so an edit keeps any existing value. */
function vprPayRates(d: {
  engagement?: string;
  payRate?: number;
  payRateC2c?: number;
}) {
  const { needsW2, needsC2c } = payRatesFor(d.engagement);
  return {
    payRate: needsW2 ? (d.payRate ?? null) : null,
    payRateC2c: needsC2c ? (d.payRateC2c ?? null) : null,
  };
}

function readRequirement(formData: FormData) {
  return {
    candidateId: formData.get("candidateId") ?? "",
    recruiterId: formData.get("recruiterId") ?? "",
    recruiterIdNa: formData.get("recruiterId__na") ?? "",
    location: formData.get("location") ?? "",
    payRate: formData.get("payRate") ?? "",
    payRateNa: formData.get("payRate__na") ?? "",
    billRate: formData.get("billRate") ?? "",
    billRateNa: formData.get("billRate__na") ?? "",
    payRateC2c: formData.get("payRateC2c") ?? "",
    payRateC2cNa: formData.get("payRateC2c__na") ?? "",
    engagement: formData.get("engagement") ?? "",
    vendorRecruiterName: formData.get("vendorRecruiterName") ?? "",
    jobDuties: formData.get("jobDuties") ?? "",
    teamLead: formData.get("teamLead") ?? "",
    submissionNotes: formData.get("submissionNotes") ?? "",
  };
}

/** Assign the marketing recruiter to the job (JobAssignment) so dashboards,
 *  "unassigned" todos and recruiter pages see them. No-op if already assigned. */
async function assignRecruiterTx(
  tx: Tx,
  jobId: string,
  recruiterId: string | undefined,
  actorId: string,
) {
  if (!recruiterId) return;
  const had = await tx.jobAssignment.findFirst({
    where: { jobId, recruiterId },
    select: { id: true },
  });
  if (had) return;
  await tx.jobAssignment.create({
    data: { jobId, recruiterId, assignedById: actorId },
  });
  await logActivity(tx, {
    entityType: "JOB",
    action: "RECRUITER_ASSIGNED",
    description: "Marketing recruiter assigned from the requirement",
    performedById: actorId,
    jobId,
  });
}

/**
 * Phase 2 (requirement merge): ONE form saves the Job and its requirement
 * together. Create when no `requirementId` is posted, else edit both rows. The
 * job's location + description double as the requirement's location + duties.
 * `after` (from the clicked button): "submit" → submit-a-candidate,
 * "another" → a fresh form keeping client + vendor, else the requirement page.
 */
export async function saveRequirement(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user))
    return { error: "You don't have permission to manage requirements." };

  const requirementId = String(formData.get("requirementId") ?? "").trim();
  // Creating a requirement for an EXISTING job (old Job page button): the form
  // edits that job (hidden "id") and adds its requirement.
  const existingJobId = requirementId
    ? ""
    : String(formData.get("id") ?? "").trim();
  const jobParsed = readJob(formData);
  const reqParsed = requirementEditSchema.safeParse(readRequirement(formData));
  if (!jobParsed.success || !reqParsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: {
        ...(jobParsed.success ? {} : toFieldErrors(jobParsed.error)),
        ...(reqParsed.success ? {} : toFieldErrors(reqParsed.error)),
      },
    };
  const j = jobParsed.data;
  const d = reqParsed.data;
  const estimated = j.startDate ? j.startDateEstimated : false;
  const gate = startGate(j.status, j.startDate ?? null, estimated);
  if (gate) return { error: gate, fieldErrors: { startDate: gate } };

  const teamLead = d.teamLead ?? (await deriveTeamLead(d.recruiterId ?? null));
  const terms = {
    recruiterId: d.recruiterId ?? null,
    location: j.location ?? null,
    ...vprPayRates(d),
    billRate: d.billRate ?? null,
    engagement: d.engagement ?? null,
    vendorRecruiterName: d.vendorRecruiterName ?? null,
    jobDuties: j.description ?? null,
    teamLead: teamLead ?? null,
    submissionNotes: d.submissionNotes ?? null,
  };

  if (
    existingJobId &&
    !(await db.job.findUnique({
      where: { id: existingJobId },
      select: { id: true },
    }))
  )
    return { error: "That job no longer exists." };

  let id = requirementId;
  let jobId = "";
  if (!requirementId) {
    const r = await db.$transaction(async (tx) => {
      let job: { id: string; title: string };
      if (existingJobId) {
        const e = await updateJobTx(tx, user, existingJobId, j);
        if (e) throw new Error(e);
        job = { id: existingJobId, title: j.title };
      } else job = await createJobTx(tx, user, j);
      const vpr = await tx.vendorRequirement.create({
        data: { jobId: job.id, ...terms, createdById: user.id },
      });
      await logActivity(tx, {
        entityType: "REQUIREMENT",
        action: "REQUIREMENT_CREATED",
        description: `Requirement created for "${job.title}"`,
        performedById: user.id,
        requirementId: vpr.id,
      });
      await assignRecruiterTx(tx, job.id, d.recruiterId, user.id);
      return vpr;
    });
    id = r.id;
    jobId = r.jobId;
  } else {
    const existing = await db.vendorRequirement.findUnique({
      where: { id: requirementId },
      select: { jobId: true },
    });
    if (!existing) return { error: "This requirement no longer exists." };
    jobId = existing.jobId;
    const err = await db.$transaction(async (tx) => {
      const e = await updateJobTx(tx, user, jobId, j);
      if (e) return e;
      await tx.vendorRequirement.update({
        where: { id: requirementId },
        data: terms,
      });
      await logActivity(tx, {
        entityType: "REQUIREMENT",
        action: "REQUIREMENT_UPDATED",
        description: "Requirement updated",
        performedById: user.id,
        requirementId,
      });
      await assignRecruiterTx(tx, jobId, d.recruiterId, user.id);
      return null;
    });
    if (err) return { error: err };
  }

  if (formData.get("notifyRecruiter") === "on" && d.recruiterId)
    await notifyRecruiterAssigned(db, id, { actorName: user.fullName });

  revalidatePath("/vendor-portal");
  revalidatePath(`/vendor-portal/${id}`);
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
  const after = formData.get("after");
  if (after === "submit") redirect(`/vendor-portal/${id}/convert`);
  if (after === "another")
    redirect(
      `/vendor-portal/new?clientId=${encodeURIComponent(j.clientId)}&vendorId=${encodeURIComponent(j.vendorId)}`,
    );
  redirect(`/vendor-portal/${id}`);
}

/** Wave 7.1 — a team lead's explicit "Email recruiter" action from the VPR
 *  detail page, with an optional personal note. Returns a toast on success so
 *  the dialog can confirm. Sends regardless of the recruiter's `notifyEvents`
 *  opt-out (a direct, intended message, not an automatic system email). */
export async function emailAssignedRecruiter(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user))
    return { error: "You don't have permission to email the recruiter." };

  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { error: "Missing requirement reference." };
  const note = String(formData.get("note") ?? "").trim();

  const existing = await db.vendorRequirement.findUnique({
    where: { id },
    select: { id: true, recruiterId: true },
  });
  if (!existing) return { error: "This requirement no longer exists." };
  if (!existing.recruiterId)
    return { error: "No recruiter is assigned to this requirement yet." };

  const recruiterName = await notifyRecruiterAssigned(db, id, {
    note: note || null,
    actorName: user.fullName,
  });
  if (!recruiterName)
    return { error: "Couldn't reach the assigned recruiter." };

  await db.$transaction(async (tx) => {
    await logActivity(tx, {
      entityType: "REQUIREMENT",
      action: "REQUIREMENT_RECRUITER_EMAILED",
      description: `Emailed ${recruiterName} about this requirement`,
      note: note || null,
      performedById: user.id,
      requirementId: id,
    });
  });

  revalidatePath(`/vendor-portal/${id}`);
  return { ok: true, toast: { title: `Email sent to ${recruiterName}` } };
}

/** Cancels an OPEN requirement (soft — sets CANCELLED). Converted requirements
 *  are read-only and cannot be cancelled (their submission lives on). */
export async function cancelVendorRequirement(
  formData: FormData,
): Promise<void> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user)) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;

  const existing = await db.vendorRequirement.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!existing || existing.status !== "OPEN") {
    redirect(`/vendor-portal/${id}`);
  }

  await db.$transaction(async (tx) => {
    await tx.vendorRequirement.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
    await logActivity(tx, {
      entityType: "REQUIREMENT",
      action: "REQUIREMENT_CANCELLED",
      description: "Vendor requirement cancelled",
      performedById: user.id,
      requirementId: id,
    });
  });

  revalidatePath("/vendor-portal");
  redirect("/vendor-portal");
}

/** Closes an OPEN requirement once it's been fulfilled — the submissions made
 *  against it live on. Uses the (repurposed) CONVERTED status = "Closed". */
export async function closeVendorRequirement(
  formData: FormData,
): Promise<void> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user)) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;

  const existing = await db.vendorRequirement.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!existing || existing.status !== "OPEN") {
    redirect(`/vendor-portal/${id}`);
  }

  await db.$transaction(async (tx) => {
    await tx.vendorRequirement.update({
      where: { id },
      data: {
        status: "CONVERTED",
        convertedAt: new Date(),
        convertedById: user.id,
      },
    });
    await logActivity(tx, {
      entityType: "REQUIREMENT",
      action: "REQUIREMENT_CONVERTED",
      description: "Vendor requirement closed",
      performedById: user.id,
      requirementId: id,
    });
  });

  revalidatePath("/vendor-portal");
  // Also refresh THIS requirement's detail page — otherwise its Router Cache
  // keeps the stale "OPEN" render (incl. the "Submit a candidate" button), and
  // clicking it soft-navigates to the convert page which redirects straight
  // back, reading as a dead button until a hard reload. (Matches updateVendorRequirement.)
  revalidatePath(`/vendor-portal/${id}`);
  redirect(`/vendor-portal/${id}`);
}

/**
 * Permanently delete a requirement — allowed ONLY when it has zero submissions
 * (a mistaken/empty planning row, nothing to lose). Once a VPR has submissions we
 * refuse and the caller should Cancel instead, so the submission→requirement
 * provenance is never orphaned. The VPR's own audit rows cascade away with it
 * (Activity.requirementId is onDelete:Cascade), so we log REQUIREMENT_DELETED on
 * the parent JOB — that trail survives.
 */
export async function deleteVendorRequirement(
  formData: FormData,
): Promise<void> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user)) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;

  const existing = await db.vendorRequirement.findUnique({
    where: { id },
    select: {
      id: true,
      seq: true,
      jobId: true,
      _count: { select: { submissions: true } },
    },
  });
  // Guard: no VPR, or it has submissions → not deletable (Cancel instead).
  if (!existing || existing._count.submissions > 0) {
    redirect(`/vendor-portal/${id}`);
  }

  const label = `VPR-${String(existing.seq).padStart(3, "0")}`;
  await db.$transaction(async (tx) => {
    // Phase 3: requirement and job are one record. When this is the job's only
    // requirement and nothing was submitted, the pair goes to trash together
    // (requirement kept, cancelled) so a manager can restore it from Trash.
    const [otherReqs, subs] = await Promise.all([
      tx.vendorRequirement.count({
        where: { jobId: existing.jobId, id: { not: id } },
      }),
      tx.submission.count({ where: { jobId: existing.jobId } }),
    ]);
    if (otherReqs === 0 && subs === 0) {
      await tx.job.update({
        where: { id: existing.jobId },
        data: { deletedAt: new Date(), status: "CLOSED" },
      });
      await tx.vendorRequirement.update({
        where: { id },
        data: { status: "CANCELLED" },
      });
      await logActivity(tx, {
        entityType: "JOB",
        action: "JOB_UPDATED",
        description: `Deleted requirement ${label} — moved to trash with its job`,
        performedById: user.id,
        jobId: existing.jobId,
      });
      return;
    }
    // A job with other requirements keeps going: remove just this empty one.
    // Delete first (cascades its own Activity rows), then log on the job.
    await tx.vendorRequirement.delete({ where: { id } });
    await logActivity(tx, {
      entityType: "JOB",
      action: "REQUIREMENT_DELETED",
      description: `Deleted empty requirement ${label} (0 submissions)`,
      performedById: user.id,
      jobId: existing.jobId,
    });
  });

  revalidatePath("/vendor-portal");
  revalidatePath(`/jobs/${existing.jobId}`);
  redirect("/vendor-portal");
}

/** Aborts the submit transaction when a shared submission gate fires (duplicate
 *  / iLabor closed / cap) so nothing partial is written. Caught by the action
 *  and surfaced as a `needsConfirm` prompt. */
class SubmitGate extends Error {
  constructor(public result: CreateSubmissionResult) {
    super("submit-gate");
  }
}

export async function convertRequirementToSubmission(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const requirementId = String(formData.get("requirementId") ?? "").trim();
  if (!requirementId) return { error: "Missing requirement reference." };

  // The convert form IS the submission form (prefilled + editable) — parse it
  // with the submission schema (candidate becomes required here).
  const parsed = submissionSchema.safeParse({
    candidateId: formData.get("candidateId") ?? "",
    jobId: formData.get("jobId") ?? "",
    submittedById: formData.get("submittedById") ?? "",
    submissionNotes: formData.get("submissionNotes") ?? "",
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
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;

  const convertOverrideReason = String(
    formData.get("convertOverrideReason") ?? "",
  ).trim();
  const duplicateReason = String(formData.get("duplicateReason") ?? "").trim();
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

  const requirement = await db.vendorRequirement.findUnique({
    where: { id: requirementId },
    select: { id: true, status: true },
  });
  if (!requirement) return { error: "This requirement no longer exists." };
  if (requirement.status !== "OPEN")
    return {
      error:
        "This requirement is closed or cancelled and no longer accepts submissions.",
    };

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
        placements: {
          where: { status: { in: ["ACTIVE", "EXTENDED"] } },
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

  // ── Block gates (not overridable) ──
  if (
    job.status === "CLOSED" ||
    job.status === "FILLED" ||
    job.status === "CANCELLED"
  )
    return {
      error: `"${job.title}" is ${JOB_STATUS_LABEL[job.status]} and no longer accepting submissions.`,
    };
  if (!candidate.isActive)
    return {
      error: `${candidate.fullName} has been archived — restore the candidate before converting.`,
    };

  // Resolve a picked résumé up front (also drives the archived-résumé warn).
  let pickedResume: {
    id: string;
    blobUrl: string | null;
  } | null = null;
  let pickedResumeArchived = false;
  if (d.resumeChoice === "existing" && d.candidateResumeId) {
    const resume = await db.candidateResume.findUnique({
      where: { id: d.candidateResumeId },
      select: {
        id: true,
        blobUrl: true,
        candidateId: true,
        isActive: true,
      },
    });
    if (!resume || resume.candidateId !== d.candidateId)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          candidateResumeId: "Pick a resume that belongs to this candidate.",
        },
      };
    pickedResume = { id: resume.id, blobUrl: resume.blobUrl };
    pickedResumeArchived = !resume.isActive;
  }

  // ── Collect EVERY soft gate up front so the form shows them stacked ──
  const candidateBlocked =
    candidate.status === "NOT_INTERESTED" ||
    candidate.status === "DO_NOT_CONTACT";
  const workAuthExpiry = workAuthExpiredOn(candidate.documents, new Date());
  const bench = candidate.benchConsultant;
  const notMarketed = !bench || bench.marketingStatus === "INACTIVE";
  // No résumé prompt at submit (phase 1); this gate nags the other four details.
  const incompleteFields = missingCandidateDetails({
    hasResume: true,
    totalExperienceYears: candidate.totalExperienceYears,
    technology: candidate.technology,
    workAuthorization: candidate.workAuthorization,
    currentLocation: candidate.currentLocation,
  });

  // Convert-only warnings share a single `convertOverrideReason`.
  const convertWarnings: string[] = [];
  if (candidate.status === "PLACED" && candidate.placements.length > 0)
    convertWarnings.push(`${candidate.fullName} is on an active placement.`);
  if (pickedResumeArchived)
    convertWarnings.push("The selected résumé has been archived.");
  if (d.payRate != null && d.billRate != null && d.billRate < d.payRate)
    convertWarnings.push("Bill rate is below pay rate (negative margin).");

  // Pre-check duplicate (createSubmissionRecord re-checks under the lock).
  const existingDup = await db.submission.findFirst({
    where: { candidateId: d.candidateId, jobId: d.jobId },
    select: { id: true },
  });

  const gates = collectSubmissionGates({
    isConvert: true,
    assignmentOk: true,
    incompleteFields,
    rateWarnings: [],
    candidateStatusLabel: candidateBlocked
      ? CANDIDATE_STATUS_LABEL[candidate.status]
      : null,
    workAuthExpiredOn: workAuthExpiry ? formatDate(workAuthExpiry) : null,
    notMarketed,
    convertWarnings,
    duplicateExistingId: existingDup?.id ?? null,
    reasons: {
      rate: "",
      candidateStatus: candidateStatusOverrideReason,
      workAuth: workAuthOverrideReason,
      originalResume: originalResumeOverrideReason,
      bench: benchOverrideReason,
      convert: convertOverrideReason,
      duplicate: duplicateReason,
      incompleteProfile: incompleteProfileOverrideReason,
    },
  });
  if (gates.length > 0)
    return {
      pendingGates: gates,
      error: `Review ${gates.length} item${gates.length === 1 ? "" : "s"} below, then submit.`,
    };

  let createdId: string | null = null;
  try {
    await db.$transaction(async (tx) => {
      const res = await createSubmissionRecord(tx, {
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
        candidateStatusOverrideReason,
        workAuthOverrideReason,
        originalResumeOverrideReason,
        benchOverrideReason,
        incompleteProfileOverrideReason,
        convertOverrideReason,
        job,
        candidateFullName: candidate.fullName,
        actor: {
          id: user.id,
          fullName: user.fullName,
          isAdmin: hasFullAccess(user),
        },
      });
      // A shared gate fired — abort so nothing partial is written.
      if (res.kind !== "created") throw new SubmitGate(res);
      // Link the new submission back to the requirement. The VPR stays OPEN so
      // more candidates can be submitted against it (1:many).
      await tx.submission.update({
        where: { id: res.submissionId },
        data: { vendorRequirementId: requirementId },
      });
      await logActivity(tx, {
        entityType: "REQUIREMENT",
        action: "REQUIREMENT_CONVERTED",
        description: `${candidate.fullName} submitted against requirement for "${job.title}"`,
        performedById: user.id,
        requirementId,
      });
      createdId = res.submissionId;
    });
  } catch (e) {
    if (e instanceof SubmitGate) {
      // A duplicate slipped in under the advisory lock — surface it stacked.
      return {
        pendingGates: gatesFromCreateResult(e.result),
        error: "Resolve the item below, then submit.",
      };
    }
    throw e;
  }

  revalidatePath("/vendor-portal");
  revalidatePath(`/vendor-portal/${requirementId}`);
  revalidatePath("/submissions");
  revalidatePath(`/jobs/${d.jobId}`);
  revalidatePath(`/candidates/${d.candidateId}`);
  redirect(`/submissions/${createdId}`);
}

/**
 * PF-5 bench quick submit: one save creates the job, its requirement (assigned
 * to the submitter) and the candidate's submission. Soft warnings (candidate
 * status, expired work auth, off bench, incomplete profile, placed, bill < pay)
 * come back together and share one "submit anyway" reason; nothing is written
 * until they're confirmed.
 */
export async function quickSubmit(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user))
    return { error: "You don't have permission to create requirements." };

  const jobParsed = readJob(formData);
  const parsed = quickSubmitSchema.safeParse({
    candidateId: formData.get("candidateId") ?? "",
    submittedOn: formData.get("submittedOn") ?? "",
    engagement: formData.get("engagement") ?? "",
    submitAs: formData.get("submitAs") ?? "",
    billRate: formData.get("billRate") ?? "",
    payRate: formData.get("payRate") ?? "",
    payRateC2c: formData.get("payRateC2c") ?? "",
    candidateResumeId: formData.get("candidateResumeId") ?? "",
    overrideReason: formData.get("overrideReason") ?? "",
  });
  if (!jobParsed.success || !parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: {
        ...(jobParsed.success ? {} : toFieldErrors(jobParsed.error)),
        ...(parsed.success ? {} : toFieldErrors(parsed.error)),
      },
    };
  const j = jobParsed.data;
  const d = parsed.data;
  const t = quickSubmitTerms(d);

  const candidate = await db.candidate.findUnique({
    where: { id: d.candidateId },
    select: {
      id: true,
      fullName: true,
      status: true,
      isActive: true,
      technology: true,
      totalExperienceYears: true,
      workAuthorization: true,
      currentLocation: true,
      benchConsultant: { select: { marketingStatus: true } },
      documents: {
        where: { category: "WORK_AUTH" },
        select: { expiresAt: true },
      },
      placements: {
        where: { status: { in: ["ACTIVE", "EXTENDED"] } },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!candidate) return { error: "That candidate no longer exists." };
  if (!candidate.isActive)
    return {
      error: `${candidate.fullName} has been archived — restore the candidate first.`,
    };

  let pickedResume: { id: string; blobUrl: string | null } | null = null;
  if (d.candidateResumeId) {
    const r = await db.candidateResume.findUnique({
      where: { id: d.candidateResumeId },
      select: { id: true, blobUrl: true, candidateId: true },
    });
    if (!r || r.candidateId !== d.candidateId)
      return {
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          candidateResumeId: "Pick one of this candidate's résumés.",
        },
      };
    pickedResume = { id: r.id, blobUrl: r.blobUrl };
  }

  // Same soft checks as submitting from a requirement; one reason covers all.
  const warnings: string[] = [];
  if (
    candidate.status === "NOT_INTERESTED" ||
    candidate.status === "DO_NOT_CONTACT"
  )
    warnings.push(
      `${candidate.fullName} is marked "${CANDIDATE_STATUS_LABEL[candidate.status]}".`,
    );
  const expired = workAuthExpiredOn(candidate.documents, new Date());
  if (expired)
    warnings.push(`Work authorization expired on ${formatDate(expired)}.`);
  const bench = candidate.benchConsultant;
  if (!bench || bench.marketingStatus === "INACTIVE")
    warnings.push(`${candidate.fullName} is off the bench.`);
  const missing = missingCandidateDetails({
    hasResume: true,
    totalExperienceYears: candidate.totalExperienceYears,
    technology: candidate.technology,
    workAuthorization: candidate.workAuthorization,
    currentLocation: candidate.currentLocation,
  });
  if (missing.length)
    warnings.push(`Profile is missing: ${missing.join(", ")}.`);
  if (candidate.status === "PLACED" && candidate.placements.length > 0)
    warnings.push(`${candidate.fullName} is on an active placement.`);
  if (t.subPayRate != null && d.billRate != null && d.billRate < t.subPayRate)
    warnings.push("Bill rate is below pay rate (negative margin).");
  if (warnings.length && !d.overrideReason)
    return {
      error: "Review the warnings below, give a reason, then submit.",
      fieldErrors: { overrideReason: warnings.join("\n") },
    };

  // The job was received no later than it was submitted (keeps time-to-first-submission sane).
  const submittedAt = submittedAtFrom(d.submittedOn);
  if (j.receivedAt > submittedAt) j.receivedAt = submittedAt;
  const teamLead = await deriveTeamLead(user.id);

  const submissionId = await db.$transaction(async (tx) => {
    const job = await createJobTx(tx, user, j);
    const vpr = await tx.vendorRequirement.create({
      data: {
        jobId: job.id,
        recruiterId: user.id,
        location: j.location ?? null,
        engagement: d.engagement ?? null,
        payRate: t.vprPayRate,
        payRateC2c: t.vprPayRateC2c,
        billRate: d.billRate ?? null,
        teamLead: teamLead ?? null,
        createdById: user.id,
      },
    });
    await logActivity(tx, {
      entityType: "REQUIREMENT",
      action: "REQUIREMENT_CREATED",
      description: `Requirement created for "${job.title}" (quick submit)`,
      performedById: user.id,
      requirementId: vpr.id,
    });
    await assignRecruiterTx(tx, job.id, user.id, user.id);
    const res = await createSubmissionRecord(tx, {
      candidateId: candidate.id,
      jobId: job.id,
      submittedById: user.id,
      submittedAt,
      submissionNotes: null,
      engagement: t.subEngagement,
      vendorRecruiterName: null,
      jobDuties: null,
      payRate: t.subPayRate,
      billRate: d.billRate ?? null,
      clientRate: null,
      teamLead: teamLead ?? null,
      pickedResume,
      duplicateReason: "",
      convertOverrideReason: warnings.length ? d.overrideReason : undefined,
      job,
      candidateFullName: candidate.fullName,
      actor: {
        id: user.id,
        fullName: user.fullName,
        isAdmin: hasFullAccess(user),
      },
    });
    // A brand-new job can't already have this candidate — anything else is a bug.
    if (res.kind !== "created")
      throw new Error("Unexpected duplicate on a new job.");
    await tx.submission.update({
      where: { id: res.submissionId },
      data: { vendorRequirementId: vpr.id },
    });
    return res.submissionId;
  });

  revalidatePath("/vendor-portal");
  revalidatePath("/submissions");
  revalidatePath("/bench");
  revalidatePath(`/candidates/${candidate.id}`);
  redirect(`/submissions/${submissionId}`);
}
