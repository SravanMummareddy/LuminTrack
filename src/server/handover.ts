import type { Prisma } from "@/generated/prisma/client";
import type { getScopedPrisma } from "@/lib/session";
import type { Tx } from "@/server/db";
import { TERMINAL_STATUSES } from "@/lib/submission-flow";

type Db = Awaited<ReturnType<typeof getScopedPrisma>>;

/** What a person still holds that would be left with nobody if they leave. */
export type OpenWork = {
  requirements: number;
  bench: number;
  submissions: number;
  interviews: number;
};

const OPEN_JOB: Prisma.JobWhereInput = { deletedAt: null, status: { in: ["OPEN", "ON_HOLD"] } };
const ON_BENCH: Prisma.EnumBenchMarketingStatusFilter = { in: ["ACTIVE", "PAUSED"] };

/** Open work per user id, for the Users tab. A requirement counts once per
 *  person, whether they're its recruiter or assigned to its job. */
export async function openWorkByUser(db: Db): Promise<Record<string, OpenWork>> {
  const [reqs, bench, subs, rounds] = await Promise.all([
    db.vendorRequirement.findMany({
      where: { job: OPEN_JOB },
      select: { recruiterId: true, job: { select: { assignments: { select: { recruiterId: true } } } } },
    }),
    db.benchConsultant.groupBy({
      by: ["recruiterId"],
      where: { marketingStatus: ON_BENCH, recruiterId: { not: null } },
      _count: true,
    }),
    db.submission.groupBy({
      by: ["submittedById"],
      where: { status: { notIn: TERMINAL_STATUSES } },
      _count: true,
    }),
    db.interviewRound.findMany({
      where: { result: "WAITING" },
      select: { submission: { select: { submittedById: true } } },
    }),
  ]);
  const out: Record<string, OpenWork> = {};
  const at = (id: string) =>
    (out[id] ??= { requirements: 0, bench: 0, submissions: 0, interviews: 0 });
  for (const r of reqs) {
    const ids = new Set(r.job.assignments.map((a) => a.recruiterId));
    if (r.recruiterId) ids.add(r.recruiterId);
    for (const id of ids) at(id).requirements++;
  }
  for (const b of bench) if (b.recruiterId) at(b.recruiterId).bench += b._count;
  for (const s of subs) at(s.submittedById).submissions += s._count;
  for (const r of rounds) at(r.submission.submittedById).interviews++;
  return out;
}

/** Move a leaver's open requirements (job assignments + requirement recruiter)
 *  and on-bench people to `toId`. Submissions stay credited to the leaver so
 *  past numbers don't change. Returns how many of each moved. */
export async function handOverWork(tx: Tx, fromId: string, toId: string, actorId: string) {
  const assignments = await tx.jobAssignment.findMany({
    where: { recruiterId: fromId, job: OPEN_JOB },
    select: { id: true, jobId: true },
  });
  for (const a of assignments) {
    await tx.jobAssignment.upsert({
      where: { jobId_recruiterId: { jobId: a.jobId, recruiterId: toId } },
      update: {},
      create: { jobId: a.jobId, recruiterId: toId, assignedById: actorId },
    });
    await tx.jobAssignment.delete({ where: { id: a.id } });
  }
  const reqs = await tx.vendorRequirement.updateMany({
    where: { recruiterId: fromId, job: OPEN_JOB },
    data: { recruiterId: toId },
  });
  const bench = await tx.benchConsultant.updateMany({
    where: { recruiterId: fromId, marketingStatus: ON_BENCH },
    data: { recruiterId: toId },
  });
  return { jobs: assignments.length, requirements: reqs.count, bench: bench.count };
}
