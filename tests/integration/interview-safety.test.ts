import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedBasics } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(),
  getCurrentUser: vi.fn(),
  getScopedPrisma: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/server/page-size", () => ({ listPageSize: async () => 25 }));

import { createInterviewRound, logInterviewResult, updateInterviewRound } from "@/server/actions/interviews";
import { listInterviews, listInterviewsSchedule, roundEditValues } from "@/server/queries/interviews";
import { getPendingTodos } from "@/server/pending";
import { editBaseline } from "@/lib/edit-merge";
import { requireUser, getScopedPrisma } from "@/lib/session";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

const form = (v: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, x] of Object.entries(v)) if (x) fd.set(k, x);
  return fd;
};
const DAY = 86_400_000;

describe.skipIf(!dbReachable)("interview safety", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  let submissionId: string;
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    vi.mocked(requireUser).mockResolvedValue(ctx.user as never);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    submissionId = (
      await ctx.db.submission.create({
        data: { candidateId: ctx.candidate.id, jobId: ctx.job.id, submittedById: ctx.user.id, status: "CLIENT_INTERVIEW" },
      })
    ).id;
  });
  const round = (o = {}) =>
    ctx.db.interviewRound.create({
      data: {
        submissionId, roundOrder: 1, roundName: "Tech", interviewType: "CLIENT_INTERVIEW", interviewMode: "PHONE",
        scheduledAt: new Date(Date.now() - DAY), scheduledTimezone: "America/New_York", updatedById: ctx.user.id, ...o,
      },
    });
  const row = (id: string) => ctx.db.interviewRound.findUniqueOrThrow({ where: { id } });
  const status = async () => (await ctx.db.submission.findUniqueOrThrow({ where: { id: submissionId } })).status;
  const log = (roundId: string, result: string, openedResult = "WAITING") =>
    logInterviewResult({}, form({ roundId, result, openedResult, feedback: "Great", reason: "r" }));

  it("saving an older copy doesn't undo a logged result", async () => {
    const r = await round({ notes: "dial 4455" });
    const v = roundEditValues(r);
    const save = (typed: Record<string, string>) =>
      updateInterviewRound({}, form({ id: r.id, submissionId, baseline: editBaseline(v), ...v, ...typed }));
    await log(r.id, "SELECTED");
    expect((await save({ roundName: "Tech 1" })).ok).toBe(true);
    expect(await row(r.id)).toMatchObject({ roundName: "Tech 1", result: "SELECTED", feedback: "Great", notes: "dial 4455" });
    expect(await status()).toBe("SELECTED");

    expect((await save({ result: "REJECTED", feedback: "No", feedback__na: "" })).editConflict).toEqual(["Result", "Feedback"]);
    expect(await status()).toBe("SELECTED");
  });

  it("an untouched save changes nothing, even with odd seconds on the time", async () => {
    const r = await round({ scheduledAt: new Date("2026-12-01T15:00:27.123Z"), supportNeeded: true });
    const v = roundEditValues(r);
    await updateInterviewRound({}, form({ id: r.id, submissionId, baseline: editBaseline(v), ...v }));
    const { updatedAt: _a, ...before } = r;
    const { updatedAt: _b, ...after } = await row(r.id);
    expect(after).toEqual(before);
    expect(await ctx.db.activity.count({ where: { interviewRoundId: r.id } })).toBe(0);
  });

  it("two people logging the same round: the second is told", async () => {
    const r = await round();
    await log(r.id, "SELECTED");
    expect((await log(r.id, "REJECTED")).error).toContain('already logged this as "Selected"');
    expect(await status()).toBe("SELECTED");
  });

  it("rounds on closed submissions or for people in trash leave the agenda, not the list", async () => {
    await round();
    const count = async () => [(await listInterviewsSchedule({})).total, (await listInterviews({})).total];
    expect(await count()).toEqual([1, 1]);
    await ctx.db.submission.update({ where: { id: submissionId }, data: { status: "REJECTED" } });
    expect(await count()).toEqual([0, 1]);
    await ctx.db.submission.update({ where: { id: submissionId }, data: { status: "CLIENT_INTERVIEW" } });
    await ctx.db.candidate.update({ where: { id: ctx.candidate.id }, data: { deletedAt: new Date() } });
    expect(await count()).toEqual([0, 1]);
  });

  it("the next-round reminder goes once that round is booked", async () => {
    const kinds = async () =>
      (await getPendingTodos(ctx.db as never, [ctx.user.id], { canSensitive: false })).filter(
        (i) => i.kind === "round_next",
      ).length;
    await round({ result: "NEED_ANOTHER_ROUND" });
    expect(await kinds()).toBe(1);
    await createInterviewRound({}, form({
      submissionId, roundName: "R2", interviewType: "FINAL_ROUND", result: "WAITING", interviewerName__na: "1",
      interviewMode: "PHONE", scheduledAt: new Date(Date.now() + 6 * DAY).toISOString(), scheduledTimezone: "America/New_York",
    }));
    expect(await kinds()).toBe(0);
  });

  it("booking someone twice at the same time asks first", async () => {
    const at = Date.now() + 6 * DAY;
    await round({ scheduledAt: new Date(at) });
    const base = await ctx.db.job.findUniqueOrThrow({ where: { id: ctx.job.id } });
    const other = await ctx.db.job.create({
      data: { title: "Second", clientId: base.clientId, vendorId: base.vendorId, createdById: ctx.user.id },
    });
    const sub2 = await ctx.db.submission.create({
      data: { candidateId: ctx.candidate.id, jobId: other.id, submittedById: ctx.user.id, status: "RESUME_PICKED" },
    });
    const book = (ms: number, extra = {}) =>
      createInterviewRound({}, form({
        submissionId: sub2.id, roundName: "Clash", interviewType: "CLIENT_INTERVIEW", result: "WAITING", interviewerName__na: "1",
        interviewMode: "PHONE", scheduledAt: new Date(ms).toISOString(), scheduledTimezone: "America/New_York", ...extra,
      }));
    const n = () => ctx.db.interviewRound.count({ where: { submissionId: sub2.id } });
    expect((await book(at + 30 * 60_000)).clash).toMatch(/already has an interview on .* E[SD]T, with .*\(SUB-/);
    expect(await n()).toBe(0);
    expect((await book(at + 2 * 3_600_000)).clash).toBeUndefined();
    expect((await book(at, { clashOk: "1" })).ok).toBe(true);
    expect(await n()).toBe(2);
    // A closed submission's round doesn't count.
    await ctx.db.interviewRound.deleteMany({ where: { submissionId: sub2.id } });
    await ctx.db.submission.update({ where: { id: submissionId }, data: { status: "REJECTED" } });
    expect((await book(at)).clash).toBeUndefined();
  });

  it("rejecting through Edit needs a reason, and keeps it", async () => {
    const r = await round();
    const v = roundEditValues(r);
    const save = (reason: string) =>
      updateInterviewRound({}, form({ id: r.id, submissionId, baseline: editBaseline(v), ...v, result: "REJECTED", feedback: "No", feedback__na: "", reason }));
    expect((await save("")).fieldErrors?.reason).toBeTruthy();
    expect(await status()).toBe("CLIENT_INTERVIEW");
    expect((await save("Too junior")).ok).toBe(true);
    expect(await status()).toBe("REJECTED");
    expect(JSON.stringify(await ctx.db.submission.findUnique({ where: { id: submissionId } }))).toContain("Too junior");
  });
});
