import type { BenchEngagement } from "@/generated/prisma/enums";
import type { Tx } from "@/server/db";
import { logActivity } from "@/server/activity";

/**
 * Maps a `(candidateId, jobId)` pair to two signed 32-bit integers, suitable
 * for `pg_advisory_xact_lock(int, int)`. Collisions across unrelated pairs
 * are harmless — at worst two unrelated submits serialize briefly. Same-pair
 * inputs always produce the same key, so concurrent submits to the same
 * (candidate, job) reliably gate on each other.
 */
export function hashPair(a: string, b: string): { a: number; b: number } {
  const hash = (s: string) => {
    // djb2 — small, deterministic, no crypto dep. Final XOR fits int32.
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
    return h | 0;
  };
  return { a: hash(a), b: hash(b) };
}

export type CreateSubmissionResult =
  | { kind: "created"; submissionId: string }
  | { kind: "duplicate"; existingId: string };

export type SubmissionRecordInput = {
  candidateId: string;
  jobId: string;
  submittedById: string;
  submissionNotes: string | null;
  engagement: BenchEngagement | null;
  vendorRecruiterName: string | null;
  jobDuties: string | null;
  payRate: number | null;
  billRate: number | null;
  clientRate: number | null;
  teamLead: string | null;
  /** When it was sent to the vendor (PF-5 quick submit can back-date). Default now. */
  submittedAt?: Date;
  /** A pre-resolved library résumé to reuse — its uploaded blob URL is snapshot
   *  onto the submission. */
  pickedResume: { id: string; blobUrl: string | null } | null;
  /** Override reasons — empty string means "not provided" (gate still blocks). */
  duplicateReason: string;
  /** Free-text reason logged when the recruiter saves past a broken rate chain.
   *  The gate itself lives in the calling action; this only records it. */
  rateOverrideReason?: string;
  /** Free-text reason logged when submitting a Not-interested / Do-not-contact
   *  candidate. The gate lives in the calling action; this only records it. */
  candidateStatusOverrideReason?: string;
  /** Free-text reason logged when submitting a candidate whose work
   *  authorization has expired. The gate lives in the calling action; this only
   *  records it. */
  workAuthOverrideReason?: string;
  /** Free-text reason logged (C-1) when submitting a candidate with no authentic
   *  (Original) résumé on file. The gate lives in the calling action. */
  originalResumeOverrideReason?: string;
  /** Free-text reason logged when submitting an Off-bench candidate. The gate
   *  lives in the calling action; this only records it. */
  benchOverrideReason?: string;
  /** Free-text reason logged when submitting a candidate whose bench profile is
   *  missing required details. The gate lives in the calling action. */
  incompleteProfileOverrideReason?: string;
  /** Free-text reason logged when a VPR→submission convert overrides its
   *  convert-only warnings (active placement / archived résumé / zero rates /
   *  negative margin). The gate lives in the convert action; this records it. */
  convertOverrideReason?: string;
  /** Pre-loaded job identity for the audit text. */
  job: {
    id: string;
    title: string;
  };
  candidateFullName: string;
  /** `isAdmin` skips the job self-claim; `canSubmitForOthers` lets the actor
   *  credit the submission to someone else. */
  actor: {
    id: string;
    fullName: string;
    isAdmin: boolean;
    canSubmitForOthers: boolean;
  };
};

/**
 * Creates a Submission row inside a caller-supplied transaction, enforcing the
 * duplicate gate, self-claiming the job for a non-admin recruiter, settling the
 * résumé, and writing the CANDIDATE_SUBMITTED audit row. Returns a discriminated
 * union instead of throwing for the overridable duplicate gate, so both the
 * direct-submit action and the requirement→submission convert flow can surface a
 * `needsConfirm` prompt.
 *
 * MUST run inside an open `prisma.$transaction` — it takes a
 * `pg_advisory_xact_lock` on the (candidate, job) pair so concurrent submits to
 * the same pair serialize on the duplicate + cap checks.
 */
export async function createSubmissionRecord(
  tx: Tx,
  input: SubmissionRecordInput,
): Promise<CreateSubmissionResult> {
  const lockHash = hashPair(input.candidateId, input.jobId);
  // pg_advisory_xact_lock blocks until acquired and auto-releases at tx end.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockHash.a}::int, ${lockHash.b}::int)`;

  const existing = await tx.submission.findFirst({
    where: { candidateId: input.candidateId, jobId: input.jobId },
    select: { id: true },
  });
  if (existing && !input.duplicateReason)
    return { kind: "duplicate", existingId: existing.id };

  // Attribution guard (the real fix — the "Submitted by" picker is UI-only).
  // Without `submission:submit_for_others` the actor is always credited, so the
  // scorecard can't be forged via a crafted request. Enforced here in the shared
  // record helper so BOTH entry points — direct create and VPR convert — are
  // covered.
  const submittedById = input.actor.canSubmitForOthers
    ? input.submittedById
    : input.actor.id;
  const creditedTo =
    submittedById === input.actor.id
      ? null
      : await tx.user.findUnique({
          where: { id: submittedById },
          select: { fullName: true },
        });

  // Self-claim: a non-admin submitting to a job the credited recruiter doesn't
  // own gets that recruiter assigned here, in the same tx, so ownership and the
  // submission commit together.
  if (!input.actor.isAdmin) {
    const owned = await tx.jobAssignment.findFirst({
      where: { jobId: input.jobId, recruiterId: submittedById },
      select: { id: true },
    });
    if (!owned) {
      await tx.jobAssignment.upsert({
        where: {
          jobId_recruiterId: { jobId: input.jobId, recruiterId: submittedById },
        },
        create: {
          jobId: input.jobId,
          recruiterId: submittedById,
          assignedById: input.actor.id,
        },
        update: {},
      });
      await logActivity(tx, {
        entityType: "JOB",
        action: "RECRUITER_ASSIGNED",
        description: creditedTo
          ? `${input.actor.fullName} assigned this job to ${creditedTo.fullName}`
          : `${input.actor.fullName} claimed this job`,
        performedById: input.actor.id,
        jobId: input.jobId,
      });
    }
  }

  // Settle the résumé: an existing library entry or none. Snapshot its blob URL
  // so the submission's record survives the library row being edited/archived.
  let candidateResumeId: string | null = null;
  let blobSnapshot: string | null = null;
  if (input.pickedResume) {
    candidateResumeId = input.pickedResume.id;
    blobSnapshot = input.pickedResume.blobUrl;
  }

  const created = await tx.submission.create({
    data: {
      candidateId: input.candidateId,
      jobId: input.jobId,
      submittedById,
      candidateResumeId,
      // Snapshot the résumé's blob URL so it survives library edits/deletes.
      resumeBlobUrl: blobSnapshot,
      submissionNotes: input.submissionNotes ?? null,
      duplicateReason: existing ? input.duplicateReason : null,
      engagement: input.engagement ?? null,
      vendorRecruiterName: input.vendorRecruiterName ?? null,
      jobDuties: input.jobDuties ?? null,
      payRate: input.payRate ?? null,
      billRate: input.billRate ?? null,
      clientRate: input.clientRate ?? null,
      teamLead: input.teamLead ?? null,
      ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
    },
  });

  // Compose an audit note carrying every override reason that fired.
  const notes: string[] = [];
  if (existing) notes.push(`duplicate:${input.duplicateReason}`);
  if (input.rateOverrideReason)
    notes.push(`rate-override:${input.rateOverrideReason}`);
  if (input.candidateStatusOverrideReason)
    notes.push(`candidate-override:${input.candidateStatusOverrideReason}`);
  if (input.workAuthOverrideReason)
    notes.push(`work-auth-override:${input.workAuthOverrideReason}`);
  if (input.originalResumeOverrideReason)
    notes.push(`original-resume-override:${input.originalResumeOverrideReason}`);
  if (input.benchOverrideReason)
    notes.push(`bench-override:${input.benchOverrideReason}`);
  if (input.incompleteProfileOverrideReason)
    notes.push(`incomplete-profile-override:${input.incompleteProfileOverrideReason}`);
  if (input.convertOverrideReason)
    notes.push(`convert-override:${input.convertOverrideReason}`);
  const onBehalf = creditedTo ? ` on behalf of ${creditedTo.fullName}` : "";
  const description = existing
    ? `${input.candidateFullName} re-submitted to "${input.job.title}"${onBehalf} (duplicate override: ${input.duplicateReason})`
    : `${input.candidateFullName} submitted to "${input.job.title}"${onBehalf}`;
  await logActivity(tx, {
    entityType: "SUBMISSION",
    action: "CANDIDATE_SUBMITTED",
    description,
    note: notes.length ? notes.join("; ") : null,
    performedById: input.actor.id,
    submissionId: created.id,
  });
  // PF-6: submitting never changes bench membership (the bench is explicit).
  return { kind: "created", submissionId: created.id };
}
