import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedOrg } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getScopedPrisma: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { getDashboardData } from "@/server/queries/dashboard";
import { getReportsData } from "@/server/queries/reports";
import { listVendorRequirements } from "@/server/queries/requirements";
import { getScopedPrisma } from "@/lib/session";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

/** Dashboard and Reports numbers found wrong in the 2026-12-21 section audit. */
async function seed() {
  const { db } = await seedOrg(testPrisma);
  const mk = (fullName: string, role: "MANAGER" | "RECRUITER", isActive = true) =>
    db.user.create({
      data: { fullName, email: `${fullName.replace(/ /g, "")}@t.local`, passwordHash: "x", role, isActive },
    });
  const manager = await mk("Manager", "MANAGER");
  const rec = await mk("Rec A", "RECRUITER");
  const left = await mk("Rec Left", "RECRUITER", false);
  const client = await db.client.create({ data: { name: "Client" } });
  const vendor = await db.vendor.create({ data: { name: "Vendor" } });
  const job = async (status: "OPEN" | "ON_HOLD" | "FILLED", how: "vpr" | "assignment" | "none") => {
    const j = await db.job.create({
      data: { title: `${status} ${how}`, status, clientId: client.id, vendorId: vendor.id, createdById: manager.id, createdAt: daysAgo(90) },
    });
    await db.vendorRequirement.create({
      data: { jobId: j.id, createdById: manager.id, recruiterId: how === "vpr" ? rec.id : null },
    });
    if (how === "assignment")
      await db.jobAssignment.create({ data: { jobId: j.id, recruiterId: rec.id, assignedById: manager.id } });
    return j;
  };
  const open1 = await job("OPEN", "vpr");
  await job("ON_HOLD", "assignment");
  await job("OPEN", "none");
  await job("FILLED", "vpr");

  const cand = await db.candidate.create({ data: { fullName: "Cand", status: "AVAILABLE", createdById: manager.id } });
  const sub = (by: string, at: Date, status = "SUBMITTED") =>
    db.submission.create({
      data: { status: status as never, submittedAt: at, candidateId: cand.id, jobId: open1.id, submittedById: by },
    });
  const stuck = await sub(rec.id, daysAgo(30));
  const moved = await sub(rec.id, daysAgo(30), "CLIENT_INTERVIEW");
  await db.activity.create({
    data: {
      entityType: "SUBMISSION",
      action: "SUBMISSION_STATUS_CHANGED",
      description: "moved",
      newValue: "Client interview",
      performedById: rec.id,
      submissionId: moved.id,
      createdAt: daysAgo(2),
    },
  });
  await sub(left.id, daysAgo(40));
  await sub(manager.id, daysAgo(40));
  return { db, rec, stuck };
}

describe.skipIf(!dbReachable)("dashboard and report numbers", () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seed();
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
  });

  it("Active requirements = every open / on-hold one, now, matching the list", async () => {
    const all = await getDashboardData({});
    expect([all.activeJobs, all.openJobs, all.onHoldJobs]).toEqual([3, 2, 1]);
    // The date range is for submissions; requirements are live now.
    const thisWeek = await getDashboardData({ dateRange: { gte: daysAgo(7) } });
    expect(thisWeek.activeJobs).toBe(3);
    // Theirs: recruiter on the requirement, or assigned to its job.
    const mine = await getDashboardData({ recruiterId: [ctx.rec.id] });
    expect(mine.activeJobs).toBe(2);
    const list = await listVendorRequirements({ jobStatus: ["OPEN", "ON_HOLD"], recruiterId: [ctx.rec.id] } as never);
    expect(list.total).toBe(2);
  });

  it("recruiter tables include managers and people who left, so they add up", async () => {
    const d = await getDashboardData({});
    const names = d.recruiterPerf.filter((r) => r.submissions).map((r) => r.fullName).sort();
    expect(names).toEqual(["Manager", "Rec A", "Rec Left (left)"]);
    expect(d.recruiterPerf.reduce((n, r) => n + r.submissions, 0)).toBe(d.totalSubmissions);
    const r = await getReportsData({});
    expect(r.byRecruiter.reduce((n, x) => n + x.submissions, 0)).toBe(r.conversions.totalSubmissions);
  });

  it("stale = no status change for over 7 days, not the submit date", async () => {
    const r = await getReportsData({});
    const rows = r.recruiterAging.rows.filter((x) => x.recruiter === "Rec A");
    expect(rows.map((x) => x.submissionId)).toEqual([ctx.stuck.id]);
    expect(rows[0].days).toBe(30);
  });
});
