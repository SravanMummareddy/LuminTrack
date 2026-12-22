import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { prisma, scopedPrisma } from "@/server/db";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  signSessionToken,
  readSessionToken,
} from "@/lib/auth-token";
import { createHash } from "node:crypto";

/** A short, non-reversible stamp of the password hash. Stored in the login
 *  token; when the password changes the stamp no longer matches, so every
 *  other login is signed out on its next request. */
export function passwordStamp(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 16);
}

export async function createSession(user: { id: string; passwordHash: string }): Promise<void> {
  const token = await signSessionToken(user.id, passwordStamp(user.passwordHash));
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

/**
 * The currently signed-in user, or null. Memoized per request so multiple
 * calls within one render share a single database lookup.
 */
export const getCurrentUser = cache(async () => {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const session = await readSessionToken(token);
  if (!session) return null;
  const { userId } = session;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      assignedRole: {
        include: { permissions: { select: { permissionKey: true } } },
      },
    },
  });
  if (!user || !user.isActive) return null;
  // ponytail: tokens from before the stamp existed (no `pv`) are still
  // accepted until they expire (7 days max), so the release logs nobody out.
  if (session.pv && session.pv !== passwordStamp(user.passwordHash)) return null;
  // Hydrate the RBAC permission set from the assigned role so `can()` reads it
  // directly. When no role is assigned yet (pre-backfill), we drop `permissions`
  // and `can()` falls back to the enum→template map — identical behavior.
  const { assignedRole, ...rest } = user;
  const permissions = assignedRole
    ? new Set(assignedRole.permissions.map((p) => p.permissionKey))
    : undefined;
  return { ...rest, permissions };
});

/** Use in Server Components/Actions that require a signed-in user. */
export async function requireUser() {
  const user = await getCurrentUser();
  // Redirect through the logout route rather than straight to /login: if the
  // request carried a valid-JWT-but-dead-session cookie (e.g. the user was
  // wiped by a reseed), the proxy considers it "authenticated" and would bounce
  // /login back here in an infinite loop. /api/auth/logout clears the cookie
  // first, so /login is then reachable. A cookie-less request never reaches
  // here (the proxy redirects it to /login directly), so this only fires for a
  // stale session — where clearing it is exactly right.
  if (!user) redirect("/api/auth/logout");
  return user;
}

/**
 * The tenant-scoped Prisma client for the current request — the client every
 * query and action should use instead of the unscoped `prisma` singleton. It
 * resolves the acting user's `organizationId` once (memoized per request via
 * React `cache`) and returns a `scopedPrisma(orgId)` that injects the org filter
 * into every query. Start transactions from it so `tx` stays scoped too:
 *   const db = await getScopedPrisma();
 *   await db.$transaction(async (tx) => { ... });
 */
export const getScopedPrisma = cache(async () => {
  const user = await requireUser();
  return scopedPrisma(user.organizationId);
});
