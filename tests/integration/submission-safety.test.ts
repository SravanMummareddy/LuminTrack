import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedBasics } from "./helpers";
import type { SubmissionStatus } from "@/generated/prisma/enums";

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

import { changeSubmissionStatus, updateSubmission } from "@/server/actions/submissions";
import {
  getSubmissionForEdit,
  listSubmissions,
  submissionEditValues,
} from "@/server/queries/submissions";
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
  for (const [k, x] of Object.entries(v)) fd.set(k, x);
  return fd;
};

describe.skipIf(!dbReachable)("submission safety", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    vi.mocked(requireUser).mockResolvedValue({ ...ctx.user, permissions: [] } as never);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
  });
  const change = (status: string, extra: Record<string, string> = {}) =>
    changeSubmissionStatus({}, form({ id: ctx.submission.id, status, ...extra }));
  const put = (status: SubmissionStatus) =>
    ctx.db.submission.update({ where: { id: ctx.submission.id }, data: { status } });
  const row = () => ctx.db.submission.findUniqueOrThrow({ where: { id: ctx.submission.id } });

  it("rejecting someone who joined is refused and leaves the placement alone", async () => {
    await put("OFFER_ACCEPTED");
    expect((await change("JOINED", { actualJoinDate: "2026-07-20" })).ok).toBe(true);
    for (const s of ["REJECTED", "ON_HOLD"])
      expect((await change(s)).error).toContain("already joined");
    expect((await row()).status).toBe("JOINED");
    expect(await ctx.db.placement.findMany()).toMatchObject([{ status: "ACTIVE" }]);
  });

  it("offers can't follow Submitted, Rejected or On hold", async () => {
    for (const s of ["SUBMITTED", "REJECTED", "ON_HOLD", "BACKED_OUT"] as const) {
      await put(s);
      expect((await change("OFFER_RELEASED")).error).toContain("selected");
      expect((await row()).status).toBe(s);
    }
  });

  it("an out-of-date page can't undo a rejection", async () => {
    await change("REJECTED", { from: "SELECTED", note: "client said no" });
    const res = await change("REJECTED", { from: "SELECTED" });
    expect(res.error).toBeTruthy();
    const stale = await change("OFFER_RELEASED", { from: "SELECTED" });
    expect(stale.error).toBe(
      "Test Admin changed this to Rejected since you opened it. Check it, then try again.",
    );
    expect((await row()).status).toBe("REJECTED");
  });

  it("two status changes at the same instant: only one lands", async () => {
    const res = await Promise.all([
      change("OFFER_RELEASED", { from: "SELECTED" }),
      change("REJECTED", { from: "SELECTED" }),
    ]);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(await ctx.db.activity.count({ where: { submissionId: ctx.submission.id } })).toBe(1);
  });

  it("two editors keep each other's changes; the same field asks", async () => {
    const values = submissionEditValues((await getSubmissionForEdit(ctx.submission.id))!, false);
    const save = (typed: Record<string, string>) =>
      updateSubmission({}, form({ id: ctx.submission.id, baseline: editBaseline(values), ...values, ...typed }));
    await save({ billRate: "88" });
    await save({ submissionNotes: "my note" });
    expect(Number((await row()).billRate)).toBe(88);
    expect((await row()).submissionNotes).toBe("my note");

    // Rate prompt first, then the clash — the reason must survive both.
    expect((await save({ billRate: "95", payRate: "99" })).needsConfirm).toBe("rate_chain");
    const clash = await save({ billRate: "95", payRate: "99", rateOverrideReason: "agreed" });
    expect(clash.editConflict).toEqual(["Bill rate"]);
    await save({ billRate: "95", payRate: "99", rateOverrideReason: "agreed", overwrite: "1" });
    expect(Number((await row()).billRate)).toBe(95);
    expect((await row()).submissionNotes).toBe("my note");
  });

  it("search finds the SUB id, client and vendor", async () => {
    const { seq } = await row();
    const find = async (q: string) => (await listSubmissions({ q })).total;
    for (const q of [`SUB-${seq}`, `sub-00${seq}`, String(seq), "test client", "Test Vendor"])
      expect(await find(q), q).toBe(1);
    for (const q of [`VPR-${seq}`, "SUB-99999999999", "nobody"]) expect(await find(q), q).toBe(0);
  });
});
