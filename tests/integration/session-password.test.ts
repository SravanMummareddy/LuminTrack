import { describe, it, expect, beforeEach, vi } from "vitest";
import { testPrisma } from "./db";
import { truncateAll, seedOrg } from "./helpers";

process.env.AUTH_SECRET ??= "test-secret-for-session-password-test-only";

vi.mock("@/server/db", async () => {
  const real = await import("./db");
  return { prisma: real.testPrisma, scopedPrisma: () => real.testPrisma };
});
let token: string | undefined;
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (token ? { value: token } : undefined) }),
}));

import { getCurrentUser, passwordStamp } from "@/lib/session";
import { signSessionToken } from "@/lib/auth-token";

let dbReachable = false;
try {
  await testPrisma.$queryRaw`SELECT 1`;
  dbReachable = true;
} catch {
  console.warn("⚠ integration DB unreachable — skipping (run `npm run test:db:up`)");
}

/** A password change signs out every login made with the old password. */
describe.skipIf(!dbReachable)("login vs password change", () => {
  let user: { id: string; passwordHash: string };
  beforeEach(async () => {
    await truncateAll(testPrisma);
    const { db } = await seedOrg(testPrisma);
    user = await db.user.create({
      data: { fullName: "U", email: "u@t.local", passwordHash: "old-hash", role: "RECRUITER" },
    });
  });

  it("keeps a login while the password is unchanged", async () => {
    token = await signSessionToken(user.id, passwordStamp("old-hash"));
    expect((await getCurrentUser())?.id).toBe(user.id);
  });

  it("drops a login once the password changes", async () => {
    token = await signSessionToken(user.id, passwordStamp("old-hash"));
    await testPrisma.user.update({ where: { id: user.id }, data: { passwordHash: "new-hash" } });
    expect(await getCurrentUser()).toBeNull();
  });

  it("still accepts a token from before the stamp existed", async () => {
    token = await signSessionToken(user.id);
    expect((await getCurrentUser())?.id).toBe(user.id);
  });
});
