import { ListLayout, ListTools } from "@/components/ui/list-layout";
import Link from "next/link";
import { Plus, Send, Trash2, ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { buttonClass } from "@/components/ui/button";
import { VendorRequirementsTable } from "@/components/vendor-portal/vendor-requirements-table";
import { FilterBar, type FilterDef } from "@/components/ui/filter-bar";
import { StatusTabs } from "@/components/ui/status-tabs";
import { getCurrentUser, getScopedPrisma } from "@/lib/session";
import { canManageRequirements, hasFullAccess, canTrashRecords } from "@/lib/permissions";
import {
  listVendorRequirements,
  REQUIREMENT_SORT_KEYS,
  REQUIREMENT_DEFAULT_SORT,
  type VendorRequirementFilters,
} from "@/server/queries/requirements";
import {
  listClients,
  listVendors,
  listActiveRecruiterOptions,
} from "@/server/queries/org";
import {
  parseSort,
  parsePage,
  parseList,
  parseDateRange,
} from "@/lib/filters";
import {
  JOB_STATUSES,
  JOB_STATUS_LABEL,
  DISCIPLINES,
  DISCIPLINE_LABEL,
  JOB_SOURCE_TYPE_LABEL,
} from "@/lib/labels";
import type {
  JobStatus,
  Discipline,
  JobSourceType,
} from "@/generated/prisma/enums";
import { listPageSize } from "@/server/page-size";

export const metadata = { title: "Requirements" };

function clean(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  const trimmed = single?.trim();
  return trimmed ? trimmed : undefined;
}

/** Keep only the allowed values of a multi-select param. */
function pick<T extends string>(values: string[], allowed: readonly T[]): T[] {
  return values.filter((v): v is T =>
    (allowed as readonly string[]).includes(v),
  );
}

export default async function VendorPortalPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const PAGE_SIZE = await listPageSize();
  const db = await getScopedPrisma();
  const sp = await searchParams;
  const current = {
    q: clean(sp.q),
    // Absent = the default "Open" subset; "__all__" (cleared pill) = everything.
    status: sp.status === undefined ? ["OPEN"] : (parseList(sp.status) ?? []),
    discipline: parseList(sp.discipline) ?? [],
    sourceType: parseList(sp.sourceType) ?? [],
    missing: clean(sp.missing) === "1",
    clientId: parseList(sp.clientId),
    vendorId: parseList(sp.vendorId),
    recruiterId: parseList(sp.recruiterId),
  };

  const sort = parseSort(
    clean(sp.sort),
    clean(sp.dir),
    REQUIREMENT_SORT_KEYS,
    REQUIREMENT_DEFAULT_SORT,
  );

  const user = await getCurrentUser();
  const canTrash = canTrashRecords(user);
  const isTrashView = canTrash && clean(sp.trash) === "1";
  const filters: VendorRequirementFilters = {
    q: current.q,
    jobStatus: isTrashView
      ? undefined
      : pick<JobStatus>(current.status, JOB_STATUSES),
    discipline: pick<Discipline>(current.discipline, DISCIPLINES),
    sourceType: pick<JobSourceType>(
      current.sourceType,
      Object.keys(JOB_SOURCE_TYPE_LABEL) as JobSourceType[],
    ),
    missing: current.missing,
    trash: isTrashView,
    clientId: current.clientId,
    vendorId: current.vendorId,
    recruiterId: current.recruiterId,
    receivedRange: parseDateRange({
      preset: clean(sp.preset),
      from: clean(sp.from),
      to: clean(sp.to),
    }),
    sort,
    page: parsePage(clean(sp.page)),
  };

  const [{ rows, total, page, statusCounts }, clients, vendors, recruiters, trashCount] =
    await Promise.all([
      listVendorRequirements(filters),
      listClients(),
      listVendors(),
      listActiveRecruiterOptions(),
      canTrash
        ? db.vendorRequirement.count({
            where: { job: { deletedAt: { not: null }, erasedAt: null } },
          })
        : Promise.resolve(0),
    ]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canManage = canManageRequirements(user ?? undefined);

  // Submit-mode: arrived from a bench/candidate "Submit to a requirement" button.
  // Surface a banner + turn each row's ID cell into a "Submit here →" link that
  // carries the candidate into the convert flow.
  const submitCandidateId = clean(sp.submitCandidateId);
  const submitCandidate = submitCandidateId
    ? await db.candidate.findFirst({
        where: { id: submitCandidateId, deletedAt: null },
        select: { fullName: true },
      })
    : null;

  return (
    <ListLayout total={total}>
      {isTrashView && (
        <Link
          href="/vendor-portal"
          className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to requirements
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          count={isTrashView ? total : undefined}
          title={isTrashView ? "Trash" : "Requirements"}
          description={
            isTrashView
              ? "Requirements whose job is in trash — open one to restore it."
              : "Every requirement — the job, its terms and rates, and the candidates submitted to it."
          }
        />
        <div className="flex flex-wrap gap-2">
          {isTrashView && <ListTools basePath="/vendor-portal" />}
          {!isTrashView && canTrash && (
            <Link
              href="/vendor-portal?trash=1"
              className={buttonClass("secondary")}
            >
              <Trash2 className="h-4 w-4" />
              Trash{trashCount > 0 ? ` (${trashCount})` : ""}
            </Link>
          )}
          {!isTrashView && canManage && (
            <Link href="/vendor-portal/new" className={buttonClass("primary")}>
              <Plus className="h-4 w-4" />
              New requirement
            </Link>
          )}
        </div>
      </div>

      {submitCandidate && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <Send className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Submitting{" "}
            <span className="font-semibold">{submitCandidate.fullName}</span> —
            pick an open requirement below and click{" "}
            <span className="font-medium">Submit</span> to create the submission
            (prefilled and editable).
          </p>
        </div>
      )}

      {!isTrashView && (
        <StatusTabs
          resultCount={total}
          basePath="/vendor-portal"
          counts={statusCounts}
          defaultStatuses={["OPEN"]}
          allValue="__all__"
          tabs={[
            ...JOB_STATUSES.map((st) => ({ label: JOB_STATUS_LABEL[st], statuses: [st] })),
            { label: "All", statuses: null },
          ]}
        />
      )}

      {!isTrashView && (
        <RequirementFilters
          clients={clients}
          vendors={vendors}
          recruiters={recruiters}
        />
      )}

      {total === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-sm text-slate-500">
            No vendor requirements match these filters.
            {canManage ? (
              <>
                {" "}
                <Link
                  href="/vendor-portal/new"
                  className="font-medium text-indigo-600 hover:underline"
                >
                  Create one
                </Link>{" "}
                to start planning.
              </>
            ) : null}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <VendorRequirementsTable
            rows={rows}
            pageOffset={(page - 1) * PAGE_SIZE}
            submitCandidateId={submitCandidate ? submitCandidateId : undefined}
            canBulk={hasFullAccess(user) && !isTrashView}
          />
          <Pagination pageSize={PAGE_SIZE} page={page} totalPages={totalPages} total={total} />
        </div>
      )}
    </ListLayout>
  );
}

function RequirementFilters({
  clients,
  vendors,
  recruiters,
}: {
  clients: { id: string; name: string }[];
  vendors: { id: string; name: string }[];
  recruiters: { id: string; fullName: string }[];
}) {
  const filters: FilterDef[] = [
    { kind: "date", label: "Received", primary: true },
    {
      kind: "select",
      param: "status",
      label: "Status",
      multi: true,
      tabs: JOB_STATUSES.map((st) => [st]),
      defaultValues: ["OPEN"],
      defaultValuesLabel: "Open",
      options: [
        ...JOB_STATUSES.map((s) => ({ value: s, label: JOB_STATUS_LABEL[s] })),
      ],
    },
    {
      kind: "select",
      param: "missing",
      label: "Missing details",
      primary: true,
      options: [
        { value: "", label: "Any" },
        { value: "1", label: "Missing details" },
      ],
    },
    {
      kind: "select",
      param: "discipline",
      label: "IT / Non-IT",
      multi: true,
      options: [
        { value: "", label: "All" },
        ...DISCIPLINES.map((d) => ({ value: d, label: DISCIPLINE_LABEL[d] })),
      ],
    },
    {
      kind: "select",
      param: "sourceType",
      label: "Source",
      multi: true,
      options: [
        { value: "", label: "All sources" },
        ...Object.entries(JOB_SOURCE_TYPE_LABEL).map(([value, label]) => ({
          value,
          label,
        })),
      ],
    },
    {
      kind: "select",
      param: "clientId",
      label: "Client",
      primary: true,
      searchable: true,
      multi: true,
      options: [
        { value: "", label: "All clients" },
        ...clients.map((c) => ({ value: c.id, label: c.name })),
      ],
    },
    {
      kind: "select",
      param: "vendorId",
      label: "Vendor",
      primary: true,
      searchable: true,
      multi: true,
      options: [
        { value: "", label: "All vendors" },
        ...vendors.map((v) => ({ value: v.id, label: v.name })),
      ],
    },
    {
      kind: "select",
      param: "recruiterId",
      label: "Recruiter",
      searchable: true,
      multi: true,
      options: [
        { value: "", label: "All recruiters" },
        ...recruiters.map((r) => ({ value: r.id, label: r.fullName })),
      ],
    },
  ];

  return (
    <FilterBar
      basePath="/vendor-portal"
      search={{ param: "q", placeholder: "Title, client, vendor, candidate, ID" }}
      filters={filters}
    />
  );
}
