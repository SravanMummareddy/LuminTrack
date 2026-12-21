import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedOrg } from "./helpers";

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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { quickAddUser, saveUser } from "@/server/actions/users";
import { saveRole } from "@/server/actions/roles";
import { requireUser, getScopedPrisma } from "@/lib/session";
import { seedRbac } from "@/server/rbac-seed";
import { EMPTY_FORM_STATE } from "@/lib/form-state";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

/** A team lead may add and edit users, but never raise anyone's access — or take
 *  over an account — beyond their own. Calls the actions directly, past the UI. */
describe.skipIf(!dbReachable)("team lead user management", () => {
  let db: Awaited<ReturnType<typeof seedOrg>>["db"];
  const role: Record<string, string> = {};
  const user: Record<string, string> = {};

  beforeEach(async () => {
    await truncateAll(testPrisma);
    const seeded = await seedOrg(testPrisma);
    db = seeded.db;
    await seedRbac(testPrisma, seeded.org.id);
    const exporter = await db.role.create({
      data: { name: "Exporter", label: "Exporter" },
    });
    await db.rolePermission.create({
      data: { roleId: exporter.id, permissionKey: "data:export" },
    });
    for (const r of await db.role.findMany()) role[r.name] = r.id;
    for (const [key, enumRole, roleName] of [
      ["manager", "MANAGER", "Manager"],
      ["lead", "TEAM_LEAD", "Team Lead"],
      ["recruiter", "RECRUITER", "Recruiter"],
      ["exporter", "RECRUITER", "Exporter"],
    ] as const) {
      const u = await db.user.create({
        data: {
          fullName: key,
          email: `${key}@test.local`,
          passwordHash: "original",
          role: enumRole,
          roleId: role[roleName],
        },
      });
      user[key] = u.id;
    }
    const lead = await testPrisma.user.findUniqueOrThrow({
      where: { id: user.lead },
      include: { assignedRole: { include: { permissions: true } } },
    });
    vi.mocked(getScopedPrisma).mockResolvedValue(db as never);
    vi.mocked(requireUser).mockResolvedValue({
      ...lead,
      permissions: new Set(lead.assignedRole!.permissions.map((p) => p.permissionKey)),
    } as never);
  });

  const save = (o: Record<string, string>) =>
    saveUser(EMPTY_FORM_STATE, form({ isActive: "on", ...o }));
  const edit = (key: string, roleName: string) =>
    save({
      id: user[key],
      fullName: key,
      email: `${key}@test.local`,
      roleId: role[roleName],
      password: "Takeover-2026!",
    });
  const hash = async (key: string) =>
    (await testPrisma.user.findUniqueOrThrow({ where: { id: user[key] } })).passwordHash;

  it("adds a recruiter and another team lead", async () => {
    for (const r of ["Recruiter", "Team Lead"]) {
      const res = await save({
        fullName: `New ${r}`,
        email: `new-${r.replace(" ", "")}@test.local`,
        roleId: role[r],
        password: "Welcome-2026!x",
      });
      expect(res).toEqual({ ok: true });
    }
    const lead = await db.user.findFirstOrThrow({ where: { fullName: "New Team Lead" } });
    // Stays TEAM_LEAD in the rankings enum despite holding the manager tier.
    expect(lead.role).toBe("TEAM_LEAD");
  });

  it("resets a recruiter's password", async () => {
    expect(await edit("recruiter", "Recruiter")).toEqual({ ok: true });
    expect(await hash("recruiter")).not.toBe("original");
  });

  it("cannot create a Manager, promote anyone, or promote themselves", async () => {
    const quick = await quickAddUser(
      form({ fullName: "X", email: "x@test.local", roleId: role.Manager }),
    );
    expect(quick.ok).toBe(false);
    expect((await edit("recruiter", "Manager")).error).toMatch(/only managers/i);
    expect((await edit("lead", "Manager")).error).toMatch(/only managers/i);
    expect(await db.user.count({ where: { role: "MANAGER" } })).toBe(1);
  });

  it("cannot edit a Manager's account or reset their password", async () => {
    expect((await edit("manager", "Recruiter")).error).toMatch(/only managers/i);
    expect(await hash("manager")).toBe("original");
  });

  it("cannot hand out, or take over, a custom role with access they lack", async () => {
    expect((await edit("recruiter", "Exporter")).error).toMatch(/more access/i);
    expect((await edit("exporter", "Recruiter")).error).toMatch(/more access/i);
    expect(await hash("exporter")).toBe("original");
    const quick = await quickAddUser(
      form({ fullName: "X", email: "x@test.local", roleId: role.Exporter }),
    );
    expect(quick.ok).toBe(false);
  });

  it("cannot edit roles", async () => {
    const fd = form({ id: role["Team Lead"], name: "Team Lead" });
    fd.append("permissions", "role:manage");
    expect((await saveRole(EMPTY_FORM_STATE, fd)).error).toMatch(/permission/i);
  });
});
