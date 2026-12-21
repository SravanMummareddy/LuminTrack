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

import { bulkArchiveCandidates, updateCandidate } from "@/server/actions/candidates";
import { addCandidateToBench } from "@/server/actions/bench-consultants";
import { candidateEditValues, getCandidateForEdit, listCandidates } from "@/server/queries/candidates";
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

describe.skipIf(!dbReachable)("candidate safety", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  let id: string;
  let otherId: string;
  const person = (first: string, last: string, extra: object = {}) =>
    ctx.db.candidate.create({
      data: {
        firstName: first,
        lastName: last,
        fullName: `${first} ${last}`,
        email: `${first}@x.test`.toLowerCase(),
        phone: "9195550100",
        currentLocation: "Dallas, TX",
        workAuthorization: "H-1B",
        technology: "Java",
        totalExperienceYears: 8,
        discipline: "IT",
        source: "Referral",
        skills: ["Java", "Kubernetes"],
        createdById: ctx.user.id,
        ...extra,
      },
    });
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    vi.mocked(requireUser).mockResolvedValue({ ...ctx.user, permissions: [] } as never);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    id = (await person("Priya", "Rao")).id;
    otherId = (await person("Daniel", "Ortiz", { phone: "(555) 010-2233" })).id;
  });
  const row = (x = id) => ctx.db.candidate.findUniqueOrThrow({ where: { id: x } });
  const opened = async () => candidateEditValues((await getCandidateForEdit(id))!);
  const save = (values: Record<string, string>, typed: Record<string, string>) =>
    updateCandidate({}, form({ id, source: "Referral", baseline: editBaseline(values), ...values, ...typed }));

  it("the same phone in another format is caught, and accepting it is per person", async () => {
    const v = await opened();
    const res = await save(v, { phone: "+1 555.010.2233" });
    expect(res).toMatchObject({ needsConfirm: true, duplicates: [{ id: otherId, fullName: "Daniel Ortiz" }] });
    expect((await row()).phone).toBe("9195550100");
    expect((await save(v, { phone: "+1 555.010.2233", confirmed: "someone-else" })).needsConfirm).toBe(true);
    await save(v, { phone: "+1 555.010.2233", confirmed: otherId });
    expect((await row()).phone).toBe("+1 555.010.2233");
  });

  it("two editors keep each other's changes; the same field asks", async () => {
    const v = await opened();
    await save(v, { phone: "9195550199", isWorking: "on", currentCompany: "Oracle", workingType: "C2C" });
    await save(v, { notes: "mine" });
    expect(await row()).toMatchObject({ phone: "9195550199", notes: "mine", isWorking: true, currentCompany: "Oracle", isActive: true });
    expect((await save(v, { phone: "9195550177" })).editConflict).toEqual(["Phone"]);
    await save(v, { phone: "9195550177", overwrite: "1" });
    expect(await row()).toMatchObject({ phone: "9195550177", notes: "mine" });
  });

  it("an untouched save changes and logs nothing; a discipline change is logged", async () => {
    await ctx.db.candidate.update({ where: { id }, data: { lastContactedAt: new Date("2026-12-01T15:04:05.678Z") } });
    await save(await opened(), {});
    expect(await ctx.db.activity.count({ where: { candidateId: id } })).toBe(0);
    await save(await opened(), { discipline: "NON_IT" });
    expect((await ctx.db.activity.findFirstOrThrow({ where: { candidateId: id } })).description).toContain("discipline");
  });

  it("trashed and erased people can't be edited", async () => {
    const v = await opened();
    await ctx.db.candidate.update({ where: { id }, data: { deletedAt: new Date() } });
    expect((await save(v, { notes: "x" })).error).toContain("trash");
    await ctx.db.candidate.update({ where: { id }, data: { erasedAt: new Date() } });
    expect((await save(v, { notes: "x" })).error).toContain("erased");
  });

  it("search finds ID, email, phone, skill and either name order", async () => {
    const { seq } = await row();
    const find = async (q: string) => (await listCandidates({ q })).rows.map((r) => r.id);
    for (const q of [`CAND-${seq}`, "priya@x.test", "(919) 555-0100", "555-0100", "rao priya", "Priya R"])
      expect(await find(q), q).toEqual([id]);
    expect((await find("kubern")).sort()).toEqual([id, otherId].sort());
    expect(await find("kubern, ortiz")).toEqual([otherId]);
    for (const q of ["SUB-1", "nobody", "99999999999"]) expect(await find(q), q).toEqual([]);
  });

  it("Do not contact comes off the bench and can't go back on", async () => {
    await addCandidateToBench(form({ candidateId: id }));
    const bench = async () => (await ctx.db.benchConsultant.findUnique({ where: { candidateId: id } }))?.marketingStatus;
    expect(await bench()).toBe("ACTIVE");
    await save(await opened(), { status: "DO_NOT_CONTACT" });
    expect(await bench()).toBe("INACTIVE");
    await addCandidateToBench(form({ candidateId: id }));
    expect(await bench()).toBe("INACTIVE");
  });

  it("recruiters can't bulk archive", async () => {
    const fd = form({ ids: id });
    vi.mocked(requireUser).mockResolvedValue({ ...ctx.user, role: "RECRUITER", permissions: [] } as never);
    await bulkArchiveCandidates(fd);
    expect((await row()).isActive).toBe(true);
    vi.mocked(requireUser).mockResolvedValue({ ...ctx.user, permissions: ["tier:full"] } as never);
    await bulkArchiveCandidates(fd);
    expect((await row()).isActive).toBe(false);
  });
});
