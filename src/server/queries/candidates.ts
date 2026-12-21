import type { Prisma } from "@/generated/prisma/client";
import type { UserRole, Discipline } from "@/generated/prisma/enums";
import { displaySeqs, searchTerms, type DateRange, type SortDir, type SortState } from "@/lib/filters";
import { phoneKey, samePhone } from "@/lib/phone";
import { canViewSensitiveDocs } from "@/lib/permissions";
import { getScopedPrisma } from "@/lib/session";
import { listPageSize } from "@/server/page-size";

export type CandidateListFilters = {
  q?: string;
  skill?: string;
  location?: string;
  workAuthorization?: string;
  currentCompany?: string;
  minExperience?: number;
  isActive?: boolean;
  discipline?: Discipline[];
  createdRange?: DateRange;
  sort?: SortState;
  page?: number;
  /** Trash view: show only trashed-but-not-yet-erased candidates. */
  trash?: boolean;
  /** PF-6: hide people we market on the bench (On bench / Paused / Placed). */
  hideBench?: boolean;
};

/** A candidate counts as a bench consultant while their bench row is live. */
const ON_BENCH: Prisma.CandidateWhereInput = {
  benchConsultant: {
    is: { marketingStatus: { in: ["ACTIVE", "PAUSED", "PLACED"] } },
  },
};

/** Count of candidates in trash (restorable, not yet erased). */
export async function countTrashedCandidates(): Promise<number> {
  const db = await getScopedPrisma();
  return db.candidate.count({
    where: { deletedAt: { not: null }, erasedAt: null },
  });
}

/** Columns the Candidates list can be sorted by → their Prisma `orderBy`. */
const CANDIDATE_SORTS: Record<
  string,
  (d: SortDir) => Prisma.CandidateOrderByWithRelationInput
> = {
  name: (d) => ({ fullName: d }),
  email: (d) => ({ email: d }),
  phone: (d) => ({ phone: d }),
  location: (d) => ({ currentLocation: d }),
  experience: (d) => ({ totalExperienceYears: d }),
  subs: (d) => ({ submissions: { _count: d } }),
  updated: (d) => ({ updatedAt: d }),
  created: (d) => ({ createdAt: d }),
  workAuthorization: (d) => ({ workAuthorization: d }),
  currentCompany: (d) => ({ currentCompany: d }),
  technology: (d) => ({ technology: d }),
  status: (d) => ({ status: d }),
};

export const CANDIDATE_SORT_KEYS = Object.keys(CANDIDATE_SORTS);
export const CANDIDATE_DEFAULT_SORT: SortState = { key: "updated", dir: "desc" };

const candidateListInclude = {
  _count: { select: { submissions: true } },
} satisfies Prisma.CandidateInclude;

export async function listCandidates(filters: CandidateListFilters) {
  const PAGE_SIZE = await listPageSize();
  const db = await getScopedPrisma();
  // Default roster hides trashed + erased candidates (a trashed one is pending
  // deletion; an erased one is an anonymized tombstone). The trash view flips
  // that to show only restorable (trashed, not-yet-erased) candidates.
  const where: Prisma.CandidateWhereInput = filters.trash
    ? { deletedAt: { not: null }, erasedAt: null }
    : { deletedAt: null };

  const terms = searchTerms(filters.q);
  if (terms.length) {
    // Skills are a text array and phones are typed every which way, so neither
    // can be matched in SQL through Prisma.
    // ponytail: scans the org's candidates per search; add a normalised search
    // column if this reaches tens of thousands.
    const all = await db.candidate.findMany({
      where,
      select: { id: true, phone: true, skills: true },
    });
    where.AND = terms.map((t) => {
      const lower = t.toLowerCase();
      const digits = /[a-z@]/i.test(t) ? "" : phoneKey(t);
      return {
        OR: [
          // Every word, in any order: "Rao Priya" finds Priya Rao.
          {
            AND: t.split(/\s+/).map((w) => ({
              fullName: { contains: w, mode: "insensitive" as const },
            })),
          },
          { email: { contains: t, mode: "insensitive" } },
          { technology: { contains: t, mode: "insensitive" } },
          ...displaySeqs(t, "cand").map((seq) => ({ seq })),
          {
            id: {
              in: all
                .filter(
                  (c) =>
                    c.skills.some((s) => s.toLowerCase().includes(lower)) ||
                    (digits.length >= 4 && phoneKey(c.phone ?? "").includes(digits)),
                )
                .map((c) => c.id),
            },
          },
        ],
      };
    });
  }
  if (filters.location)
    where.currentLocation = { contains: filters.location, mode: "insensitive" };
  if (filters.workAuthorization)
    where.workAuthorization = {
      contains: filters.workAuthorization,
      mode: "insensitive",
    };
  if (filters.currentCompany)
    where.currentCompany = {
      contains: filters.currentCompany,
      mode: "insensitive",
    };
  if (filters.minExperience != null)
    where.totalExperienceYears = { gte: filters.minExperience };
  if (filters.isActive != null) where.isActive = filters.isActive;
  if (filters.discipline?.length) where.discipline = { in: filters.discipline };
  if (filters.createdRange?.gte || filters.createdRange?.lte)
    where.createdAt = filters.createdRange;

  // PF-6: count the bench people the default view hides (ignores the in-memory
  // skill filter — the count is a hint, not a total).
  let hiddenBench = 0;
  if (filters.hideBench && !filters.trash) {
    hiddenBench = await db.candidate.count({ where: { AND: [where, ON_BENCH] } });
    where.NOT = ON_BENCH;
  }

  const sort = filters.sort ?? CANDIDATE_DEFAULT_SORT;
  const sortFn = CANDIDATE_SORTS[sort.key] ?? CANDIDATE_SORTS.updated;
  const orderBy: Prisma.CandidateOrderByWithRelationInput[] = [
    sortFn(sort.dir),
    { id: "asc" },
  ];

  const skill = filters.skill?.toLowerCase();

  // `skills` is a Postgres text array — Prisma can't do a case-insensitive
  // partial match on array elements, so the skill filter (and therefore
  // pagination) runs in memory when a skill is supplied.
  if (skill) {
    const all = await db.candidate.findMany({
      where,
      orderBy,
      include: candidateListInclude,
    });
    const filtered = all.filter((c) =>
      (c.skills ?? []).some((s) => s.toLowerCase().includes(skill)),
    );
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(1, filters.page ?? 1), totalPages);
    const rows = filtered
      .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
      .map(serializeCandidateRow);
    return { rows, total, page, hiddenBench };
  }

  const total = await db.candidate.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page ?? 1), totalPages);

  const raw = await db.candidate.findMany({
    where,
    orderBy,
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: candidateListInclude,
  });
  const rows = raw.map(serializeCandidateRow);

  return { rows, total, page, hiddenBench };
}

// Prisma `Decimal` isn't serializable across the RSC → Client boundary.
// The list tables are Client Components, so flatten to plain numbers here.
function serializeCandidateRow<
  T extends {
    totalExperienceYears: { toString(): string } | null;
    realTimeExperienceYears: { toString(): string } | null;
  },
>(
  c: T,
): Omit<T, "totalExperienceYears" | "realTimeExperienceYears"> & {
  totalExperienceYears: number | null;
  realTimeExperienceYears: number | null;
} {
  return {
    ...c,
    totalExperienceYears:
      c.totalExperienceYears == null ? null : Number(c.totalExperienceYears),
    realTimeExperienceYears:
      c.realTimeExperienceYears == null
        ? null
        : Number(c.realTimeExperienceYears),
  };
}

export type CandidateListRow = Awaited<
  ReturnType<typeof listCandidates>
>["rows"][number];

export async function getCandidateDetail(id: string) {
  const db = await getScopedPrisma();
  return db.candidate.findUnique({
    where: { id },
    include: {
      createdBy: { select: { fullName: true } },
      // Reference links to the Referrer entity when set; falls back to legacy
      // free-text `source`.
      referrer: { select: { name: true } },
      resumes: {
        orderBy: { createdAt: "asc" },
        include: { _count: { select: { submissions: true } } },
      },
    },
  });
}

/**
 * Documents for the candidate detail page. Sensitive categories
 * (Identity, Work Auth) are filtered server-side based on viewer role.
 * Sorted by expiry asc (expiring-first), nulls last; then by createdAt.
 */
export async function getCandidateDocuments(
  candidateId: string,
  viewer: { role: UserRole },
) {
  const db = await getScopedPrisma();
  const where: Prisma.CandidateDocumentWhereInput = { candidateId };
  if (!canViewSensitiveDocs(viewer)) {
    // Exclude only the sensitive categories — mirror the single source of truth
    // (isSensitiveCategory), not a hardcoded include-list. An include-list drops
    // OTHER, which the upload form offers + the create action accepts, so a
    // recruiter's "Other" doc would save then vanish from their own view.
    where.category = { notIn: ["IDENTITY", "WORK_AUTH"] };
  }
  const rows = await db.candidateDocument.findMany({
    where,
    orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    include: { uploadedBy: { select: { fullName: true } } },
  });
  return rows;
}

export type CandidateDocumentRow = Awaited<
  ReturnType<typeof getCandidateDocuments>
>[number];

/**
 * Documents expiring within `withinDays` days (or already expired). Scoped
 * by viewer role: viewers without sensitive-doc access never see the sensitive
 * categories (IDENTITY / WORK_AUTH); everything else surfaces.
 *
 * Used by the Dashboard "Documents expiring" widget.
 */
export async function getExpiringDocuments(
  viewer: { role: UserRole; id: string },
  opts: { scope: "me" | "org"; withinDays?: number } = { scope: "org" },
) {
  const db = await getScopedPrisma();
  const withinDays = opts.withinDays ?? 30;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() + withinDays);

  const where: Prisma.CandidateDocumentWhereInput = {
    expiresAt: { not: null, lte: cutoff },
  };
  if (!canViewSensitiveDocs(viewer)) {
    where.category = { notIn: ["IDENTITY", "WORK_AUTH"] };
  }
  if (opts.scope === "me") {
    where.candidate = { createdById: viewer.id };
  }

  const rows = await db.candidateDocument.findMany({
    where,
    orderBy: { expiresAt: "asc" },
    take: 50,
    include: {
      candidate: { select: { id: true, fullName: true } },
    },
  });
  const now = Date.now();
  return rows.map((d) => ({
    ...d,
    daysUntilExpiry: d.expiresAt
      ? Math.ceil((d.expiresAt.getTime() - now) / 86_400_000)
      : null,
  }));
}

/**
 * Compliance-signal query for the Placement detail page: documents for one
 * candidate that expire within `withinDays` days (or are already expired).
 * Sensitive categories are filtered out for non-admins, matching
 * `getExpiringDocuments`.
 */
export async function getExpiringDocumentsForCandidate(
  candidateId: string,
  viewer: { role: UserRole },
  opts: { withinDays?: number } = {},
) {
  const db = await getScopedPrisma();
  const withinDays = opts.withinDays ?? 30;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() + withinDays);

  const where: Prisma.CandidateDocumentWhereInput = {
    candidateId,
    expiresAt: { not: null, lte: cutoff },
  };
  if (!canViewSensitiveDocs(viewer)) {
    where.category = { in: ["EDUCATION", "EMPLOYMENT"] };
  }

  const rows = await db.candidateDocument.findMany({
    where,
    orderBy: { expiresAt: "asc" },
  });
  const now = Date.now();
  return rows.map((d) => ({
    ...d,
    daysUntilExpiry: d.expiresAt
      ? Math.ceil((d.expiresAt.getTime() - now) / 86_400_000)
      : null,
  }));
}

export async function getCandidateForEdit(id: string) {
  const db = await getScopedPrisma();
  return db.candidate.findUnique({ where: { id } });
}

/** Lightweight candidate list for select inputs (e.g. the new-submission form),
 *  each with its saved résumés so the submission form can offer a picker.
 *  Only **active** résumés are offered — archived ones can't be picked for a
 *  new submission (existing submissions keep their link via the edit form). */
export async function listCandidateOptions() {
  const db = await getScopedPrisma();
  return db.candidate.findMany({
    // Never offer trashed/erased candidates in a picker (submission, VPR,
    // bench) — mirrors the `deletedAt: null` invariant every list view uses.
    where: { deletedAt: null },
    orderBy: { fullName: "asc" },
    select: {
      id: true,
      fullName: true,
      resumes: {
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, label: true },
      },
    },
  });
}


export type BenchCandidateOption = {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  currentLocation: string;
  workAuthorization: string;
  skills: string[];
  technology: string;
  currentCompany: string;
  reference: string;
  realTimeExpYears: string;
  /** Already actively on the bench (ACTIVE/PAUSED/PLACED) — picking them errors.
   *  An INACTIVE row is NOT flagged: picking it reactivates the stored row. */
  onBench: boolean;
};

/** Candidates for the bench form's picker, carrying the fields the bench
 *  "get from candidate" prefill needs (email/phone/location/company/reference/
 *  skills/work-auth/technology). `reference` prefers the linked Referrer's name,
 *  falling back to the legacy free-text source. */
export async function listCandidatesForBench(): Promise<BenchCandidateOption[]> {
  const db = await getScopedPrisma();
  const rows = await db.candidate.findMany({
    where: { deletedAt: null, isActive: true },
    orderBy: { fullName: "asc" },
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      currentLocation: true,
      workAuthorization: true,
      skills: true,
      technology: true,
      currentCompany: true,
      source: true,
      realTimeExperienceYears: true,
      referrer: { select: { name: true } },
      benchConsultant: { select: { marketingStatus: true } },
    },
  });
  return rows.map((c) => ({
    id: c.id,
    fullName: c.fullName,
    email: c.email ?? "",
    phone: c.phone ?? "",
    currentLocation: c.currentLocation ?? "",
    workAuthorization: c.workAuthorization ?? "",
    skills: c.skills,
    technology: c.technology ?? "",
    currentCompany: c.currentCompany ?? "",
    reference: c.referrer?.name ?? c.source ?? "",
    realTimeExpYears: c.realTimeExperienceYears?.toString() ?? "",
    onBench: Boolean(
      c.benchConsultant && c.benchConsultant.marketingStatus !== "INACTIVE",
    ),
  }));
}

export type CandidateDuplicate = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
};

/** Finds existing candidates that share the given email or phone (spec §12 duplicate rule). */
export async function findCandidateDuplicates(opts: {
  email?: string;
  phone?: string;
  excludeId?: string;
}): Promise<CandidateDuplicate[]> {
  const db = await getScopedPrisma();
  const { email, phone } = opts;
  if (!email && !phone) return [];

  // ponytail: compares phones in memory (they're stored as typed); store the
  // digits in their own column if this reaches tens of thousands of candidates.
  const people = await db.candidate.findMany({
    where: {
      // Don't surface trashed candidates as duplicates — they're hidden
      // everywhere else and would block/confuse a legitimate re-create.
      deletedAt: null,
      ...(opts.excludeId ? { id: { not: opts.excludeId } } : {}),
    },
    select: { id: true, fullName: true, email: true, phone: true },
  });
  return people.filter(
    (p) =>
      (email && p.email?.trim().toLowerCase() === email.trim().toLowerCase()) ||
      (phone && p.phone && samePhone(phone, p.phone)),
  );
}

/** What the edit form opens with, by field name, matching what an untouched form
 *  posts. The save action rebuilds it to see what changed in between. */
export function candidateEditValues(
  c: NonNullable<Awaited<ReturnType<typeof getCandidateForEdit>>>,
): Record<string, string> {
  return {
    firstName: c.firstName ?? "",
    lastName: c.lastName ?? "",
    email: c.email ?? "",
    phone: c.phone ?? "",
    currentLocation: c.currentLocation ?? "",
    workAuthorization: c.workAuthorization ?? "",
    totalExperienceYears: c.totalExperienceYears?.toString() ?? "",
    realTimeExperienceYears: c.realTimeExperienceYears?.toString() ?? "",
    technology: c.technology ?? "",
    isWorking: c.isWorking ? "on" : "",
    // Both inputs are off (so not posted) unless "Working now" is ticked.
    currentCompany: c.isWorking ? (c.currentCompany ?? "") : "",
    workingType: c.isWorking ? (c.workingType ?? "") : "",
    skills: c.skills.join(", "),
    featuredSkills: c.featuredSkills.join(", "),
    linkedinUrl: c.linkedinUrl ?? "",
    notes: c.notes ?? "",
    isActive: c.isActive ? "on" : "",
    status: c.status,
    tags: c.tags.join(", "),
    lastContactedAt: c.lastContactedAt?.toISOString() ?? "",
    referrerId: c.referrerId ?? "",
    discipline: c.discipline ?? "",
  };
}

export const CANDIDATE_EDIT_LABEL: Record<string, string> = {
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  currentLocation: "Current location",
  workAuthorization: "Work authorization",
  totalExperienceYears: "Total experience",
  realTimeExperienceYears: "Real-time experience",
  technology: "Technology",
  isWorking: "Working now",
  currentCompany: "Current company",
  workingType: "Engagement type",
  skills: "Skills",
  featuredSkills: "Featured skills",
  linkedinUrl: "LinkedIn URL",
  notes: "Notes",
  isActive: "Active candidate",
  status: "Engagement status",
  tags: "Tags",
  lastContactedAt: "Last contacted",
  referrerId: "Source by",
  discipline: "Discipline",
};
