import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedPlacementScenario } from "./helpers";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, isUniqueConstraintError: real.isUniqueConstraintError };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getCurrentUser: vi.fn(), getScopedPrisma: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));

import { updatePlacement, extendPlacement, endPlacement, undoEndPlacement } from "@/server/actions/placements";
import { placementEditValues } from "@/server/queries/placements";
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
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!dbReachable)("placement safety", () => {
  let ctx: Awaited<ReturnType<typeof seedPlacementScenario>>;
  const row = () =>
    testPrisma.placement.findUniqueOrThrow({ where: { id: ctx.placement.id }, include: { candidate: true, extensions: true } });
  const end = (v: Record<string, string> = {}) =>
    endPlacement({}, form({ id: ctx.placement.id, endReason: "COMPLETED", endDate: day(0), ...v }));
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedPlacementScenario(testPrisma);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    vi.mocked(requireUser).mockResolvedValue(ctx.recruiterA as never);
  });

  it("refuses an end before the start, and a second end", async () => {
    expect((await end({ endDate: "2020-01-01" })).fieldErrors?.endDate).toMatch(/can't be before/);
    expect((await row()).status).toBe("ACTIVE");
    expect((await end()).ok).toBe(true);
    expect((await end({ endReason: "PERFORMANCE" })).error).toMatch(/already ended/);
    expect(await row()).toMatchObject({ status: "ENDED", endReason: "COMPLETED" });
  });

  it("a future end date plans the end; they stay placed", async () => {
    const res = await end({ endDate: day(20) });
    expect(res.toast?.title).toMatch(/^Ends /);
    const p = await row();
    expect(p).toMatchObject({ status: "ACTIVE", endReason: "COMPLETED" });
    expect(p.candidate.status).toBe("PLACED");
    const todos = await getPendingTodos(ctx.db as never, [ctx.recruiterA.id], { canSensitive: false });
    expect(todos.find((t) => t.kind === "placement_ending")?.primary).toMatch(/set to end/);
    // Extending replaces the plan.
    await extendPlacement({}, form({ id: p.id, startDate: day(20), endDate: day(200) }));
    expect(await row()).toMatchObject({ status: "EXTENDED", endReason: null });
  });

  it("undo puts it back as it was", async () => {
    await testPrisma.placement.update({ where: { id: ctx.placement.id }, data: { endDate: new Date(`${day(90)}T00:00:00Z`) } });
    await end({ endReason: "RESIGNED" });
    expect((await row()).candidate.status).toBe("AVAILABLE");
    expect((await undoEndPlacement(ctx.placement.id)).ok).toBe(true);
    const p = await row();
    expect(p).toMatchObject({ status: "ACTIVE", endReason: null });
    expect(p.endDate?.toISOString().slice(0, 10)).toBe(day(90));
    expect(p.candidate.status).toBe("PLACED");
    expect((await undoEndPlacement(ctx.placement.id)).error).toMatch(/isn't ended/);
  });

  it("an older copy of the edit form keeps the other person's change", async () => {
    const p = await row();
    const v = placementEditValues(p, true);
    const save = (typed: Record<string, string>) =>
      updatePlacement({}, form({ id: p.id, baseline: editBaseline(v), ...v, ...typed }));
    expect((await save({ clientPoNumber: "PO-1", clientPoNumber__na: "" })).ok).toBe(true);
    expect((await save({ remarks: "mine" })).ok).toBe(true);
    expect(await row()).toMatchObject({ clientPoNumber: "PO-1", remarks: "mine" });
    expect((await save({ clientPoNumber: "PO-2", clientPoNumber__na: "" })).editConflict).toEqual(["Client PO #"]);
  });

  it("edit date rules", async () => {
    const p = await row();
    const v = placementEditValues(p, true);
    const save = (typed: Record<string, string>) =>
      updatePlacement({}, form({ id: p.id, baseline: editBaseline(v), ...v, ...typed }));
    expect((await save({ endDate: "2020-01-01", endDate__na: "" })).fieldErrors?.endDate).toMatch(/before the start/);
    await end({ endDate: day(0) });
    const v2 = placementEditValues(await row(), true);
    const r = await updatePlacement({}, form({ id: p.id, baseline: editBaseline(v2), ...v2, endDate: "", endDate__na: "1" }));
    expect(r.fieldErrors?.endDate).toMatch(/keeps its end date/);
  });

  it("extension rate changes are logged", async () => {
    await extendPlacement({}, form({ id: ctx.placement.id, startDate: day(10), endDate: day(100), newBillRate: "100" }));
    const log = await testPrisma.activity.findFirst({ where: { action: "PLACEMENT_EXTENDED" } });
    expect(log?.description).toContain("bill rate $90.00 → $100.00");
  });

  it("an unrelated recruiter's edit form leaves the rates alone", async () => {
    vi.mocked(requireUser).mockResolvedValue(ctx.recruiterB as never);
    const p = await row();
    const v = placementEditValues(p, false);
    expect((await updatePlacement({}, form({ id: p.id, baseline: editBaseline(v), ...v, remarks: "x" }))).ok).toBe(true);
    expect(Number((await row()).billRate)).toBe(90);
  });
});
