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
const files = vi.hoisted(() => ({ zip: null as Buffer | null }));
vi.mock("@vercel/blob", () => ({
  put: vi.fn(async (pathname: string, body: Buffer) => {
    files.zip = body;
    return { pathname };
  }),
  del: vi.fn(),
  get: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/server/page-size", () => ({ listPageSize: async () => 25 }));

import JSZip from "jszip";
import {
  addCandidateToBench,
  createBenchConsultant,
  remarketConsultant,
  updateBenchConsultant,
} from "@/server/actions/bench-consultants";
import { benchEditValues, getBenchConsultantForEdit } from "@/server/queries/bench-consultants";
import { hardEraseCandidate } from "@/server/candidate-erase";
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

describe.skipIf(!dbReachable)("bench safety", () => {
  let ctx: Awaited<ReturnType<typeof seedBasics>>;
  let id: string;
  let candidateId: string;
  const as = (permissions: string[]) =>
    vi.mocked(requireUser).mockResolvedValue({ ...ctx.user, permissions } as never);
  beforeEach(async () => {
    await truncateAll(testPrisma);
    ctx = await seedBasics(testPrisma);
    as(["bench:view_credentials"]);
    vi.mocked(getScopedPrisma).mockResolvedValue(ctx.db as never);
    candidateId = ctx.candidate.id;
    await ctx.db.candidate.update({
      where: { id: candidateId },
      data: { currentLocation: "Dallas, TX", workAuthorization: "H-1B", technology: "Java" },
    });
    id = (
      await ctx.db.benchConsultant.create({
        data: {
          candidateId,
          fullName: "Test Candidate",
          email: "t@x.test",
          phone: "9195550100",
          currentLocation: "Dallas, TX",
          workAuthorization: "H-1B",
          mVisa: "H-1B",
          marketingExpYears: 8,
          skills: ["Java", "Kafka"],
          reference: "Priya",
          company: "Acme",
          projectType: "Contract",
          leastRateC2C: 60,
          callType: "C2C",
          payrollType: "C2C",
          relocation: true,
          relocationCities: "Austin",
          marketingStartDate: new Date("2026-12-01"),
          marketingEmail: "login@x.test",
          marketingPassword: "seed-value",
          marketingNumber: "123",
          notes: "stored",
          createdById: ctx.user.id,
        },
      })
    ).id;
  });
  const row = () => ctx.db.benchConsultant.findUniqueOrThrow({ where: { id } });
  const cand = () => ctx.db.candidate.findUniqueOrThrow({ where: { id: candidateId } });
  const opened = async (creds = true) =>
    benchEditValues((await getBenchConsultantForEdit(id))!, creds);
  const save = (v: Record<string, string>, typed: Record<string, string>) =>
    updateBenchConsultant({}, form({ id, reference: "Priya", baseline: editBaseline(v), ...v, ...typed }));

  it("two editors keep each other's changes; the same field asks; nothing changed logs nothing", async () => {
    const v = await opened();
    expect(await save(v, {})).toBeUndefined();
    expect(await ctx.db.activity.count({ where: { benchConsultantId: id } })).toBe(0);
    await save(v, { company: "Globex", leastRateC2C: "", leastRateC2C__na: "1" });
    await save(v, { notes: "mine" });
    expect(await row()).toMatchObject({ company: "Globex", leastRateC2C: null, notes: "mine", marketingPassword: "seed-value", relocationCities: "Austin", reference: "Priya" });
    expect((await save(v, { company: "Initech" })).editConflict).toEqual(["Company"]);
    await save(v, { company: "Initech", overwrite: "1" });
    expect(await row()).toMatchObject({ company: "Initech", notes: "mine" });
  });

  it("a user who can't see the login neither wipes nor conflicts on it", async () => {
    as([]);
    await save(await opened(false), { notes: "x" });
    expect(await row()).toMatchObject({ notes: "x", marketingEmail: "login@x.test", marketingPassword: "seed-value" });
  });

  it("the bench's old copy doesn't undo a newer candidate location", async () => {
    await ctx.db.candidate.update({ where: { id: candidateId }, data: { currentLocation: "Boston, MA" } });
    await save(await opened(), { notes: "x" });
    expect((await cand()).currentLocation).toBe("Boston, MA");
    await save(await opened(), { currentLocation: "Reno, NV" });
    expect((await cand()).currentLocation).toBe("Reno, NV");
  });

  it("a huge rate is a message, not a crash", async () => {
    expect((await save(await opened(), { leastRateC2C: "99999999999" })).fieldErrors?.leastRateC2C).toContain("too high");
  });

  it("re-adding someone saves what was typed and keeps what was left blank", async () => {
    await ctx.db.benchConsultant.update({ where: { id }, data: { marketingStatus: "INACTIVE" } });
    const { marketingEmail: _e, marketingPassword: _p, marketingNumber: _n, ...v } = await opened();
    await createBenchConsultant({}, form({ ...v, candidateId, marketingStatus: "PAUSED", company: "NewCo", leastRateC2C: "75", notes: "", credentials__na: "1" }));
    const r = await row();
    expect(r).toMatchObject({ marketingStatus: "PAUSED", company: "NewCo", notes: "stored", marketingPassword: "seed-value" });
    expect(Number(r.leastRateC2C)).toBe(75);
  });

  it("deactivated or trashed people can't go on the bench", async () => {
    await ctx.db.benchConsultant.update({ where: { id }, data: { marketingStatus: "INACTIVE" } });
    await ctx.db.candidate.update({ where: { id: candidateId }, data: { isActive: false } });
    await remarketConsultant(form({ id }));
    await addCandidateToBench(form({ candidateId }));
    const v = await opened();
    expect((await save(v, { marketingStatus: "ACTIVE" })).error).toContain("deactivated");
    expect((await createBenchConsultant({}, form({ ...v, candidateId, marketingStatus: "ACTIVE" }))).error).toContain("deactivated");
    expect((await row()).marketingStatus).toBe("INACTIVE");
    await save(v, { notes: "still editable" });
    expect((await row()).notes).toBe("still editable");
    await ctx.db.candidate.update({ where: { id: candidateId }, data: { deletedAt: new Date() } });
    expect((await save(v, { notes: "x" })).error).toContain("trash");
  });

  it("erasing someone clears the bench copy, after backing it up without the password", async () => {
    await hardEraseCandidate(ctx.db as never, candidateId, ctx.user.id);
    expect(await row()).toMatchObject({
      marketingStatus: "INACTIVE", email: null, phone: null, notes: null, company: null, skills: [],
      reference: null, currentLocation: null, marketingEmail: null, marketingPassword: null, marketingNumber: null,
    });
    const saved = await (await JSZip.loadAsync(files.zip!)).file("bench.json")!.async("string");
    expect(saved).toContain("9195550100");
    expect(saved).not.toContain("seed-value");
  });

  it("nobody picks Placed by hand, but a placed person can be edited and marketed again", async () => {
    const v = await opened();
    expect((await save(v, { marketingStatus: "PLACED" })).fieldErrors?.marketingStatus).toContain("offer");
    expect((await row()).marketingStatus).toBe("ACTIVE");
    await ctx.db.benchConsultant.update({ where: { id }, data: { marketingStatus: "PLACED" } });
    await save(await opened(), { notes: "still placed" });
    expect(await row()).toMatchObject({ marketingStatus: "PLACED", notes: "still placed" });
    await save(await opened(), { marketingStatus: "ACTIVE" });
    expect((await row()).marketingStatus).toBe("ACTIVE");
  });
});
