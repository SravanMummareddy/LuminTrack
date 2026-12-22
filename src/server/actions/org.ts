"use server";

import { revalidatePath } from "next/cache";
import { isUniqueConstraintError, type Tx } from "@/server/db";
import { logActivity } from "@/server/activity";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { canManageOrgEntities } from "@/lib/permissions";
import {
  contactOrgSchema,
  clientSchema,
  teamSchema,
  referrerSchema,
} from "@/lib/validation/org";
import { toFieldErrors } from "@/lib/validation/common";
import type { FormState } from "@/lib/form-state";

function readContactOrg(formData: FormData) {
  return contactOrgSchema.safeParse({
    name: formData.get("name") ?? "",
    contactPerson: formData.get("contactPerson") ?? "",
    email: formData.get("email") ?? "",
    phone: formData.get("phone") ?? "",
    location: formData.get("location") ?? "",
    notes: formData.get("notes") ?? "",
    recruitedBy: formData.get("recruitedBy") ?? "",
    isActive: formData.get("isActive") != null,
  });
}

/** Resolve the vendor's "Recruited by" free-text into a link + fallback: an
 *  exact (case-insensitive) match against an active user becomes a real FK;
 *  anything else is kept as a plain name; blank clears both. Never sets both. */
async function resolveRecruitedBy(
  typed: string | undefined,
): Promise<{ recruitedById: string | null; recruitedByName: string | null }> {
  const db = await getScopedPrisma();
  const value = (typed ?? "").trim();
  if (!value) return { recruitedById: null, recruitedByName: null };
  const user = await db.user.findFirst({
    where: { isActive: true, fullName: { equals: value, mode: "insensitive" } },
    select: { id: true },
  });
  return user
    ? { recruitedById: user.id, recruitedByName: null }
    : { recruitedById: null, recruitedByName: value };
}

/** Clients, vendors, and sister-company sources are shared org records that
 *  every job references — letting any recruiter rename or deactivate them
 *  would silently invalidate other people's work. Admin-only for writes.
 *
 *  Each save writes an audit row (`logOrgChange`) naming what changed. */
async function requireOrgManager(): Promise<
  FormState | { ok: true; actorId: string }
> {
  const actor = await requireUser();
  if (!canManageOrgEntities(actor))
    return {
      error:
        "Only managers and team leads can manage clients, vendors, and sources.",
    };
  return { ok: true, actorId: actor.id };
}

/** Audit stamp for an org-entity write: set the creator on insert, and always
 *  the last editor. `id` present → update (creator untouched). */
function auditStamp(actorId: string, isCreate: boolean) {
  return isCreate
    ? { createdById: actorId, updatedById: actorId }
    : { updatedById: actorId };
}

export async function saveSisterCompany(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const gate = await requireOrgManager();
  if (!("actorId" in gate)) return gate;
  const id = String(formData.get("id") ?? "").trim();
  const parsed = readContactOrg(formData);
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) };

  const data = {
    name: parsed.data.name,
    contactPerson: parsed.data.contactPerson ?? null,
    email: parsed.data.email ?? null,
    phone: parsed.data.phone ?? null,
    location: parsed.data.location ?? null,
    notes: parsed.data.notes ?? null,
    isActive: parsed.data.isActive,
  };

  try {
    await db.$transaction(async (tx) => {
      const before = id
        ? await tx.sisterCompanySource.findUnique({ where: { id }, select: { name: true, isActive: true } })
        : null;
      if (id)
        await tx.sisterCompanySource.update({
          where: { id },
          data: { ...data, ...auditStamp(gate.actorId, false) },
        });
      else
        await tx.sisterCompanySource.create({
          data: { ...data, ...auditStamp(gate.actorId, true) },
        });
      await logOrgChange(tx, gate.actorId, "source", before, data);
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      return { fieldErrors: { name: "A source with this name already exists." } };
    throw error;
  }

  revalidatePath("/settings");
  return { ok: true };
}

export async function saveVendor(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const gate = await requireOrgManager();
  if (!("actorId" in gate)) return gate;
  const id = String(formData.get("id") ?? "").trim();
  const parsed = readContactOrg(formData);
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) };

  const recruited = await resolveRecruitedBy(parsed.data.recruitedBy);
  const data = {
    name: parsed.data.name,
    contactPerson: parsed.data.contactPerson ?? null,
    email: parsed.data.email ?? null,
    phone: parsed.data.phone ?? null,
    location: parsed.data.location ?? null,
    notes: parsed.data.notes ?? null,
    recruitedById: recruited.recruitedById,
    recruitedByName: recruited.recruitedByName,
    isActive: parsed.data.isActive,
  };

  try {
    await db.$transaction(async (tx) => {
      const before = id
        ? await tx.vendor.findUnique({ where: { id }, select: { name: true, isActive: true } })
        : null;
      if (id)
        await tx.vendor.update({
          where: { id },
          data: { ...data, ...auditStamp(gate.actorId, false) },
        });
      else
        await tx.vendor.create({
          data: { ...data, ...auditStamp(gate.actorId, true) },
        });
      await logOrgChange(tx, gate.actorId, "vendor", before, data);
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      return { fieldErrors: { name: "A vendor with this name already exists." } };
    throw error;
  }

  revalidatePath("/settings");
  return { ok: true };
}

export async function saveClient(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const gate = await requireOrgManager();
  if (!("actorId" in gate)) return gate;
  const id = String(formData.get("id") ?? "").trim();
  const parsed = clientSchema.safeParse({
    name: formData.get("name") ?? "",
    contactPerson: formData.get("contactPerson") ?? "",
    email: formData.get("email") ?? "",
    phone: formData.get("phone") ?? "",
    location: formData.get("location") ?? "",
    notes: formData.get("notes") ?? "",
    isActive: formData.get("isActive") != null,
  });
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) };

  const data = {
    name: parsed.data.name,
    contactPerson: parsed.data.contactPerson ?? null,
    email: parsed.data.email ?? null,
    phone: parsed.data.phone ?? null,
    location: parsed.data.location ?? null,
    notes: parsed.data.notes ?? null,
    isActive: parsed.data.isActive,
  };

  try {
    await db.$transaction(async (tx) => {
      const before = id
        ? await tx.client.findUnique({ where: { id }, select: { name: true, isActive: true } })
        : null;
      if (id)
        await tx.client.update({
          where: { id },
          data: { ...data, ...auditStamp(gate.actorId, false) },
        });
      else
        await tx.client.create({
          data: { ...data, ...auditStamp(gate.actorId, true) },
        });
      await logOrgChange(tx, gate.actorId, "client", before, data);
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      return { fieldErrors: { name: "A client with this name already exists." } };
    throw error;
  }

  revalidatePath("/settings");
  return { ok: true };
}

/** Create/rename/deactivate a referrer in the reusable referrer directory
 *  (source rework). Manager-gated for edits; recruiters quick-add via the job
 *  form. Records who created/updated it, like the other org entities. */
export async function saveReferrer(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const gate = await requireOrgManager();
  if (!("actorId" in gate)) return gate;
  const id = String(formData.get("id") ?? "").trim();
  const parsed = referrerSchema.safeParse({
    name: formData.get("name") ?? "",
    email: formData.get("email") ?? "",
    phone: formData.get("phone") ?? "",
    company: formData.get("company") ?? "",
    notes: formData.get("notes") ?? "",
    isActive: formData.get("isActive") != null,
  });
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) };

  const data = {
    name: parsed.data.name,
    email: parsed.data.email ?? null,
    phone: parsed.data.phone ?? null,
    company: parsed.data.company ?? null,
    notes: parsed.data.notes ?? null,
    isActive: parsed.data.isActive,
  };

  try {
    await db.$transaction(async (tx) => {
      const before = id
        ? await tx.referrer.findUnique({ where: { id }, select: { name: true, isActive: true } })
        : null;
      if (id)
        await tx.referrer.update({
          where: { id },
          data: { ...data, ...auditStamp(gate.actorId, false) },
        });
      else
        await tx.referrer.create({
          data: { ...data, ...auditStamp(gate.actorId, true) },
        });
      await logOrgChange(tx, gate.actorId, "referrer", before, data);
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      return { fieldErrors: { name: "A referrer with this name already exists." } };
    throw error;
  }

  revalidatePath("/settings");
  return { ok: true };
}

/** Create/rename a team and set its lead. Manager-only (same gate as the other
 *  org entities). The lead FK is SetNull, so an unpicked/removed lead is fine. */
export async function saveTeam(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const db = await getScopedPrisma();
  const gate = await requireOrgManager();
  if (!("actorId" in gate)) return gate;
  const id = String(formData.get("id") ?? "").trim();
  const parsed = teamSchema.safeParse({
    name: formData.get("name") ?? "",
    leadId: formData.get("leadId") ?? "",
  });
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) };

  const data = { name: parsed.data.name, leadId: parsed.data.leadId ?? null };
  try {
    await db.$transaction(async (tx) => {
      const before = id
        ? await tx.team.findUnique({ where: { id }, select: { name: true, leadId: true } })
        : null;
      if (id) await tx.team.update({ where: { id }, data });
      else await tx.team.create({ data });
      const lead = data.leadId
        ? await tx.user.findUnique({ where: { id: data.leadId }, select: { fullName: true } })
        : null;
      await logOrgChange(tx, gate.actorId, "team", before, {
        name: data.name,
        lead: before && before.leadId !== data.leadId ? (lead?.fullName ?? "no one") : undefined,
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      return { fieldErrors: { name: "A team with this name already exists." } };
    throw error;
  }

  revalidatePath("/settings");
  revalidatePath("/org-chart");
  return { ok: true };
}

/** One readable audit row for a settings record: added / renamed /
 *  deactivated / reactivated / lead changed, or just "updated".
 *  ponytail: logged as entityType USER + USER_CREATED/UPDATED, like role edits —
 *  the Activity enums have no settings type; add one if the audit log needs to
 *  filter these apart. */
async function logOrgChange(
  tx: Tx,
  actorId: string,
  kind: string,
  before: { name: string; isActive?: boolean } | null,
  after: { name: string; isActive?: boolean; lead?: string },
) {
  const parts: string[] = [];
  if (!before) parts.push(`Added ${kind} ${after.name}`);
  else {
    if (before.name !== after.name) parts.push(`Renamed ${kind} ${before.name} → ${after.name}`);
    if (before.isActive !== undefined && before.isActive !== after.isActive)
      parts.push(`${after.isActive ? "Reactivated" : "Deactivated"} ${kind} ${after.name}`);
    if (after.lead) parts.push(`Set ${after.name}'s lead to ${after.lead}`);
    if (!parts.length) parts.push(`Updated ${kind} ${after.name}`);
  }
  await logActivity(tx, {
    entityType: "USER",
    action: before ? "USER_UPDATED" : "USER_CREATED",
    description: parts.join(" · "),
    performedById: actorId,
  });
}
