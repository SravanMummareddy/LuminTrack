"use client";

import { useState } from "react";
import Link from "next/link";
import { Send } from "lucide-react";
import { Table, Th, Td, cardLinkRaise, titleClamp } from "@/components/ui/table";
import { SortableHeader } from "@/components/ui/sortable-header";
import { MobileSort } from "@/components/ui/mobile-sort";
import { Badge } from "@/components/ui/badge";
import { ColumnsMenu } from "@/components/ui/columns-menu";
import {
  JOB_STATUS_LABEL,
  JOB_STATUS_TONE,
  BENCH_ENGAGEMENT_LABEL,
} from "@/lib/labels";
import { JobBulkBar } from "@/components/jobs/job-bulk-bar";
import { missingRequirementDetails } from "@/lib/requirement-missing";
import {
  formatDate,
  formatRate,
  formatVprPay,
  formatVendorRequirementDisplayId,
} from "@/lib/format";
import { useColumnPrefs, type ColumnPrefs } from "@/lib/use-column-prefs";
import type { VendorRequirementRow } from "@/server/queries/requirements";

/** Extra per-render context. In "submit mode" (a candidate is being submitted
 *  from the bench/candidate page) the ID cell links straight to the convert
 *  page with the candidate preselected, instead of the requirement detail. */
type RenderCtx = { submitCandidateId?: string };

type Column = {
  key: string;
  label: string;
  sortKey?: string;
  sortDefaultDir?: "asc" | "desc";
  align?: "right" | "center";
  defaultVisible: boolean;
  render: (
    row: VendorRequirementRow,
    rowNumber: number,
    ctx: RenderCtx,
  ) => React.ReactNode;
};

const COLUMNS: Column[] = [
  {
    key: "sno",
    label: "S.No",
    align: "right",
    defaultVisible: false,
    render: (_r, n) => (
      <Td label="S.No" secondary className="text-right tabular-nums">
        {n}
      </Td>
    ),
  },
  {
    key: "id",
    label: "ID",
    defaultVisible: true,
    render: (r, _n, ctx) =>
      ctx.submitCandidateId ? (
        // Submit mode: keep the requirement id (links to the detail) and add an
        // inline Submit action (links to the convert flow, candidate preselected).
        <Td label="ID" className="whitespace-nowrap">
          <span className="inline-flex items-center gap-2.5">
            <Link
              href={`/vendor-portal/${r.id}`}
              className="font-mono text-xs text-indigo-600 hover:underline"
            >
              {formatVendorRequirementDisplayId(r)}
            </Link>
            <Link
              href={`/vendor-portal/${r.id}/convert?candidateId=${ctx.submitCandidateId}`}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
            >
              <Send className="h-3.5 w-3.5" />
              Submit
            </Link>
          </span>
        </Td>
      ) : (
        <Td
          label="ID"
          secondary
          className="whitespace-nowrap font-mono text-xs"
        >
          <Link
            href={`/vendor-portal/${r.id}`}
            className="text-indigo-600 hover:underline"
          >
            {formatVendorRequirementDisplayId(r)}
          </Link>
        </Td>
      ),
  },
  {
    key: "job",
    label: "Title",
    sortKey: "job",
    defaultVisible: true,
    render: (r) => {
      const missing = missingRequirementDetails({
        description: r.job.description,
        location: r.job.location ?? r.location,
        engagement: r.engagement,
        billRate: r.billRate,
        payRate: r.payRate,
        payRateC2c: r.payRateC2c,
        recruiterId: r.recruiterId,
      });
      return (
        <Td heading className="min-w-[13rem]">
          <span className="md:flex md:items-center">
            <Link
              href={`/vendor-portal/${r.id}`}
              title={r.job.title}
              className={`${cardLinkRaise} ${titleClamp} font-medium text-slate-800 hover:underline`}
            >
              {r.job.title}
            </Link>
            {missing.length > 0 && (
              <span
                title={`Missing: ${missing.map((m) => m.label).join(", ")}`}
                className="ml-2 inline-block shrink-0 whitespace-nowrap rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200"
              >
                {missing.length} missing
              </span>
            )}
          </span>
        </Td>
      );
    },
  },
  {
    key: "status",
    label: "Status",
    sortKey: "status",
    defaultVisible: true,
    render: (r) => (
      <Td label="Status">
        <Badge tone={JOB_STATUS_TONE[r.job.status]}>
          {JOB_STATUS_LABEL[r.job.status]}
        </Badge>
      </Td>
    ),
  },
  // Hidden-by-default columns — the rest of the sheet's fields.
  {
    key: "submissions",
    label: "Submissions",
    sortKey: "submissions",
    align: "center",
    defaultVisible: true,
    render: (r) => (
      <Td label="Submissions" className="text-center tabular-nums">
        <Link
          href={`/vendor-portal/${r.id}`}
          className={
            r._count.submissions > 0
              ? "font-medium text-indigo-600 hover:underline"
              : "text-slate-300 hover:underline"
          }
        >
          {r._count.submissions}
        </Link>
      </Td>
    ),
  },
  {
    key: "candidate",
    // The candidates actually submitted against this requirement (VPR-first).
    // First couple as chips + "+N" for the rest; the cell links to the detail.
    label: "Candidates",
    defaultVisible: true,
    render: (r) => {
      const extra = r._count.submissions - Math.min(1, r.submissions.length);
      return (
        <Td label="Candidates">
          {r._count.submissions === 0 ? (
            <span className="whitespace-nowrap text-sm text-slate-500">
              No candidates yet
            </span>
          ) : (
            <Link
              href={`/vendor-portal/${r.id}`}
              className="inline-flex items-center gap-1 whitespace-nowrap"
            >
              {r.submissions.slice(0, 1).map((s) => (
                <span
                  key={s.id}
                  className="whitespace-nowrap rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
                >
                  {s.candidate?.fullName ?? "—"}
                </span>
              ))}
              {extra > 0 && (
                <span className="text-xs text-slate-500">+{extra}</span>
              )}
            </Link>
          )}
        </Td>
      );
    },
  },
  {
    key: "vendor",
    label: "Vendor",
    sortKey: "vendor",
    defaultVisible: true,
    render: (r) => (
      <Td label="Vendor" secondary>
        {r.job.vendor?.name ?? "—"}
      </Td>
    ),
  },
  {
    key: "client",
    label: "Client",
    sortKey: "client",
    defaultVisible: true,
    render: (r) => (
      <Td label="Client" secondary>
        {r.job.client?.name ?? "—"}
      </Td>
    ),
  },
  {
    key: "pay",
    label: "Pay",
    sortKey: "pay",
    align: "right",
    defaultVisible: true,
    render: (r) => (
      <Td label="Pay" className="whitespace-nowrap text-right tabular-nums">
        {formatVprPay(r)}
      </Td>
    ),
  },
  {
    key: "bill",
    label: "Bill",
    sortKey: "bill",
    align: "right",
    defaultVisible: true,
    render: (r) => (
      <Td label="Bill" className="text-right tabular-nums">
        {formatRate(r.billRate)}
      </Td>
    ),
  },
  {
    key: "location",
    label: "Location",
    sortKey: "location",
    defaultVisible: false,
    render: (r) => (
      <Td label="Location" secondary>
        {r.location ?? r.job.location ?? "—"}
      </Td>
    ),
  },
  {
    key: "engagement",
    label: "C2C/W2",
    sortKey: "engagement",
    defaultVisible: true,
    render: (r) => (
      <Td label="C2C/W2" secondary>
        {r.engagement ? BENCH_ENGAGEMENT_LABEL[r.engagement] : "—"}
      </Td>
    ),
  },
  {
    key: "recruiter",
    label: "Recruiter",
    sortKey: "recruiter",
    defaultVisible: true,
    render: (r) => (
      <Td label="Recruiter" secondary>
        {r.recruiter?.fullName ?? "—"}
      </Td>
    ),
  },
  {
    key: "teamLead",
    label: "Team lead",
    sortKey: "teamLead",
    defaultVisible: false,
    render: (r) => (
      <Td label="Team lead" secondary>
        {r.teamLead ?? "—"}
      </Td>
    ),
  },
  {
    key: "vendorRecruiter",
    label: "Vendor recruiter",
    sortKey: "vendorRecruiter",
    defaultVisible: false,
    render: (r) => (
      <Td label="Vendor recruiter" secondary>
        {r.vendorRecruiterName ||
          r.job.vendor?.recruitedBy?.fullName ||
          r.job.vendor?.recruitedByName ||
          "—"}
      </Td>
    ),
  },
  {
    key: "created",
    label: "Created",
    sortKey: "created",
    sortDefaultDir: "desc",
    defaultVisible: false,
    render: (r) => (
      <Td label="Created" secondary className="whitespace-nowrap">
        {formatDate(r.createdAt)}
      </Td>
    ),
  },
  {
    key: "updated",
    label: "Updated",
    sortKey: "updated",
    sortDefaultDir: "desc",
    defaultVisible: false,
    render: (r) => (
      <Td label="Updated" secondary className="whitespace-nowrap">
        {formatDate(r.updatedAt)}
      </Td>
    ),
  },
];

const STORAGE_KEY = "lumintrack.vendorRequirements.columns";
const STORAGE_VERSION = 1;
const DEFAULTS: ColumnPrefs = {
  visible: COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key),
  order: COLUMNS.map((c) => c.key),
};

export function VendorRequirementsTable({
  rows,
  pageOffset = 0,
  countLabel,
  submitCandidateId,
  canBulk = false,
}: {
  rows: VendorRequirementRow[];
  /** Managers: row checkboxes + bulk status (acts on each row's job). */
  canBulk?: boolean;
  pageOffset?: number;
  /** e.g. "22 requirements" — shown before the column count. */
  countLabel?: string;
  /** Submit-mode: when set, each row's ID cell becomes a "Submit here →" link to
   *  the convert page with this candidate preselected. */
  submitCandidateId?: string;
}) {
  const [prefs, setPrefs] = useColumnPrefs(
    STORAGE_KEY,
    STORAGE_VERSION,
    DEFAULTS,
  );

  // Selection is by JOB id — the bulk status action changes the job, and its
  // requirement follows (syncRequirementsTx).
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const pageIds = rows.map((r) => r.job.id);
  const allSelected =
    pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const checkboxClass =
    "h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-2 focus:ring-indigo-200";

  const byKey = new Map(COLUMNS.map((c) => [c.key, c]));
  const orderedCols = prefs.order
    .map((k) => byKey.get(k))
    .filter((c): c is Column => Boolean(c));
  const visibleCols = orderedCols.filter((c) => prefs.visible.includes(c.key));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-500" suppressHydrationWarning>
          {rows.length === 0
            ? null
            : countLabel}
        </p>
        <ColumnsMenu
          columns={orderedCols.map((c) => ({ key: c.key, label: c.label }))}
          prefs={prefs}
          onChange={setPrefs}
          defaults={DEFAULTS}
        />
      </div>

      {canBulk && selected.size > 0 && (
        <JobBulkBar
          selectedIds={[...selected]}
          selectedStatuses={rows
            .filter((r) => selected.has(r.job.id))
            .map((r) => r.job.status)}
          onDone={() => setSelected(new Set())}
        />
      )}

      <MobileSort
        options={visibleCols
          .filter((c) => c.sortKey)
          .map((c) => ({
            column: c.sortKey!,
            label: c.label,
            defaultDir: c.sortDefaultDir,
          }))}
      />

      <Table>
        <thead className="border-b border-slate-200 bg-slate-50">
          <tr>
            {canBulk && (
              <Th className="w-8">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() =>
                    setSelected(allSelected ? new Set() : new Set(pageIds))
                  }
                  aria-label="Select all on this page"
                  className={checkboxClass}
                />
              </Th>
            )}
            {visibleCols.map((c) =>
              c.sortKey ? (
                <SortableHeader
                  key={c.key}
                  column={c.sortKey}
                  label={c.label}
                  align={c.align}
                  defaultDir={c.sortDefaultDir}
                />
              ) : (
                <Th
                  key={c.key}
                  className={
                    c.align === "right"
                      ? "text-right"
                      : c.align === "center"
                        ? "text-center"
                        : ""
                  }
                >
                  {c.label}
                </Th>
              ),
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row, idx) => (
            <tr key={row.id} className="hover:bg-slate-50">
              {canBulk && (
                <Td className="w-8 max-md:hidden">
                  <input
                    type="checkbox"
                    checked={selected.has(row.job.id)}
                    onChange={() => toggle(row.job.id)}
                    aria-label={`Select ${row.job.title}`}
                    className={checkboxClass}
                  />
                </Td>
              )}
              {visibleCols.map((c) => (
                <RenderCell
                  key={c.key}
                  column={c}
                  row={row}
                  rowNumber={pageOffset + idx + 1}
                  ctx={{ submitCandidateId }}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function RenderCell({
  column,
  row,
  rowNumber,
  ctx,
}: {
  column: Column;
  row: VendorRequirementRow;
  rowNumber: number;
  ctx: RenderCtx;
}) {
  return <>{column.render(row, rowNumber, ctx)}</>;
}
