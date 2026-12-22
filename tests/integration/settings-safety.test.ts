import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedOrg } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(),
  getScopedPrisma: vi.fn(),
  createSession: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { openWorkByUser } from "@/server/handover";
import { saveUser } from "@/server/actions/users";
import { saveClient } from "@/server/actions/org";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { EMPTY_FORM_STATE } from "@/lib/form-state";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

/** Settings fixes from the 2026-12-21 section audit. */
async function seed() {
  const { db } = await seedOrg(testPrisma);
  const role = await db.role.create({ data: { name: "Recruiter", label: "Recruiter", isSystem: true, systemRole: "RECRUITER" } });
  const mk = (fullName: string, r: "MANAGER" | "RECRUITER") =>
    db.user.create({
      data: { fullName, email: `${fullName.replace(/ /g, "")}@t.local`, passwordHash: "x", role: r, roleId: r === "RECRUITER" ? role.id : null },
    });
  const manager = await mk("Manager", "MANAGER");
  const leaver = await mk("Leaver", "RECRUITER");
  const keeper = await mk("Keeper", "RECRUITER");
  const client = await db.client.create({ data: { name: "Acme" } });
  const vendor = await db.vendor.create({ data: { name: "Vendor" } });
  const job = async (status: "OPEN" | "FILLED") => {
    const j = await db.job.create({ data: { title: status, status, clientId: client.id, vendorId: vendor.id, createdById: manager.id } });
    const vpr = await db.vendorRequirement.create({ data: { jobId: j.id, createdById: manager.id, recruiterId: leaver.id } });
    await db.jobAssignment.create({ data: { jobId: j.id, recruiterId: leaver.id, assignedById: manager.id } });
    return { j, vpr };
  };
  const open = await job("OPEN");
  const filled = await job("FILLED");
  // Keeper is already on the open job: the hand-over must not duplicate them.
  await db.jobAssignment.create({ data: { jobId: open.j.id, recruiterId: keeper.id, assignedById: manager.id } });
  const cand = await db.candidate.create({ data: { fullName: "Cand", status: "AVAILABLE", createdById: manager.id } });
  const bench = await db.benchConsultant.create({ data: { candidateId: cand.id, fullName: "Cand", recruiterId: leaver.id, createdById: manager.id } });
  const sub = await db.submission.create({
    data: { status: "SUBMITTED", candidateId: cand.id, jobId: open.j.id, submittedById: leaver.id },
  });
  vi.mocked(getScopedPrisma).mockResolvedValue(db as never);
  vi.mocked(requireUser).mockResolvedValue({ ...manager, permissions: undefined } as never);
  return { db, manager, leaver, keeper, open, filled, bench, sub, role, client };
}

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

describe.skipIf(!dbReachable)("settings safety", () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seed();
  });

  it("counts a person's open work", async () => {
    const work = await openWorkByUser(ctx.db as never);
    expect(work[ctx.leaver.id]).toEqual({ requirements: 1, bench: 1, submissions: 1, interviews: 0 });
  });

  it("deactivating with a hand-over moves open requirements and bench, not submissions", async () => {
    const { db, leaver, keeper } = ctx;
    const res = await saveUser(
      EMPTY_FORM_STATE,
      form({ id: leaver.id, fullName: "Leaver", email: leaver.email, roleId: ctx.role.id, handoverTo: keeper.id }),
    );
    expect(res).toEqual({ ok: true });
    const after = await db.user.findUnique({ where: { id: leaver.id } });
    expect(after?.isActive).toBe(false);
    const openAssignees = await db.jobAssignment.findMany({ where: { jobId: ctx.open.j.id } });
    expect(openAssignees.map((a) => a.recruiterId)).toEqual([keeper.id]);
    expect((await db.vendorRequirement.findUnique({ where: { id: ctx.open.vpr.id } }))?.recruiterId).toBe(keeper.id);
    // The filled requirement is history — left alone.
    expect((await db.vendorRequirement.findUnique({ where: { id: ctx.filled.vpr.id } }))?.recruiterId).toBe(leaver.id);
    expect((await db.benchConsultant.findUnique({ where: { id: ctx.bench.id } }))?.recruiterId).toBe(keeper.id);
    expect((await db.submission.findUnique({ where: { id: ctx.sub.id } }))?.submittedById).toBe(leaver.id);
    const log = await db.activity.findFirst({ where: { action: "USER_UPDATED" } });
    expect(log?.description).toContain("open work handed over (1 job assignments, 1 requirements, 1 bench)");
  });

  it("someone who already left can still hand their work over", async () => {
    const { db, leaver, keeper } = ctx;
    await db.user.update({ where: { id: leaver.id }, data: { isActive: false } });
    const res = await saveUser(
      EMPTY_FORM_STATE,
      form({ id: leaver.id, fullName: "Leaver", email: leaver.email, roleId: ctx.role.id, handoverTo: keeper.id }),
    );
    expect(res).toEqual({ ok: true });
    expect((await db.vendorRequirement.findUnique({ where: { id: ctx.open.vpr.id } }))?.recruiterId).toBe(keeper.id);
    expect((await db.benchConsultant.findUnique({ where: { id: ctx.bench.id } }))?.recruiterId).toBe(keeper.id);
  });

  it("refuses to hand over to someone inactive", async () => {
    await ctx.db.user.update({ where: { id: ctx.keeper.id }, data: { isActive: false } });
    const res = await saveUser(
      EMPTY_FORM_STATE,
      form({ id: ctx.leaver.id, fullName: "Leaver", email: ctx.leaver.email, roleId: ctx.role.id, handoverTo: ctx.keeper.id }),
    );
    expect(res).toEqual({ error: "Pick an active person to hand over to." });
  });

  it("a client rename and deactivation shows up in the audit log", async () => {
    const res = await saveClient(EMPTY_FORM_STATE, form({ id: ctx.client.id, name: "Acme Corp" }));
    expect(res).toEqual({ ok: true });
    const log = await ctx.db.activity.findFirst({ orderBy: { createdAt: "desc" } });
    expect(log?.description).toBe("Renamed client Acme → Acme Corp · Deactivated client Acme Corp");
  });
});
