"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { del } from "@vercel/blob";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { hasFullAccess, canManageRequirements } from "@/lib/permissions";
import { logActivity } from "@/server/activity";
import { isTerminalJobStatus } from "@/lib/job-flow";
import {
  hardEraseJob,
  JOB_TRASH_RETENTION_DAYS,
  JOB_ARCHIVE_PREFIX,
} from "@/server/job-erase";
import { JOB_STATUS_VALUES } from "@/lib/validation/job";
import { toFieldErrors } from "@/lib/validation/common";
import {
  readJob,
  startGate,
  createJobTx,
  updateJobTx,
  syncRequirementsTx,
} from "@/server/job-write";
import { JOB_STATUS_LABEL } from "@/lib/labels";
import type { FormState } from "@/lib/form-state";

export async function createJob(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const parsed = readJob(formData);
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;
  const estimated = d.startDate ? d.startDateEstimated : false;
  const gate = startGate(d.status, d.startDate ?? null, estimated);
  if (gate) return { error: gate, fieldErrors: { startDate: gate } };

  const job = await db.$transaction((tx) => createJobTx(tx, user, d));

  revalidatePath("/jobs");
  redirect(`/jobs/${job.id}`);
}

export async function updateJob(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  const jobId = String(formData.get("id") ?? "").trim();
  if (!jobId) return { error: "Missing job reference." };

  const parsed = readJob(formData);
  if (!parsed.success)
    return {
      error: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  const d = parsed.data;
  const estimated = d.startDate ? d.startDateEstimated : false;
  const gate = startGate(d.status, d.startDate ?? null, estimated);
  if (gate) return { error: gate, fieldErrors: { startDate: gate } };
  const res = await db.$transaction((tx) => updateJobTx(tx, user, jobId, d));
  if (res) return { error: res };

  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
  redirect(`/jobs/${jobId}`);
}

/**
 * Quick status change from the job detail page (covers spec §9.2 "Close job").
 * Returns a `FormState` (rather than `void`) so the client wrapper can confirm
 * the save with a toast — this control used to update silently.
 */
export async function changeJobStatus(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!canManageRequirements(user))
    return {
      error: "You don't have permission to change a requirement's status.",
    };
  const jobId = String(formData.get("id") ?? "").trim();
  const status = String(formData.get("status") ?? "");
  if (!jobId) return { error: "Missing job reference." };
  if (!(JOB_STATUS_VALUES as readonly string[]).includes(status))
    return { error: "That status is not valid." };

  // Exclude trashed/erased jobs — a crafted POST must not flip an erased
  // tombstone (which the erase set to CANCELLED + deletedAt) back to OPEN.
  const job = await db.job.findFirst({ where: { id: jobId, deletedAt: null } });
  if (!job) return { error: "This job no longer exists." };
  if (job.status === status)
    return { error: "Status is already set to that value." };
  const next = status as (typeof JOB_STATUS_VALUES)[number];
  const gate = startGate(next, job.startDate, job.startDateEstimated);
  if (gate) return { error: gate };
  // Closing/filling/cancelling a job retires its open requirements too — they
  // can't be worked once the job is done (same cascade as trashing a job). A
  // job that FILLED succeeded, so its reqs read "fulfilled" (CONVERTED); a job
  // that closed/cancelled was abandoned, so they read "cancelled".
  const fulfilled = next === "FILLED";
  const vprVerb = fulfilled ? "fulfilled" : "cancelled";

  let closedVprs = 0;
  let reopened = 0;
  await db.$transaction(async (tx) => {
    await tx.job.update({ where: { id: jobId }, data: { status: next } });
    ({ closed: closedVprs, reopened } = await syncRequirementsTx(
      tx,
      jobId,
      next,
    ));
    await logActivity(tx, {
      entityType: "JOB",
      action: "JOB_UPDATED",
      description:
        `Status changed from ${JOB_STATUS_LABEL[job.status]} to ${JOB_STATUS_LABEL[next]}` +
        (closedVprs > 0
          ? ` — ${vprVerb} ${closedVprs} open requirement${closedVprs === 1 ? "" : "s"}`
          : "") +
        (reopened > 0
          ? ` — reopened ${reopened} requirement${reopened === 1 ? "" : "s"}`
          : ""),
      oldValue: JOB_STATUS_LABEL[job.status],
      newValue: JOB_STATUS_LABEL[next],
      performedById: user.id,
      jobId,
    });
  });

  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
  revalidatePath("/vendor-portal", "layout");
  return {
    ok: true,
    toast: {
      title: `Job status updated to ${JOB_STATUS_LABEL[next]}`,
      ...(closedVprs > 0
        ? {
            description: `${closedVprs} open requirement${closedVprs === 1 ? "" : "s"} ${vprVerb}.`,
          }
        : {}),
    },
  };
}

/**
 * Bulk status change for the selected jobs. Same permissions + per-job audit as
 * changeJobStatus. Skips jobs already at the target status; caps the id set so a
 * request can't touch the whole table.
 */
export async function bulkChangeJobStatus(
  formData: FormData,
): Promise<{ changed: number; skipped: number }> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  // Blast radius: up to 200 jobs, each cascading its open VPRs to
  // CANCELLED/CONVERTED. Restrict to managers / team leads, mirroring
  // bulkChangeSubmissionStatus.
  if (!hasFullAccess(user)) return { changed: 0, skipped: 0 };
  const status = String(formData.get("status") ?? "");
  if (!(JOB_STATUS_VALUES as readonly string[]).includes(status))
    return { changed: 0, skipped: 0 };
  const next = status as (typeof JOB_STATUS_VALUES)[number];
  const fulfilled = next === "FILLED";
  const vprVerb = fulfilled ? "fulfilled" : "cancelled";

  const ids = [
    ...new Set(formData.getAll("ids").map(String).filter(Boolean)),
  ].slice(0, 200);
  if (!ids.length) return { changed: 0, skipped: 0 };

  const jobs = await db.job.findMany({
    where: { id: { in: ids }, status: { not: next }, deletedAt: null },
    select: {
      id: true,
      status: true,
      startDate: true,
      startDateEstimated: true,
    },
  });
  let changed = 0;
  await db.$transaction(async (tx) => {
    for (const j of jobs) {
      // Same confirmed-start-date gate as the single-job path (changeJobStatus):
      // a bulk close/fill must not skip it. Gated jobs are left untouched and
      // reported as skipped.
      if (startGate(next, j.startDate, j.startDateEstimated)) continue;
      await tx.job.update({ where: { id: j.id }, data: { status: next } });
      // Same two-way cascade as the single status change.
      const { closed: closedVprs, reopened } = await syncRequirementsTx(
        tx,
        j.id,
        next,
      );
      await logActivity(tx, {
        entityType: "JOB",
        action: "JOB_UPDATED",
        description:
          `Status changed from ${JOB_STATUS_LABEL[j.status]} to ${JOB_STATUS_LABEL[next]} (bulk)` +
          (closedVprs > 0
            ? ` — ${vprVerb} ${closedVprs} open requirement${closedVprs === 1 ? "" : "s"}`
            : "") +
          (reopened > 0
            ? ` — reopened ${reopened} requirement${reopened === 1 ? "" : "s"}`
            : ""),
        oldValue: JOB_STATUS_LABEL[j.status],
        newValue: JOB_STATUS_LABEL[next],
        performedById: user.id,
        jobId: j.id,
      });
      changed++;
    }
  });
  revalidatePath("/jobs");
  revalidatePath("/vendor-portal", "layout");
  return { changed, skipped: ids.length - changed };
}

// ── Job lifecycle: trash → restore → erase (admin/manager only) ─────────────

/**
 * Move a job to trash: hidden everywhere, restorable, and scheduled to auto-erase
 * after the retention window. The ladder is Open → Close → Trash; if the job is
 * still Open/On-hold, trashing Closes it first (the UI confirms this). Its OPEN
 * vendor requirements are auto-cancelled. Blocked only while an ACTIVE placement
 * exists — end that first. Submissions are kept (they stay in the submissions
 * list as history).
 */
export async function trashJob(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!hasFullAccess(user))
    return { error: "Only managers and team leads can trash a job." };

  const jobId = String(formData.get("id") ?? "").trim();
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: { status: true, deletedAt: true, erasedAt: true },
  });
  if (!job) return { error: "Job not found." };
  if (job.erasedAt) return { error: "This job has already been erased." };
  if (job.deletedAt) return { error: "This job is already in trash." };

  const activePlacements = await db.placement.count({
    where: { jobId, status: { in: ["ACTIVE", "EXTENDED"] } },
  });
  if (activePlacements > 0)
    return {
      error: "This job has an active placement — end the placement first.",
    };

  const willClose = !isTerminalJobStatus(job.status);
  const purgeOn = new Date(Date.now() + JOB_TRASH_RETENTION_DAYS * 86_400_000);
  await db.$transaction(async (tx) => {
    await tx.job.update({
      where: { id: jobId },
      data: {
        deletedAt: new Date(),
        // Auto-close an Open/On-hold job on the way to trash.
        ...(willClose ? { status: "CLOSED" as const } : {}),
      },
    });
    // Auto-cancel any OPEN requirements — they can't be worked once the job's gone.
    await tx.vendorRequirement.updateMany({
      where: { jobId, status: "OPEN" },
      data: { status: "CANCELLED" },
    });
    await logActivity(tx, {
      entityType: "JOB",
      action: "JOB_UPDATED",
      description: `${willClose ? "Closed + moved" : "Moved"} to trash — auto-erases ${purgeOn.toISOString().slice(0, 10)}`,
      performedById: user.id,
      jobId,
    });
  });

  revalidatePath("/jobs");
  redirect(`/jobs/${jobId}`);
}

/** Restore a trashed job before the retention window lapses (keeps its status). */
export async function restoreJobFromTrash(formData: FormData): Promise<void> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!hasFullAccess(user)) return;
  const jobId = String(formData.get("id") ?? "").trim();
  if (!jobId) return;
  await db.$transaction(async (tx) => {
    const restored = await tx.job.update({
      where: { id: jobId },
      data: { deletedAt: null },
      select: { status: true },
    });
    // Trash closes the job; if it's live again its requirements reopen too.
    if (!isTerminalJobStatus(restored.status))
      await syncRequirementsTx(tx, jobId, restored.status);
    await logActivity(tx, {
      entityType: "JOB",
      action: "JOB_UPDATED",
      description: "Restored from trash",
      performedById: user.id,
      jobId,
    });
  });
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
}

/**
 * Permanently erase a trashed job now (admin + type-the-title confirm). Backs up
 * to Blob then, per the history-protecting policy, either hard-removes an empty
 * job or tombstones one with submissions. Only reachable from trash.
 */
export async function eraseJobNow(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!hasFullAccess(user))
    return { error: "Only managers and team leads can erase a job." };

  const jobId = String(formData.get("id") ?? "").trim();
  const confirmTitle = String(formData.get("confirmTitle") ?? "").trim();
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: { title: true, deletedAt: true, erasedAt: true },
  });
  if (!job) return { error: "Job not found." };
  if (job.erasedAt) return { error: "This job has already been erased." };
  if (!job.deletedAt)
    return { error: "Move the job to trash before erasing it." };
  if (confirmTitle !== job.title)
    return {
      fieldErrors: { confirmTitle: "Type the job's title exactly to confirm." },
    };

  await hardEraseJob(db, jobId, user.id);
  revalidatePath("/jobs");
  // The row may be gone (empty job) — send them to the list, not a 404 detail.
  redirect("/jobs?trash=1");
}

/**
 * "Remove for good" — permanently delete a stored job backup zip from Blob.
 * Admin only; confined to the job-archive prefix.
 */
export async function removeJobArchive(formData: FormData): Promise<void> {
  const db = await getScopedPrisma();
  const user = await requireUser();
  if (!hasFullAccess(user)) return;
  const pathname = String(formData.get("pathname") ?? "").trim();
  if (!pathname.startsWith(JOB_ARCHIVE_PREFIX)) return;
  // Delete by the prefix-validated pathname only. The old code fell back to a
  // caller-supplied `url` that was never checked against the prefix, so a
  // request could pass a valid pathname to clear the guard yet delete an
  // arbitrary blob (résumés, other backups).
  await del(pathname);
  // Deliberate exception to the "write + audit in one $transaction" rule: a Blob
  // delete can't join a DB transaction, so the audit row is logged separately
  // after it (worst case is an audit gap on a crash, not a data problem).
  // (review IN-02)
  await logActivity(db, {
    entityType: "JOB",
    action: "JOB_ERASED",
    description: `Removed job backup ${pathname.split("/").pop()} — no longer recoverable`,
    performedById: user.id,
  });
  revalidatePath("/settings");
}
