import type { Prisma } from "@/generated/prisma/client";
import { PERFORMANCE_ROLES } from "@/lib/analytics";
import type { getScopedPrisma } from "@/lib/session";

type Db = Awaited<ReturnType<typeof getScopedPrisma>>;

/** Who a performance table lists: every active recruiter / team lead (so a new
 *  hire shows with zeros), plus anyone else whose work is in the numbers — a
 *  manager who submitted, or someone who has since left (`isActive: false`). */
export function listPerformers(db: Db, workedIds: Iterable<string>, where: Prisma.UserWhereInput = {}) {
  return db.user.findMany({
    where: {
      AND: [
        where,
        { OR: [{ isActive: true, role: { in: PERFORMANCE_ROLES } }, { id: { in: [...new Set(workedIds)] } }] },
      ],
    },
    select: {
      id: true,
      fullName: true,
      isActive: true,
      empId: true,
      team: { select: { id: true, name: true } },
    },
    orderBy: [{ team: { name: "asc" } }, { fullName: "asc" }],
  });
}

/** "Name (left)" for someone no longer active. */
export const performerName = (u: { fullName: string; isActive: boolean }) =>
  u.isActive ? u.fullName : `${u.fullName} (left)`;
