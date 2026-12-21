import type { Prisma } from "@/generated/prisma/client";
import type { getScopedPrisma } from "@/lib/session";
import type { FormState } from "@/lib/form-state";

type Db = Awaited<ReturnType<typeof getScopedPrisma>>;

/** Who last did something matching `where`, for "X changed this…" messages. */
export async function lastActor(db: Db, where: Prisma.ActivityWhereInput) {
  const last = await db.activity.findFirst({
    where,
    orderBy: { createdAt: "desc" },
    select: { performedBy: { select: { fullName: true } } },
  });
  return last?.performedBy?.fullName ?? "Someone";
}

/** Both people changed the same field: say who and what, and let this one decide.
 *  No fieldErrors: those move focus to the field, away from the choice. */
export async function editConflict(
  db: Db,
  record: string,
  where: Prisma.ActivityWhereInput,
  fields: string[],
  labels: Record<string, string>,
): Promise<FormState> {
  return {
    error: `${await lastActor(db, where)} changed this ${record} while you were editing.`,
    editConflict: fields.map((f) => labels[f] ?? f),
  };
}
