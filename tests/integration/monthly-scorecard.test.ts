import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedOrg } from "./helpers";
import { SUBMISSION_STATUS_LABEL } from "@/lib/labels";

// getMonthlyScorecard reads through getScopedPrisma — point the base client at the
// test DB and hand the query an org-scoped client bound to the seeded test org.
vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getScopedPrisma: vi.fn() }));

import { getMonthlyScorecard } from "@/server/queries/monthly-scorecard";
import { getScopedPrisma } from "@/lib/session";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

const JUNE = { year: 2026, monthIndex: 5 }; // June 2026 — Jun 1 is a Monday → 5 Mon-start weeks

/**
 * A deterministic June-2026 fixture exercising every metric + the
 * first-use/zero-seed/team-filter rules. Local-time Date constructors keep the
 * week bucketing stable regardless of the runner's timezone.
 *
 *  recruiterA (Alpha):
 *   - May 20 sub to V1   → makes V1 a *prior* vendor (NOT a June new-vendor)
 *   - Jun 3  sub to V1 (SUBMITTED)   week0
 *   - Jun 10 sub to V1 (BACKED_OUT)  week1   → submissions AND backouts
 *   - Jun 10 sub to V2 (SELECTED)    week1   → V2 is a June new-vendor
 *   - interview round on the V2 sub, Jun 12  week1
 *   - May 30 round (ignored, out of month)
 *   - placement on the V2 sub, startDate Jun 15  week2  → closure
 *  recruiterB (Beta):
 *   - Jun 5 sub to V1 (SUBMITTED)  week0  → B's own first use of V1 → new-vendor
 *  recruiterC (Alpha, INACTIVE): one June sub — still listed, as "Rec C (left)".
 *  admin: role ADMIN — never appears.
 */
async function seedScorecard() {
  const { org, db } = await seedOrg(testPrisma);
  const admin = await db.user.create({
    data: { fullName: "Admin", email: "admin@s.local", passwordHash: "x", role: "MANAGER" },
  });
  const teamAlpha = await db.team.create({ data: { name: "Alpha" } });
  const teamBeta = await db.team.create({ data: { name: "Beta" } });
  const recA = await db.user.create({
    data: { fullName: "Rec A", email: "a@s.local", passwordHash: "x", role: "RECRUITER", empId: "EMP-101", teamId: teamAlpha.id },
  });
  const recB = await db.user.create({
    data: { fullName: "Rec B", email: "b@s.local", passwordHash: "x", role: "RECRUITER", empId: "EMP-102", teamId: teamBeta.id },
  });
  const recC = await db.user.create({
    data: { fullName: "Rec C", email: "c@s.local", passwordHash: "x", role: "RECRUITER", empId: "EMP-103", teamId: teamAlpha.id, isActive: false },
  });

  const client = await db.client.create({ data: { name: "Client" } });
  const v1 = await db.vendor.create({ data: { name: "Vendor One" } });
  const v2 = await db.vendor.create({ data: { name: "Vendor Two" } });
  const cand = await db.candidate.create({
    data: { fullName: "Cand", status: "AVAILABLE", createdById: admin.id },
  });

  const mkJob = (vendorId: string) =>
    db.job.create({
      data: {
        title: "Role",
        clientId: client.id,
        vendorId: vendorId,
        createdById: admin.id,
      },
    });
  const jobV1 = await mkJob(v1.id);
  const jobV2 = await mkJob(v2.id);

  const mkSub = (jobId: string, by: string, when: Date, status: string) =>
    db.submission.create({
      data: {
        status: status as never,
        submittedAt: when,
        candidateId: cand.id,
        jobId: jobId,
        submittedById: by,
      },
    });

  // Backouts + closures are read from the audit log (keyed on the change date),
  // not the submission/placement row — so log the status change explicitly.
  const logStatus = (
    submissionId: string,
    by: string,
    when: Date,
    status: keyof typeof SUBMISSION_STATUS_LABEL,
  ) =>
    db.activity.create({
      data: {
        entityType: "SUBMISSION",
        action: "SUBMISSION_STATUS_CHANGED",
        description: `Status → ${SUBMISSION_STATUS_LABEL[status]}`,
        newValue: SUBMISSION_STATUS_LABEL[status],
        eventAt: when,
        performedById: by,
        submissionId,
      },
    });

  // recruiterA
  await mkSub(jobV1.id, recA.id, new Date(2026, 4, 20), "SUBMITTED"); // May — prior V1 use
  await mkSub(jobV1.id, recA.id, new Date(2026, 5, 3, 12), "SUBMITTED"); // week0
  const aBackout = await mkSub(jobV1.id, recA.id, new Date(2026, 5, 10, 12), "BACKED_OUT"); // week1
  await logStatus(aBackout.id, recA.id, new Date(2026, 5, 10, 12), "BACKED_OUT");
  const aV2 = await mkSub(jobV2.id, recA.id, new Date(2026, 5, 10, 12), "SELECTED"); // week1, new vendor
  await db.interviewRound.create({
    data: { roundOrder: 1, roundName: "Tech", interviewType: "CLIENT_INTERVIEW", scheduledAt: new Date(2026, 5, 12, 9), submissionId: aV2.id },
  });
  await db.interviewRound.create({
    data: { roundOrder: 1, roundName: "Old", interviewType: "VENDOR_SCREENING", scheduledAt: new Date(2026, 4, 30, 9), submissionId: aV2.id }, // May — ignored
  });
  await db.placement.create({
    data: { startDate: new Date(2026, 5, 15, 9), submissionId: aV2.id, candidateId: cand.id, jobId: jobV2.id },
  });
  // The closure (offer accepted) that the placement represents — Jun 15 → week2.
  await logStatus(aV2.id, recA.id, new Date(2026, 5, 15, 9), "OFFER_ACCEPTED");

  // recruiterB
  await mkSub(jobV1.id, recB.id, new Date(2026, 5, 5, 12), "SUBMITTED"); // week0, B's first V1 use

  // recruiterC (inactive) — still listed for the months they worked
  await mkSub(jobV1.id, recC.id, new Date(2026, 5, 4, 12), "SUBMITTED");

  return { recA, recB, teamAlpha, org, db };
}

describe.skipIf(!dbReachable)("getMonthlyScorecard — metric bucketing", () => {
  let ids: Awaited<ReturnType<typeof seedScorecard>>;

  beforeEach(async () => {
    await truncateAll(testPrisma);
    ids = await seedScorecard();
    vi.mocked(getScopedPrisma).mockResolvedValue(ids.db as never);
  });

  it("shapes the month: label, 5 Mon-start weeks, everyone with work", async () => {
    const sc = await getMonthlyScorecard(JUNE);
    expect(sc.monthLabel).toBe("June 2026");
    expect(sc.weekLabels).toHaveLength(5);
    // Active recruiters + anyone with June work (C has left: still shown, so the
    // month's totals don't change). The admin did nothing → not listed.
    expect(sc.rows.map((r) => r.recruiterName).sort()).toEqual(["Rec A", "Rec B", "Rec C (left)"]);
  });

  it("counts recruiter A's metrics in the right weeks with correct totals", async () => {
    const sc = await getMonthlyScorecard(JUNE);
    const a = sc.rows.find((r) => r.recruiterId === ids.recA.id)!;

    // Submissions: Jun 3 (w0) + Jun 10 ×2 (w1) = 3. May sub is outside the month.
    expect(a.total.submissions).toBe(3);
    expect(a.weeks[0].submissions).toBe(1);
    expect(a.weeks[1].submissions).toBe(2);

    // Backouts: the BACKED_OUT sub also counts as a submission, and once as a backout.
    expect(a.total.backouts).toBe(1);
    expect(a.weeks[1].backouts).toBe(1);

    // Interviews: only the Jun 12 round (the May 30 one is ignored).
    expect(a.total.interviews).toBe(1);
    expect(a.weeks[1].interviews).toBe(1);

    // Closures: the placement startDate Jun 15 → week2.
    expect(a.total.closures).toBe(1);
    expect(a.weeks[2].closures).toBe(1);

    // New vendors: V1 was first used in May (prior) so only V2 (Jun 10, w1) counts.
    expect(a.total.newVendors).toBe(1);
    expect(a.weeks[1].newVendors).toBe(1);
  });

  it("drops a closure once the deal backs out, and keeps client backouts off the recruiter", async () => {
    const closed = await testPrisma.submission.findFirstOrThrow({
      where: { submittedById: ids.recA.id, status: "SELECTED" },
    });
    await testPrisma.submission.update({
      where: { id: closed.id },
      data: { status: "BACKED_OUT", backedOutBy: "CLIENT", backoutReason: "BUDGET_CUT" },
    });
    // Logged twice (backed out, undone, backed out again) — counts once.
    for (const day of [20, 22])
      await testPrisma.activity.create({
        data: {
          organizationId: ids.org.id,
          entityType: "SUBMISSION",
          action: "SUBMISSION_STATUS_CHANGED",
          description: "backed out",
          newValue: "Backed out",
          eventAt: new Date(2026, 5, day, 12),
          performedById: ids.recA.id,
          submissionId: closed.id,
        },
      });
    const sc = await getMonthlyScorecard(JUNE);
    const a = sc.rows.find((r) => r.recruiterId === ids.recA.id)!;
    expect(a.total.closures).toBe(0);
    expect(a.total.backouts).toBe(1); // only the candidate one from the seed
    expect(sc.companyBackouts).toEqual([{ recruiterName: "Rec A", client: 1, vendor: 0 }]);
  });

  it("ignores a backout that was undone", async () => {
    await testPrisma.submission.updateMany({
      where: { submittedById: ids.recA.id, status: "BACKED_OUT" },
      data: { status: "SELECTED" },
    });
    const sc = await getMonthlyScorecard(JUNE);
    expect(sc.rows.find((r) => r.recruiterId === ids.recA.id)!.total.backouts).toBe(0);
  });

  it("counts a vendor's company-first use once, not per recruiter", async () => {
    const sc = await getMonthlyScorecard(JUNE);
    const b = sc.rows.find((r) => r.recruiterId === ids.recB.id)!;
    // New-vendor = new to the whole company (see the query's header comment).
    // V1 was first used company-wide by recruiter A in May, so B's June use of
    // V1 is NOT a new vendor for B — the credit already went to A's earlier use.
    expect(b.total.newVendors).toBe(0);
    expect(b.total.submissions).toBe(1);
  });

  it("filters by team", async () => {
    const sc = await getMonthlyScorecard({ ...JUNE, teamId: ids.teamAlpha.id });
    expect(sc.rows.map((r) => r.recruiterName)).toEqual(["Rec A", "Rec C (left)"]); // B is Beta
    expect(sc.rows[0]?.teamName).toBe("Alpha");
  });

  it("zero-seeds every active recruiter for a month with no activity (not who left)", async () => {
    const sc = await getMonthlyScorecard({ year: 2026, monthIndex: 6 }); // July — empty
    expect(sc.rows).toHaveLength(2);
    for (const r of sc.rows) {
      expect(r.total).toEqual({ submissions: 0, interviews: 0, newVendors: 0, closures: 0, backouts: 0 });
    }
  });
});
