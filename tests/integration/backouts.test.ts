import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedBasics } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getCurrentUser: vi.fn(), getScopedPrisma: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/server/page-size", () => ({ listPageSize: async () => 25 }));

import { bulkChangeSubmissionStatus, changeSubmissionStatus } from "@/server/actions/submissions";
import { changeStartDate, undoBackout } from "@/server/actions/backouts";
import { countPlacementViews, listDeals } from "@/server/queries/placements";
import { requireUser, getScopedPrisma } from "@/lib/session";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

const iso = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe.skipIf(!dbReachable)("backouts — real DB", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  const set = (id: string, status: string, extra: Record<string, string> = {}) =>
    changeSubmissionStatus({}, form({ id, status, ...extra }));
  const join = (id: string, date = iso(10)) => set(id, "JOINED", { actualJoinDate: date });
  const backOut = (id: string, by = "CANDIDATE", why = "ANOTHER_OFFER") =>
    set(id, "BACKED_OUT", { backedOutBy: by, backoutReason: why, backedOutAt: iso(0), note: "n" });
  const sub = (id = ctx.submission.id) =>
    testPrisma.submission.findUniqueOrThrow({ where: { id }, include: { placement: true, candidate: true, job: true } });
  const fill = (positions?: number) =>
    ctx.db.job.update({ where: { id: ctx.job.id }, data: { status: "FILLED", positions } });
  const secondSub = async (jobId = ctx.job.id, candidateId?: string) => {
    const cand =
      candidateId ??
      (await ctx.db.candidate.create({ data: { fullName: "Second", createdById: ctx.user.id } })).id;
    return ctx.db.submission.create({
      data: { status: "SELECTED", candidateId: cand, jobId, submittedById: ctx.user.id },
    });
  };
  const bench = () =>
    ctx.db.benchConsultant.create({
      data: { fullName: "B", marketingStatus: "ACTIVE", candidateId: ctx.candidate.id, createdById: ctx.user.id },
    });
  const benchStatus = async () =>
    (await testPrisma.benchConsultant.findUniqueOrThrow({ where: { candidateId: ctx.candidate.id } })).marketingStatus;

  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    vi.mocked(requireUser).mockResolvedValue(ctx.user as never);
  });

  it("refuses a backout without who and why", async () => {
    const res = await set(ctx.submission.id, "BACKED_OUT");
    expect(res.error).toMatch(/who backed out/i);
    expect((await sub()).status).toBe("SELECTED");
  });

  it("Joined, then backs out before day one: keeps the start date, frees the person", async () => {
    await join(ctx.submission.id);
    const start = (await sub()).placement!.startDate;
    expect(await countPlacementViews({})).toEqual({ active: 0, starting: 1, backed_out: 0, ended: 0 });

    expect((await backOut(ctx.submission.id)).ok).toBe(true);
    const s = await sub();
    expect(s.placement).toMatchObject({ status: "BACKED_OUT", startDate: start, endDate: null, endReason: null });
    expect(s).toMatchObject({ backedOutBy: "CANDIDATE", backoutReason: "ANOTHER_OFFER", backoutNote: "n", backedOutFrom: "JOINED" });
    expect(s.candidate.status).toBe("AVAILABLE");
    expect(await countPlacementViews({})).toEqual({ active: 0, starting: 0, backed_out: 1, ended: 0 });
    const { rows } = await listDeals({}, "backed_out");
    expect(rows[0].dueDate).toEqual(start);
  });

  it("Undo puts everything back exactly as it was, once", async () => {
    await bench();
    await join(ctx.submission.id);
    const before = await sub();
    await backOut(ctx.submission.id);
    expect(await benchStatus()).toBe("ACTIVE");

    expect((await undoBackout(ctx.submission.id)).ok).toBe(true);
    const s = await sub();
    expect(s).toMatchObject({ status: "JOINED", backedOutBy: null, backoutReason: null, backedOutAt: null, backedOutFrom: null });
    expect(s.placement).toMatchObject({ status: "ACTIVE", startDate: before.placement!.startDate });
    expect(s.candidate.status).toBe("PLACED");
    expect(await benchStatus()).toBe("PLACED");
    expect((await undoBackout(ctx.submission.id)).error).toBeTruthy();
  });

  it("reopens a Filled requirement, but marks it Cancelled when the position is gone", async () => {
    await join(ctx.submission.id);
    await fill();
    await backOut(ctx.submission.id);
    expect((await sub()).job.status).toBe("OPEN");

    await undoBackout(ctx.submission.id);
    await fill();
    await backOut(ctx.submission.id, "CLIENT", "POSITION_CANCELLED");
    expect((await sub()).job.status).toBe("CANCELLED");
  });

  it("two seats, one backs out: reopens; one seat already refilled: stays Filled", async () => {
    const other = await secondSub();
    await join(ctx.submission.id);
    await join(other.id);
    await fill(2);
    await backOut(ctx.submission.id);
    expect((await sub()).job.status).toBe("OPEN");

    await undoBackout(ctx.submission.id);
    await fill(1);
    await backOut(ctx.submission.id);
    expect((await sub()).job.status).toBe("FILLED");
  });

  it("leaves an Open requirement and other people's seats alone when the position is gone", async () => {
    await join(ctx.submission.id);
    await backOut(ctx.submission.id, "VENDOR", "LOST_REQUIREMENT");
    expect((await sub()).job.status).toBe("OPEN");
  });

  it("someone we've placed elsewhere stays placed and off the bench", async () => {
    await bench();
    const job2 = await ctx.db.job.create({
      data: { title: "Other", clientId: ctx.client.id, vendorId: ctx.vendor.id, createdById: ctx.user.id },
    });
    const other = await secondSub(job2.id, ctx.candidate.id);
    await set(ctx.submission.id, "OFFER_ACCEPTED", { expectedJoinDate: iso(5) });
    await join(other.id);
    await backOut(ctx.submission.id);
    expect(await benchStatus()).toBe("PLACED");
    expect((await sub()).candidate.status).toBe("PLACED");
  });

  it("refuses once the placement was extended or ended", async () => {
    await join(ctx.submission.id, iso(-60));
    for (const status of ["EXTENDED", "ENDED", "TERMINATED"] as const) {
      await ctx.db.placement.updateMany({ data: { status } });
      expect((await backOut(ctx.submission.id)).error).toBeTruthy();
      expect((await sub()).status).toBe("JOINED");
    }
  });

  it("moved off Joined first, then backed out: the placement still ends as Backed out", async () => {
    await join(ctx.submission.id);
    await set(ctx.submission.id, "OFFER_ACCEPTED", { note: "not joined yet", expectedJoinDate: iso(5) });
    expect((await sub()).placement!.status).toBe("TERMINATED");
    await backOut(ctx.submission.id);
    expect((await sub()).placement).toMatchObject({ status: "BACKED_OUT", endReason: null, endDate: null });
  });

  it("never relabels a termination somebody recorded", async () => {
    await join(ctx.submission.id, iso(-60));
    await ctx.db.placement.updateMany({ data: { status: "TERMINATED", endReason: "RESIGNED" } });
    await set(ctx.submission.id, "OFFER_ACCEPTED", { note: "x", expectedJoinDate: iso(5) });
    await backOut(ctx.submission.id);
    expect((await sub()).placement).toMatchObject({ status: "TERMINATED", endReason: "RESIGNED" });
  });

  it("backs out, then joins later after all: same placement, new start date", async () => {
    await join(ctx.submission.id, iso(3));
    await backOut(ctx.submission.id);
    const later = iso(20);
    expect((await join(ctx.submission.id, later)).ok).toBe(true);
    const s = await sub();
    expect(s.placement!.status).toBe("ACTIVE");
    expect(s.placement!.startDate.toISOString().slice(0, 10)).toBe(later);
    expect(s.backedOutBy).toBeNull();
  });

  it("a slipped start moves the date on an offer and on a placement, and nothing else", async () => {
    await set(ctx.submission.id, "OFFER_ACCEPTED", { expectedJoinDate: iso(-2) });
    expect((await listDeals({}, "starting")).rows[0].overdue).toBe(true);
    expect((await changeStartDate(ctx.submission.id, iso(7))).ok).toBe(true);
    expect((await listDeals({}, "starting")).rows[0]).toMatchObject({ overdue: false, status: "OFFER_ACCEPTED" });

    await join(ctx.submission.id, iso(7));
    await changeStartDate(ctx.submission.id, iso(9));
    expect((await sub()).placement!.startDate.toISOString().slice(0, 10)).toBe(iso(9));

    await backOut(ctx.submission.id);
    expect((await changeStartDate(ctx.submission.id, iso(9))).error).toBeTruthy();
    expect((await changeStartDate(ctx.submission.id, "garbage")).error).toBeTruthy();
  });

  it("bulk needs who and why, and skips people already joined", async () => {
    const joined = await secondSub();
    await join(joined.id);
    const fd = form({ status: "BACKED_OUT" });
    fd.append("ids", ctx.submission.id);
    fd.append("ids", joined.id);
    expect((await bulkChangeSubmissionStatus(fd)).error).toBeTruthy();
    fd.set("backedOutBy", "CLIENT");
    fd.set("backoutReason", "CHOSE_SOMEONE_ELSE");
    fd.set("backedOutAt", iso(0));
    expect(await bulkChangeSubmissionStatus(fd)).toEqual({ changed: 1, skipped: 1 });
    expect(await sub()).toMatchObject({ status: "BACKED_OUT", backedOutBy: "CLIENT", backedOutFrom: "SELECTED" });
    expect((await sub(joined.id)).status).toBe("JOINED");
  });

  it("offers Submit another only while the requirement is open", async () => {
    await ctx.db.vendorRequirement.create({ data: { jobId: ctx.job.id, createdById: ctx.user.id } });
    await backOut(ctx.submission.id);
    expect((await listDeals({}, "backed_out")).rows[0].refillHref).toMatch(/\/convert$/);
    await ctx.db.job.update({ where: { id: ctx.job.id }, data: { status: "CLOSED" } });
    expect((await listDeals({}, "backed_out")).rows[0].refillHref).toBeNull();
  });
});
