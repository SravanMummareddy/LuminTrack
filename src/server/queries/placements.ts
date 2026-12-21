import type { Prisma } from "@/generated/prisma/client";
import { getScopedPrisma } from "@/lib/session";
import { canViewFinancials, type Viewer } from "@/lib/permissions";
import {
  SUB_PAGE_SIZE,
  searchTerms,
  type DateRange,
  type SortDir,
  type SortState,
} from "@/lib/filters";
import { listPageSize } from "@/server/page-size";

export type PlacementListFilters = {
  q?: string;
  clientId?: string[];
  recruiterId?: string[];
  /** Filters on the placement start date (when the assignment began). */
  startedRange?: DateRange;
  sort?: SortState;
  page?: number;
};

const PLACEMENT_SORTS: Record<
  string,
  (d: SortDir) => Prisma.PlacementOrderByWithRelationInput
> = {
  candidate: (d) => ({ candidate: { fullName: d } }),
  job: (d) => ({ job: { title: d } }),
  client: (d) => ({ job: { client: { name: d } } }),
  vendor: (d) => ({ job: { vendor: { name: d } } }),
  start: (d) => ({ startDate: d }),
  end: (d) => ({ endDate: d }),
  bill: (d) => ({ billRate: d }),
  pay: (d) => ({ payRate: d }),
  recruiter: (d) => ({ submission: { submittedBy: { fullName: d } } }),
  status: (d) => ({ status: d }),
  created: (d) => ({ createdAt: d }),
  updated: (d) => ({ updatedAt: d }),
};

export const PLACEMENT_SORT_KEYS = Object.keys(PLACEMENT_SORTS);
export const PLACEMENT_DEFAULT_SORT: SortState = {
  key: "start",
  dir: "desc",
};

/** Flatten a Prisma Placement row's Decimal rates for the RSC→Client boundary,
 *  and pre-compute margin so Client Components don't repeat the math. */
function flattenRates<
  T extends {
    billRate: Prisma.Decimal;
    payRate: Prisma.Decimal;
    clientRate?: Prisma.Decimal | null;
  },
>(p: T): Omit<T, "billRate" | "payRate" | "clientRate"> & {
  billRate: number;
  payRate: number;
  clientRate: number | null;
  margin: number;
  marginPct: number | null;
} {
  const bill = Number(p.billRate);
  const pay = Number(p.payRate);
  const margin = bill - pay;
  return {
    ...p,
    billRate: bill,
    payRate: pay,
    clientRate: p.clientRate == null ? null : Number(p.clientRate),
    margin,
    // Margin % is undefined when bill is 0 (rates-pending placement).
    marginPct: bill > 0 ? (margin / bill) * 100 : null,
  };
}

/** Who's viewing — drives per-row rate masking. Without `financials:view` a user
 *  sees rates only on their own placements. */
export type PlacementViewer = Viewer & { id: string };

/** Null out the rate fields on a flattened row the viewer isn't allowed to see.
 *  The masking MUST happen here (server-side, before the RSC→Client boundary):
 *  the "—" the table renders is only a display choice, so leaving the numbers in
 *  the client payload leaks every recruiter's Bill/Pay/Margin to any recruiter.
 *  Same rule the client `canSeeRates` uses, so the two never diverge. */
function maskRatesForViewer<
  T extends {
    billRate: number;
    payRate: number;
    clientRate: number | null;
    margin: number;
    marginPct: number | null;
    submission: { submittedBy: { id: string } };
  },
>(row: T, viewer: PlacementViewer) {
  const canSee =
    canViewFinancials(viewer) ||
    row.submission.submittedBy.id === viewer.id;
  return {
    ...row,
    billRate: canSee ? row.billRate : null,
    payRate: canSee ? row.payRate : null,
    clientRate: canSee ? row.clientRate : null,
    margin: canSee ? row.margin : null,
    marginPct: canSee ? row.marginPct : null,
  };
}

/** Midnight (UTC) tomorrow — a start date from here on hasn't happened yet.
 *  Someone starting today counts as started. */
function startOfTomorrow(): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}

/** The page's filters (search, client, recruiter, start date) for placements. */
function placementWhere(
  filters: PlacementListFilters,
  view: "active" | "ended",
): Prisma.PlacementWhereInput {
  const where: Prisma.PlacementWhereInput =
    view === "ended"
      ? { status: { in: ["ENDED", "TERMINATED"] } }
      : {
          status: { in: ["ACTIVE", "EXTENDED"] },
          // Marked Joined ahead of day one → "Starting soon", not working yet.
          NOT: { status: "ACTIVE", startDate: { gte: startOfTomorrow() } },
        };
  if (filters.clientId?.length) where.job = { clientId: { in: filters.clientId } };
  if (filters.recruiterId?.length)
    where.submission = { submittedById: { in: filters.recruiterId } };
  if (filters.startedRange?.gte || filters.startedRange?.lte)
    where.startDate = filters.startedRange;
  const terms = searchTerms(filters.q);
  if (terms.length)
    where.AND = terms.map((t) => ({
      OR: [
        { candidate: { fullName: { contains: t, mode: "insensitive" } } },
        { job: { title: { contains: t, mode: "insensitive" } } },
      ],
    }));
  return where;
}

/** The same filters for the two submission-backed views. */
function dealWhere(
  filters: PlacementListFilters,
  view: "starting" | "backed_out",
): Prisma.SubmissionWhereInput {
  const and: Prisma.SubmissionWhereInput[] = [
    view === "backed_out"
      ? { status: "BACKED_OUT" }
      : {
          OR: [
            { status: "OFFER_ACCEPTED" },
            {
              status: "JOINED",
              placement: { status: "ACTIVE", startDate: { gte: startOfTomorrow() } },
            },
          ],
        },
  ];
  if (filters.clientId?.length) and.push({ job: { clientId: { in: filters.clientId } } });
  if (filters.recruiterId?.length)
    and.push({ submittedById: { in: filters.recruiterId } });
  const range = filters.startedRange;
  if (range?.gte || range?.lte)
    and.push({
      OR: [
        { placement: { startDate: range } },
        { placement: null, expectedJoinDate: range },
      ],
    });
  for (const t of searchTerms(filters.q))
    and.push({
      OR: [
        { candidate: { fullName: { contains: t, mode: "insensitive" } } },
        { job: { title: { contains: t, mode: "insensitive" } } },
      ],
    });
  return { AND: and };
}

/** Rows per view under the current filters, for the tab counts. */
export async function countPlacementViews(filters: PlacementListFilters) {
  const db = await getScopedPrisma();
  const [active, starting, backed_out, ended] = await Promise.all([
    db.placement.count({ where: placementWhere(filters, "active") }),
    db.submission.count({ where: dealWhere(filters, "starting") }),
    db.submission.count({ where: dealWhere(filters, "backed_out") }),
    db.placement.count({ where: placementWhere(filters, "ended") }),
  ]);
  return { active, starting, backed_out, ended };
}

/** People due to start (soonest first) or deals that fell through (latest first). */
export async function listDeals(
  filters: PlacementListFilters,
  view: "starting" | "backed_out",
) {
  const PAGE_SIZE = await listPageSize();
  const db = await getScopedPrisma();
  // ponytail: loads the whole view and sorts here, because the due date comes
  // from the placement or the submission. Fine for hundreds of rows; store a
  // single due date if this ever reaches thousands.
  const raw = await db.submission.findMany({
    where: dealWhere(filters, view),
    select: {
      id: true,
      status: true,
      expectedJoinDate: true,
      backedOutBy: true,
      backoutReason: true,
      backoutNote: true,
      backedOutAt: true,
      backedOutFrom: true,
      updatedAt: true,
      candidate: { select: { fullName: true, deletedAt: true, erasedAt: true } },
      submittedBy: { select: { fullName: true } },
      placement: { select: { id: true, startDate: true } },
      job: {
        select: {
          title: true,
          status: true,
          deletedAt: true,
          erasedAt: true,
          client: { select: { name: true } },
          vendorRequirements: {
            where: { status: "OPEN" },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  });
  const today = new Date().toISOString().slice(0, 10);
  const all = raw.map(({ placement, expectedJoinDate, updatedAt, ...s }) => {
    // An accepted offer goes by the date on the offer, even if an older
    // placement row exists from an earlier join.
    const dueDate =
      s.status === "OFFER_ACCEPTED"
        ? expectedJoinDate
        : (placement?.startDate ?? expectedJoinDate);
    const req = s.job.vendorRequirements[0];
    return {
      ...s,
      placementId: s.status === "OFFER_ACCEPTED" ? null : (placement?.id ?? null),
      dueDate,
      overdue:
        view === "starting" &&
        dueDate !== null &&
        dueDate.toISOString().slice(0, 10) < today,
      canUndo: s.backedOutFrom !== null,
      // Only while the requirement can actually take someone new.
      refillHref:
        req && s.job.status === "OPEN" && !s.job.deletedAt
          ? `/vendor-portal/${req.id}/convert`
          : null,
      sortAt:
        view === "starting"
          ? (dueDate?.getTime() ?? Infinity)
          : -(s.backedOutAt ?? updatedAt).getTime(),
    };
  });
  all.sort((a, b) => (a.sortAt < b.sortAt ? -1 : a.sortAt > b.sortAt ? 1 : a.id < b.id ? -1 : 1));
  const total = all.length;
  const page = Math.min(
    Math.max(1, filters.page ?? 1),
    Math.max(1, Math.ceil(total / PAGE_SIZE)),
  );
  return { rows: all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total, page };
}

export type DealRow = Awaited<ReturnType<typeof listDeals>>["rows"][number];

export async function listPlacements(
  filters: PlacementListFilters,
  viewer: PlacementViewer,
  view: "active" | "ended",
) {
  const PAGE_SIZE = await listPageSize();
  const db = await getScopedPrisma();
  const where = placementWhere(filters, view);

  const sort = filters.sort ?? PLACEMENT_DEFAULT_SORT;
  const sortFn = PLACEMENT_SORTS[sort.key] ?? PLACEMENT_SORTS.start;
  const orderBy: Prisma.PlacementOrderByWithRelationInput[] = [
    sortFn(sort.dir),
    { id: "asc" },
  ];

  const total = await db.placement.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page ?? 1), totalPages);

  const raw = await db.placement.findMany({
    where,
    orderBy,
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: {
      candidate: {
        select: { id: true, fullName: true, deletedAt: true, erasedAt: true },
      },
      job: {
        select: {
          id: true,
          title: true,
          deletedAt: true,
          erasedAt: true,
          clientId: true,
          vendorId: true,
          client: { select: { name: true } },
          vendor: { select: { name: true } },
        },
      },
      submission: {
        select: {
          id: true,
          submittedBy: { select: { id: true, fullName: true } },
        },
      },
    },
  });

  const rows = raw.map((p) => maskRatesForViewer(flattenRates(p), viewer));

  return { rows, total, page };
}

export type PlacementListRow = Awaited<
  ReturnType<typeof listPlacements>
>["rows"][number];

/** Placement detail with extensions + submission + replacement (if set). */
export async function getPlacement(id: string) {
  const db = await getScopedPrisma();
  const raw = await db.placement.findUnique({
    where: { id },
    include: {
      candidate: {
        select: { id: true, seq: true, fullName: true, status: true },
      },
      job: {
        select: {
          id: true,
          seq: true,
          title: true,
          clientId: true,
          client: { select: { name: true } },
        },
      },
      submission: {
        select: {
          id: true,
          seq: true,
          submittedById: true,
          submittedBy: { select: { id: true, fullName: true } },
          status: true,
          backedOutBy: true,
          backoutReason: true,
          backoutNote: true,
          backedOutAt: true,
          backedOutFrom: true,
        },
      },
      replacementSubmission: {
        select: {
          id: true,
          seq: true,
          candidate: { select: { fullName: true } },
        },
      },
      extensions: {
        orderBy: { startDate: "asc" },
      },
    },
  });
  if (!raw) return null;
  return flattenRates(raw);
}

/** If this placement's submission was picked as the replacement on a prior
 *  placement's end-of-placement card, return that prior placement so we can
 *  surface a "Replaces PLC-007" pill. Returns null when this is not a
 *  replacement. */
export async function getPredecessorPlacement(submissionId: string) {
  const db = await getScopedPrisma();
  return db.placement.findFirst({
    where: { replacementSubmissionId: submissionId },
    select: {
      id: true,
      seq: true,
      candidate: { select: { fullName: true } },
    },
  });
}

/** Placements with both rates still at 0 — surfaces on the Dashboard
 *  "Needs attention" card so admins close the loop on JOINED transitions. */
export async function getRatesPendingPlacements(opts: { limit?: number } = {}) {
  const db = await getScopedPrisma();
  const limit = opts.limit ?? 5;
  const raw = await db.placement.findMany({
    where: {
      status: { in: ["ACTIVE", "EXTENDED"] },
      billRate: 0,
      payRate: 0,
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: {
      candidate: { select: { id: true, fullName: true } },
      job: { select: { id: true, title: true } },
    },
  });
  return raw.map((r) => ({
    id: r.id,
    seq: r.seq,
    candidate: r.candidate,
    job: r.job,
    startDate: r.startDate,
  }));
}

/** Placements for one candidate — detail-page sub-table. */
export async function getCandidatePlacements(
  candidateId: string,
  opts: { page?: number } = {},
) {
  const db = await getScopedPrisma();
  const where = { candidateId };
  const total = await db.placement.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / SUB_PAGE_SIZE));
  const page = Math.min(Math.max(1, opts.page ?? 1), totalPages);

  const raw = await db.placement.findMany({
    where,
    orderBy: { startDate: "desc" },
    skip: (page - 1) * SUB_PAGE_SIZE,
    take: SUB_PAGE_SIZE,
    include: {
      job: {
        select: {
          id: true,
          title: true,
          clientId: true,
          client: { select: { name: true } },
        },
      },
    },
  });
  return { rows: raw.map(flattenRates), total, page };
}

export type CandidatePlacementRow = Awaited<
  ReturnType<typeof getCandidatePlacements>
>["rows"][number];

/** The one currently-active placement for a candidate, if any. Used by the
 *  candidate detail page to render the "Currently placed" pinned card. */
export async function getActivePlacementForCandidate(candidateId: string) {
  const db = await getScopedPrisma();
  const raw = await db.placement.findFirst({
    where: {
      candidateId,
      status: { in: ["ACTIVE", "EXTENDED"] },
    },
    orderBy: { startDate: "desc" },
    include: {
      job: {
        select: {
          id: true,
          title: true,
          clientId: true,
          client: { select: { name: true } },
        },
      },
    },
  });
  if (!raw) return null;
  return flattenRates(raw);
}

/** Candidates already submitted to a given job — used by the End-placement
 *  form's replacement picker. Excludes the original placement's own
 *  submission and any submission already used as a replacement elsewhere. */
export async function getReplacementCandidates(opts: {
  jobId: string;
  excludeSubmissionId: string;
}) {
  const db = await getScopedPrisma();
  return db.submission.findMany({
    where: {
      jobId: opts.jobId,
      id: { not: opts.excludeSubmissionId },
      replacementFor: null,
      // A dead-end submission (rejected / backed out) or a deleted candidate
      // isn't a viable replacement.
      status: { notIn: ["REJECTED", "BACKED_OUT"] },
      candidate: { deletedAt: null },
    },
    orderBy: { submittedAt: "desc" },
    select: {
      id: true,
      seq: true,
      candidate: { select: { fullName: true } },
      status: true,
    },
  });
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/** What the edit form opens with, by field name, matching what an untouched
 *  form posts. Rates only for someone who can edit them (others never see the
 *  inputs, so the form doesn't post them). */
export function placementEditValues(
  p: {
    startDate: Date;
    endDate: Date | null;
    billRate: Prisma.Decimal | number;
    payRate: Prisma.Decimal | number;
    clientPoNumber: string | null;
    invoiceRef: string | null;
    onsiteManagerName: string | null;
    onsiteManagerEmail: string | null;
    organisation: string | null;
    teamLead: string | null;
    interviewDate: Date | null;
    placementDate: Date | null;
    remarks: string | null;
  },
  withRates: boolean,
): Record<string, string> {
  const na = (v: unknown) => (v == null || v === "" ? "1" : "");
  return {
    startDate: day(p.startDate),
    endDate: day(p.endDate),
    endDate__na: na(p.endDate),
    ...(withRates ? { billRate: String(Number(p.billRate)), payRate: String(Number(p.payRate)) } : {}),
    clientPoNumber: p.clientPoNumber ?? "",
    clientPoNumber__na: na(p.clientPoNumber),
    invoiceRef: p.invoiceRef ?? "",
    invoiceRef__na: na(p.invoiceRef),
    onsiteManagerName: p.onsiteManagerName ?? "",
    onsiteManagerName__na: na(p.onsiteManagerName),
    onsiteManagerEmail: p.onsiteManagerEmail ?? "",
    onsiteManagerEmail__na: na(p.onsiteManagerEmail),
    organisation: p.organisation ?? "",
    organisation__na: na(p.organisation),
    teamLead: p.teamLead ?? "",
    teamLead__na: na(p.teamLead),
    interviewDate: day(p.interviewDate),
    interviewDate__na: na(p.interviewDate),
    placementDate: day(p.placementDate),
    placementDate__na: na(p.placementDate),
    remarks: p.remarks ?? "",
  };
}

export const PLACEMENT_EDIT_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries({
    startDate: "Start date",
    endDate: "End date",
    billRate: "Bill rate",
    payRate: "Pay rate",
    clientPoNumber: "Client PO #",
    invoiceRef: "Invoice ref",
    onsiteManagerName: "Onsite manager",
    onsiteManagerEmail: "Onsite manager email",
    organisation: "Organisation",
    teamLead: "Lead",
    interviewDate: "Date of interview",
    placementDate: "Date of placement",
    remarks: "Remarks",
  }).flatMap(([k, v]) => [[k, v], [`${k}__na`, v]]),
);
