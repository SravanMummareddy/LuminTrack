import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedBasics } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return {
    prisma: real.testPrisma,
    isUniqueConstraintError: real.isUniqueConstraintError,
  };
});
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(),
  getCurrentUser: vi.fn(),
  getScopedPrisma: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));

import { saveRequirement, convertRequirementToSubmission } from "@/server/actions/requirements";
import { changeJobStatus } from "@/server/actions/jobs";
import { getFillStart } from "@/server/queries/jobs";
import { loadRequirementEdit } from "@/server/requirement-edit";
import { editBaseline } from "@/lib/edit-merge";
import { requireUser, getScopedPrisma } from "@/lib/session";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

describe.skipIf(!dbReachable)("editing and filling a requirement", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  let reqId: string;

  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    vi.mocked(requireUser).mockResolvedValue({
      ...ctx.user,
      permissions: ["requirement:manage", "job:edit_rates", "tier:full"],
    } as never);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    await ctx.db.job.update({ where: { id: ctx.job.id }, data: { sourceType: "NOT_SET" } });
    reqId = (
      await ctx.db.vendorRequirement.create({
        data: { jobId: ctx.job.id, createdById: ctx.user.id },
      })
    ).id;
  });

  /** The Edit form as it was when opened, plus what the user typed. */
  async function openForm() {
    const e = (await loadRequirementEdit(reqId))!;
    return (typed: Record<string, string>) => {
      const fd = new FormData();
      fd.set("requirementId", reqId);
      fd.set("baseline", editBaseline(e.editable));
      for (const [k, v] of Object.entries({ ...e.editable, ...typed })) fd.set(k, v);
      return fd;
    };
  }
  const job = () => ctx.db.job.findUniqueOrThrow({ where: { id: ctx.job.id } });
  const vpr = () => ctx.db.vendorRequirement.findUniqueOrThrow({ where: { id: reqId } });
  const status = (s: string, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("id", ctx.job.id);
    fd.set("status", s);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return changeJobStatus({}, fd);
  };

  it("saving a form opened before a close doesn't reopen it", async () => {
    const form = await openForm();
    await status("CLOSED");
    // Even a page from before this fix, which still posts the old status.
    expect((await saveRequirement({}, form({ notes: "late note", status: "OPEN" })))?.error).toBeUndefined();
    expect(await job()).toMatchObject({ status: "CLOSED", notes: "late note" });
    expect((await vpr()).status).toBe("CANCELLED");
  });

  it("keeps another person's change, and asks only when both changed one field", async () => {
    const a = await openForm();
    const b = await openForm();
    await saveRequirement({}, a({ billRate: "90" }));
    expect((await saveRequirement({}, b({ skills: "React" })))?.error).toBeUndefined();
    expect(Number((await vpr()).billRate)).toBe(90);
    expect((await job()).skills).toEqual(["React"]);

    const clash = await saveRequirement({}, b({ billRate: "95" }));
    expect(clash.editConflict).toEqual(["Bill rate"]);
    expect(clash.error).toContain("Test Admin");
    expect(Number((await vpr()).billRate)).toBe(90);

    await saveRequirement({}, b({ billRate: "95", overwrite: "1" }));
    expect(Number((await vpr()).billRate)).toBe(95);
    expect((await job()).skills).toEqual(["React"]);
  });

  it("refuses an edit while it's in trash", async () => {
    const form = await openForm();
    await ctx.db.job.update({ where: { id: ctx.job.id }, data: { deletedAt: new Date() } });
    expect((await saveRequirement({}, form({ title: "Changed" }))).error).toContain("trash");
    expect((await job()).title).toBe("Senior Engineer");
  });

  it("an open requirement accepts a candidate whatever its old inner status says", async () => {
    await ctx.db.vendorRequirement.update({ where: { id: reqId }, data: { status: "CONVERTED" } });
    const submit = () => {
      const fd = new FormData();
      const fields = { requirementId: reqId, candidateId: ctx.candidate.id, jobId: ctx.job.id, submittedById: ctx.user.id, resumeChoice: "none" };
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      return convertRequirementToSubmission({}, fd);
    };
    // It gets as far as the usual soft questions instead of "no longer accepts".
    expect((await submit()).pendingGates?.length).toBeGreaterThan(0);
    await ctx.db.job.update({ where: { id: ctx.job.id }, data: { status: "CLOSED" } });
    expect((await submit()).error).toContain("no longer accepting");
  });

  it("suggests the placement's start date for Mark filled, and saves it", async () => {
    expect(await getFillStart(ctx.job.id)).toEqual({ suggested: "", known: false, canEstimate: false });
    await ctx.db.submission.update({ where: { id: ctx.submission.id }, data: { status: "JOINED" } });
    await ctx.db.placement.create({
      data: {
        submissionId: ctx.submission.id,
        candidateId: ctx.candidate.id,
        jobId: ctx.job.id,
        startDate: new Date("2026-08-26T00:00:00Z"),
        billRate: 100,
        payRate: 80,
      },
    });
    const s = (await getFillStart(ctx.job.id))!;
    expect(s).toEqual({ suggested: "2026-08-26", known: true, canEstimate: true });
    expect((await status("FILLED", { startDate: s.suggested })).ok).toBe(true);
    expect(await job()).toMatchObject({ status: "FILLED", startDateEstimated: false });
    expect(await getFillStart(ctx.job.id)).toBeNull();
  });
});
