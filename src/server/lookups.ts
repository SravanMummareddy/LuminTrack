import type { Tx } from "@/server/db";
import { LOOKUP_DEFAULTS, type LookupCategory } from "@/lib/lookups";

/**
 * Remember a free-text value for a category so it reappears in the dropdown
 * next time (the "store for future reference" behaviour). No-op for blanks or
 * values already in the curated defaults (case-insensitive). Idempotent upsert
 * on the per-org (organizationId, category, value) unique key. Call inside the
 * action's transaction; pass the acting user's `orgId` (a learned value must not
 * leak into another tenant's dropdowns).
 */
/**
 * PF-2: put a new team member in the candidate "Source by" picker (the Referrer
 * directory) so nobody has to "+ Add new source…" them by hand. No-op when a
 * source with that name already exists in the org (case-insensitive). Call
 * inside the user-create transaction with the acting user's `orgId`.
 */
export async function rememberTeamMemberAsSource(
  tx: Tx,
  orgId: string,
  member: { fullName: string; email?: string | null },
  createdById: string,
): Promise<void> {
  const name = member.fullName.trim();
  if (!name) return;
  const existing = await tx.referrer.findFirst({
    where: { organizationId: orgId, name: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });
  if (existing) return;
  await tx.referrer.create({
    data: { organizationId: orgId, name, email: member.email ?? null, createdById },
  });
}

export async function rememberLookup(
  tx: Tx,
  orgId: string,
  category: LookupCategory,
  value: string | null | undefined,
): Promise<void> {
  const v = value?.trim();
  if (!v) return;
  if (LOOKUP_DEFAULTS[category].some((d) => d.toLowerCase() === v.toLowerCase()))
    return;
  await tx.lookupOption.upsert({
    where: {
      organizationId_category_value: { organizationId: orgId, category, value: v },
    },
    create: { organizationId: orgId, category, value: v },
    update: {},
  });
}
