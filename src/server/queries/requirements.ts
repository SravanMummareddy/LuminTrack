import { getScopedPrisma } from "@/lib/session";
import type { DateRange } from "@/lib/filters";
import { richTextToPlain } from "@/lib/rich-text";
import { JOB_STATUSES } from "@/lib/labels";
import type { Prisma } from "@/generated/prisma/client";
import type {
  RequirementStatus,
  JobStatus,
  Discipline,
  JobSourceType,
} from "@/generated/prisma/enums";
import {
  displaySeqs,
  searchTerms,
  type SortDir,
  type SortState,
} from "@/lib/filters";
import { listPageSize } from "@/server/page-size";

export type VendorRequirementFilters = {
  q?: string;
  status?: RequirementStatus;
  /** Phase 3: the status users see is the job's. */
  jobStatus?: JobStatus[];
  discipline?: Discipline[];
  sourceType?: JobSourceType[];
  /** Only requirements still missing a detail (see missingRequirementDetails). */
  missing?: boolean;
  /** Trash view: requirements whose job is in trash (not erased). */
  trash?: boolean;
  clientId?: string[];
  vendorId?: string[];
  recruiterId?: string[];
  /** When the client released the requirement (Job.receivedAt). */
  receivedRange?: DateRange;
  jobId?: string;
  sort?: SortState;
  page?: number;
};

const REQUIREMENT_SORTS: Record<
  string,
  (d: SortDir) => Prisma.VendorRequirementOrderByWithRelationInput
> = {
  created: (d) => ({ createdAt: d }),
  updated: (d) => ({ updatedAt: d }),
  job: (d) => ({ job: { title: d } }),
  status: (d) => ({ job: { status: d } }),
  submissions: (d) => ({ job: { submissions: { _count: d } } }),
  vendor: (d) => ({ job: { vendor: { name: d } } }),
  client: (d) => ({ job: { client: { name: d } } }),
  pay: (d) => ({ payRate: d }),
  bill: (d) => ({ billRate: d }),
  location: (d) => ({ location: d }),
  engagement: (d) => ({ engagement: d }),
  recruiter: (d) => ({ recruiter: { fullName: d } }),
  teamLead: (d) => ({ teamLead: d }),
  vendorRecruiter: (d) => ({ vendorRecruiterName: d }),
};

export const REQUIREMENT_SORT_KEYS = Object.keys(REQUIREMENT_SORTS);
export const REQUIREMENT_DEFAULT_SORT: SortState = {
  key: "created",
  dir: "desc",
};

const REQUIREMENT_INCLUDE = {
  job: {
    select: {
      id: true,
      seq: true,
      title: true,
      status: true,
      location: true,
      description: true,
      discipline: true,
      client: { select: { name: true } },
      // Vendor + its "Recruited by" owner — a blank VPR vendor-recruiter cell
      // falls back to the vendor's owner live (so existing rows show it too).
      vendor: {
        select: {
          name: true,
          recruitedByName: true,
          recruitedBy: { select: { fullName: true } },
        },
      },
    },
  },
  // Company is derived from the candidate's current employer (owner's model).
  candidate: {
    select: {
      id: true,
      seq: true,
      fullName: true,
      currentCompany: true,
      email: true,
      phone: true,
      status: true,
    },
  },
  recruiter: { select: { id: true, fullName: true, email: true } },
  // How many candidates have been submitted against this requirement (VPR-first:
  // the point of the list is which requirements have real submissions) + the
  // first couple of names for the list's "Candidates" chips (+N for the rest).
  _count: { select: { submissions: true } },
  submissions: {
    select: { id: true, candidate: { select: { id: true, fullName: true } } },
    orderBy: { submittedAt: "desc" },
    take: 2,
  },
} satisfies Prisma.VendorRequirementInclude;

// The list counts every submission on the underlying job — the same number the
// requirement detail page shows. Counting only submissions linked to this VPR
// row made VPR-2534 read "3" in the list and "5" on its page (audit LT-01).
const REQUIREMENT_LIST_INCLUDE = {
  ...REQUIREMENT_INCLUDE,
  job: {
    select: {
      ...REQUIREMENT_INCLUDE.job.select,
      _count: { select: { submissions: true } },
      submissions: REQUIREMENT_INCLUDE.submissions,
    },
  },
} satisfies Prisma.VendorRequirementInclude;

// Decimal → number across the RSC→Client boundary.
function flatten<
  T extends {
    payRate: Prisma.Decimal | null;
    payRateC2c: Prisma.Decimal | null;
    billRate: Prisma.Decimal | null;
    clientRate?: Prisma.Decimal | null;
  },
>(r: T) {
  return {
    ...r,
    payRate: r.payRate === null ? null : Number(r.payRate),
    payRateC2c: r.payRateC2c === null ? null : Number(r.payRateC2c),
    billRate: r.billRate === null ? null : Number(r.billRate),
    clientRate: r.clientRate == null ? null : Number(r.clientRate),
  };
}

export async function listVendorRequirements(
  filters: VendorRequirementFilters,
) {
  const PAGE_SIZE = await listPageSize();
  const db = await getScopedPrisma();
  const where: Prisma.VendorRequirementWhereInput = {};
  if (filters.status) where.status = filters.status;
  if (filters.jobId) where.jobId = filters.jobId;

  // Requirements whose job is in trash / erased are hidden (a trashed job's
  // OPEN requirements are auto-cancelled anyway).
  const jobWhere: Prisma.JobWhereInput = filters.trash
    ? { deletedAt: { not: null }, erasedAt: null }
    : { deletedAt: null };
  if (filters.clientId?.length) jobWhere.clientId = { in: filters.clientId };
  if (filters.vendorId?.length) jobWhere.vendorId = { in: filters.vendorId };
  if (filters.jobStatus?.length) jobWhere.status = { in: filters.jobStatus };
  if (filters.discipline?.length)
    jobWhere.discipline = { in: filters.discipline };
  if (filters.sourceType?.length)
    jobWhere.sourceType = { in: filters.sourceType };
  if (filters.receivedRange?.gte || filters.receivedRange?.lte)
    jobWhere.receivedAt = filters.receivedRange;
  where.job = jobWhere;
  // Mirrors missingRequirementDetails. ponytail: an editor-empty JD ("<p></p>")
  // isn't caught here (the row badge does catch it) — add a cleaned column if it matters.
  if (filters.missing)
    where.OR = [
      { job: { OR: [{ description: null }, { description: "" }] } },
      { job: { OR: [{ location: null }, { location: "" }] } },
      { engagement: null },
      { billRate: null },
      { recruiterId: null },
      { payRate: null, engagement: { not: "C2C" } },
      { payRateC2c: null, engagement: { not: "W2" } },
    ];

  const terms = searchTerms(filters.q);
  if (terms.length)
    where.AND = terms.map((t) => ({
      OR: [
        { job: { title: { contains: t, mode: "insensitive" } } },
        // Match the candidates submitted on this requirement's job — the ones the
        // "Candidates" column shows. The legacy VendorRequirement.candidate is
        // never set by the current flow, so searching it returned nothing.
        {
          job: {
            submissions: {
              some: {
                candidate: { fullName: { contains: t, mode: "insensitive" } },
              },
            },
          },
        },
        { vendorRecruiterName: { contains: t, mode: "insensitive" } },
        { job: { client: { name: { contains: t, mode: "insensitive" } } } },
        { job: { vendor: { name: { contains: t, mode: "insensitive" } } } },
        ...displaySeqs(t, "vpr").map((seq) => ({ seq })),
        // A bare number means the VPR id users see, so only "JOB-…" looks here.
        ...(/^job/i.test(t) ? displaySeqs(t, "job").map((seq) => ({ job: { seq } })) : []),
      ],
    }));

  // After search, which also sets AND: keep both.
  if (filters.recruiterId?.length)
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      requirementRecruiterWhere(filters.recruiterId),
    ];

  const sort = filters.sort ?? REQUIREMENT_DEFAULT_SORT;
  const sortFn = REQUIREMENT_SORTS[sort.key] ?? REQUIREMENT_SORTS.created;
  const orderBy: Prisma.VendorRequirementOrderByWithRelationInput[] = [
    sortFn(sort.dir),
    { id: "asc" },
  ];

  const total = await db.vendorRequirement.count({ where });
  // Per-status counts under every filter except status — feeds the status tabs.
  // Status lives on the job, so it's one count per job status.
  const { status: _jobStatus, ...jobNoStatus } = jobWhere;
  void _jobStatus;
  const statusCounts = Object.fromEntries(
    await Promise.all(
      JOB_STATUSES.map(async (st) => [
        st,
        await db.vendorRequirement.count({ where: { ...where, job: { ...jobNoStatus, status: st } } }),
      ]),
    ),
  ) as Record<string, number>;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page ?? 1), totalPages);

  const rows = await db.vendorRequirement.findMany({
    where,
    orderBy,
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: REQUIREMENT_LIST_INCLUDE,
  });

  return {
    rows: rows.map((r) => ({
      ...flatten(r),
      _count: r.job._count,
      submissions: r.job.submissions,
    })),
    total,
    page,
    statusCounts,
  };
}

export type VendorRequirementRow = Awaited<
  ReturnType<typeof listVendorRequirements>
>["rows"][number];

/** All requirements for one job — compact rows for the job-detail sub-section.
 *  No pagination (a job rarely has more than a handful). OPEN first. */
export async function getRequirementsForJob(jobId: string) {
  const db = await getScopedPrisma();
  const rows = await db.vendorRequirement.findMany({
    where: { jobId },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    select: {
      id: true,
      seq: true,
      status: true,
      payRate: true,
      payRateC2c: true,
      billRate: true,
      engagement: true,
      candidate: { select: { fullName: true } },
      recruiter: { select: { fullName: true } },
    },
  });
  return rows.map((r) => ({
    ...r,
    payRate: r.payRate === null ? null : Number(r.payRate),
    payRateC2c: r.payRateC2c === null ? null : Number(r.payRateC2c),
    billRate: r.billRate === null ? null : Number(r.billRate),
  }));
}

export type JobRequirementRow = Awaited<
  ReturnType<typeof getRequirementsForJob>
>[number];

/**
 * The job's most-recent OPEN requirement, shaped as editable prefill for a
 * direct "submit a candidate against this job" (so that path carries the same
 * commercial terms as the convert-from-requirement path instead of starting
 * blank). Returns null when the job has no OPEN requirement.
 */
export async function getOpenRequirementPrefill(jobId: string) {
  const db = await getScopedPrisma();
  const r = await db.vendorRequirement.findFirst({
    where: { jobId, job: { status: { in: ["OPEN", "ON_HOLD"] } } },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    select: {
      seq: true,
      payRate: true,
      payRateC2c: true,
      billRate: true,
      clientRate: true,
      engagement: true,
      vendorRecruiterName: true,
      teamLead: true,
      jobDuties: true,
      submissionNotes: true,
    },
  });
  if (!r) return null;
  return {
    seq: r.seq,
    payRate: r.payRate == null ? "" : String(r.payRate),
    payRateC2c: r.payRateC2c == null ? "" : String(r.payRateC2c),
    billRate: r.billRate == null ? "" : String(r.billRate),
    clientRate: r.clientRate == null ? "" : String(r.clientRate),
    engagement: r.engagement ?? "",
    vendorRecruiterName: r.vendorRecruiterName ?? "",
    teamLead: r.teamLead ?? "",
    jobDuties: richTextToPlain(r.jobDuties),
    submissionNotes: r.submissionNotes ?? "",
  };
}

export async function getVendorRequirement(id: string) {
  const db = await getScopedPrisma();
  const row = await db.vendorRequirement.findUnique({
    where: { id },
    include: {
      ...REQUIREMENT_INCLUDE,
      createdBy: { select: { fullName: true } },
      convertedBy: { select: { fullName: true } },
      // Every submission made against this requirement (newest first) — a VPR
      // is 1:many now, so the detail page lists them all.
      submissions: {
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          seq: true,
          status: true,
          submittedAt: true,
          candidate: {
            select: {
              id: true,
              fullName: true,
              deletedAt: true,
              erasedAt: true,
            },
          },
          submittedBy: { select: { fullName: true } },
        },
      },
    },
  });
  return row ? flatten(row) : null;
}

/** Phase 4: a job's page is its requirement's page. The open requirement wins,
 *  else the newest. Null for a (legacy) job with no requirement. */
export async function requirementIdForJob(
  jobId: string,
): Promise<string | null> {
  const db = await getScopedPrisma();
  const r = await db.vendorRequirement.findFirst({
    where: { jobId },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    select: { id: true },
  });
  return r?.id ?? null;
}

/** A requirement is someone's when they're its recruiter, or assigned to its job
 *  (older requirements and the job's other recruiters only have the assignment). */
export function requirementRecruiterWhere(ids: string[]): Prisma.VendorRequirementWhereInput {
  return {
    OR: [
      { recruiterId: { in: ids } },
      { job: { assignments: { some: { recruiterId: { in: ids } } } } },
    ],
  };
}
