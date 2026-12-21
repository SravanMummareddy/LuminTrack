import { notFound } from "next/navigation";
import Link from "next/link";
import { BackLink } from "@/components/ui/back-link";
import { Badge } from "@/components/ui/badge";
import { ActivityTimeline } from "@/components/timeline/activity-timeline";
import { ExtensionHistory } from "@/components/placements/extension-history";
import { PlacementEditButton } from "@/components/placements/placement-edit-form";
import { PlacementEndButton, UndoEndButton } from "@/components/placements/placement-end-form";
import { editBaseline } from "@/lib/edit-merge";
import { placementEditValues } from "@/server/queries/placements";
import { BackoutButton, UndoBackoutButton } from "@/components/placements/backout-dialog";
import { backoutSummary } from "@/lib/backout";
import {
  getPlacement,
  getPredecessorPlacement,
  getReplacementCandidates,
} from "@/server/queries/placements";
import { getExpiringDocumentsForCandidate } from "@/server/queries/candidates";
import { getTimelineFor } from "@/server/queries/timeline";
import {
  PLACEMENT_STATUS_LABEL,
  PLACEMENT_STATUS_TONE,
  PLACEMENT_END_REASON_LABEL,
  MARGIN_AMBER_THRESHOLD_PCT,
} from "@/lib/labels";
import {
  formatCandidateDisplayId,
  formatDate,
  formatPlacementDisplayId,
  formatSubmissionDisplayId,
} from "@/lib/format";
import { requireUser } from "@/lib/session";
import { canViewFinancials, hasFullAccess, isManagerTier } from "@/lib/permissions";
import { OrgEntityLink } from "@/components/settings/org-entity-link";

export const metadata = { title: "Placement" };

function SummaryItem({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm text-slate-800">{children}</dd>
    </div>
  );
}

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 className="mb-3 text-sm font-semibold text-slate-700">{title}</h2>
      {children}
    </section>
  );
}

function money(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export default async function PlacementDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [user, placement] = await Promise.all([
    requireUser(),
    getPlacement(id),
  ]);
  if (!placement) notFound();

  // Rates editable for admins or the submitting recruiter.
  const canManageRates =
    hasFullAccess(user) ||
    placement.submission.submittedById === user.id;
  // Seeing rates follows the list's rule: financials:view, or your own deal.
  const canSeeRates = canViewFinancials(user) || canManageRates;
  // Anyone with placements access can extend / end (rates inside those forms
  // are gated separately).
  const canExtend =
    placement.status === "ACTIVE" || placement.status === "EXTENDED";

  const [timeline, replacements, predecessor, expiringDocs] = await Promise.all([
    getTimelineFor("CANDIDATE", placement.candidateId),
    canExtend
      ? getReplacementCandidates({
          jobId: placement.jobId,
          excludeSubmissionId: placement.submission.id,
        })
      : Promise.resolve([]),
    getPredecessorPlacement(placement.submission.id),
    // Only surface expiring-docs compliance signal while the placement is live.
    canExtend
      ? getExpiringDocumentsForCandidate(placement.candidateId, user, {
          withinDays: 30,
        })
      : Promise.resolve([]),
  ]);

  const CATEGORY_LABEL: Record<string, string> = {
    IDENTITY: "Identity",
    WORK_AUTH: "Work authorization",
    EDUCATION: "Education",
    EMPLOYMENT: "Employment",
  };

  const ratesPending = placement.billRate === placement.payRate;
  const marginTone =
    placement.margin < 0
      ? "text-red-600"
      : placement.marginPct !== null && placement.marginPct < MARGIN_AMBER_THRESHOLD_PCT
        ? "text-amber-700"
        : "text-slate-900";

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <BackLink fallbackHref="/placements" />

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs text-slate-500">
            {formatPlacementDisplayId(placement)}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            {placement.candidate.fullName}
          </h1>
          <p className="mt-0.5 text-sm">
            <Link
              href={`/candidates/${placement.candidate.id}`}
              className="font-medium text-indigo-600 hover:underline"
            >
              View candidate {formatCandidateDisplayId(placement.candidate)}
            </Link>
          </p>
          <p className="mt-1 text-sm text-slate-500">
            on{" "}
            <Link
              href={`/jobs/${placement.job.id}`}
              className="text-indigo-600 hover:underline"
            >
              {placement.job.title}
            </Link>{" "}
            ·{" "}
            <OrgEntityLink
              kind="client"
              id={placement.job.clientId}
              name={placement.job.client.name}
              isManager={isManagerTier(user)}
            />
          </p>
          {predecessor && (
            <p className="mt-2 text-xs text-slate-600">
              Replaces{" "}
              <Link
                href={`/placements/${predecessor.id}`}
                className="font-mono text-indigo-600 hover:underline"
              >
                PLC-{String(predecessor.seq).padStart(3, "0")}
              </Link>{" "}
              ({predecessor.candidate.fullName})
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={PLACEMENT_STATUS_TONE[placement.status]}>
            {PLACEMENT_STATUS_LABEL[placement.status]}
          </Badge>
          <PlacementEditButton
            placement={{
              id: placement.id,
              baseline: editBaseline(placementEditValues(placement, canManageRates)),
              startDate: placement.startDate,
              endDate: placement.endDate,
              // Don't ship real rates into client props for a viewer who can't
              // manage them — the rate inputs only render when canManageRates,
              // so 0 is a safe placeholder that never reaches the screen.
              billRate: canManageRates ? placement.billRate : 0,
              payRate: canManageRates ? placement.payRate : 0,
              clientPoNumber: placement.clientPoNumber,
              invoiceRef: placement.invoiceRef,
              onsiteManagerName: placement.onsiteManagerName,
              onsiteManagerEmail: placement.onsiteManagerEmail,
              organisation: placement.organisation,
              teamLead: placement.teamLead,
              interviewDate: placement.interviewDate,
              placementDate: placement.placementDate,
              remarks: placement.remarks,
            }}
            canManageRates={canManageRates}
          />
          {placement.status === "ACTIVE" && placement.submission.status === "JOINED" && (
            <BackoutButton
              submissionId={placement.submission.id}
              name={placement.candidate.fullName}
              dueDate={placement.startDate}
            />
          )}
          {placement.status === "BACKED_OUT" && placement.submission.backedOutFrom && (
            <UndoBackoutButton
              submissionId={placement.submission.id}
              name={placement.candidate.fullName}
            />
          )}
          {canExtend && (
            <PlacementEndButton
              placementId={placement.id}
              replacements={replacements}
              planned={
                placement.endReason
                  ? { reason: placement.endReason, date: placement.endDate }
                  : undefined
              }
            />
          )}
          {(placement.status === "ENDED" || placement.status === "TERMINATED") &&
            placement.submission.status === "JOINED" && (
              <UndoEndButton placementId={placement.id} name={placement.candidate.fullName} />
            )}
        </div>
      </header>

      {canExtend && placement.endReason && placement.endDate && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Ending {formatDate(placement.endDate)} · {PLACEMENT_END_REASON_LABEL[placement.endReason]}.
          {" "}{placement.candidate.fullName} stays Placed until then.
        </p>
      )}

      <Card title="Summary">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <SummaryItem
            label={placement.status === "BACKED_OUT" ? "Was due to start" : "Start"}
          >
            {formatDate(placement.startDate)}</SummaryItem>
          <SummaryItem label="End">
            {placement.endDate ? formatDate(placement.endDate) : "Open-ended"}
          </SummaryItem>
          <SummaryItem label="Bill">
            {canSeeRates ? money(placement.billRate) : "—"}
          </SummaryItem>
          <SummaryItem label="Pay">
            {canSeeRates ? money(placement.payRate) : "—"}
          </SummaryItem>
          <SummaryItem label="Client rate">
            {!canSeeRates
              ? "—"
              : placement.clientRate != null
                ? money(placement.clientRate)
                : "Undisclosed"}
          </SummaryItem>
          <SummaryItem label="Margin">
            {canSeeRates ? (
              ratesPending ? (
                <span className="text-amber-700">⚠ Rates pending</span>
              ) : (
                <span className={marginTone}>
                  {money(placement.margin)}
                  {placement.marginPct !== null && (
                    <span className="ml-1 text-xs text-slate-500">
                      ({placement.marginPct.toFixed(1)}%)
                    </span>
                  )}
                </span>
              )
            ) : (
              "—"
            )}
          </SummaryItem>
          <SummaryItem label="Recruiter">
            {placement.submission.submittedBy.fullName}
          </SummaryItem>
          <SummaryItem label="Submission">
            <Link
              href={`/submissions/${placement.submission.id}`}
              className="text-indigo-600 hover:underline"
            >
              {formatSubmissionDisplayId(placement.submission)}
            </Link>
          </SummaryItem>
          <SummaryItem label="Candidate">
            <Link
              href={`/candidates/${placement.candidate.id}`}
              className="text-indigo-600 hover:underline"
            >
              View profile
            </Link>
          </SummaryItem>
        </dl>
      </Card>

      {expiringDocs.length > 0 && (
        <section className="rounded-lg border border-amber-300 bg-amber-50 p-4">
          <h2 className="mb-2 text-sm font-semibold text-amber-900">
            Documents expiring soon
          </h2>
          <ul className="space-y-1.5 text-sm text-amber-900">
            {expiringDocs.map((d) => {
              const days = d.daysUntilExpiry ?? 0;
              const tone =
                days < 0 ? "text-red-700" : days < 15 ? "text-red-700" : "text-amber-800";
              const suffix =
                days < 0 ? `EXPIRED ${Math.abs(days)}d ago` : `${days}d left`;
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-amber-700">
                    {CATEGORY_LABEL[d.category] ?? d.category}
                  </span>
                  <Link
                    href={`/candidates/${placement.candidate.id}#documents`}
                    className="text-amber-900 hover:underline"
                  >
                    {d.label}
                  </Link>
                  <span className={`text-xs font-medium ${tone}`}>{suffix}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <Card title="Details">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <SummaryItem label="Organisation">
            {placement.organisation ?? "—"}
          </SummaryItem>
          <SummaryItem label="Lead">{placement.teamLead ?? "—"}</SummaryItem>
          <SummaryItem label="Date of interview">
            {placement.interviewDate ? formatDate(placement.interviewDate) : "—"}
          </SummaryItem>
          <SummaryItem label="Date of placement">
            {placement.placementDate ? formatDate(placement.placementDate) : "—"}
          </SummaryItem>
          <SummaryItem label="Client PO #">
            {placement.clientPoNumber ?? "—"}
          </SummaryItem>
          <SummaryItem label="Invoice ref">
            {placement.invoiceRef ?? "—"}
          </SummaryItem>
          <SummaryItem label="Onsite manager">
            {placement.onsiteManagerName ?? "—"}
            {placement.onsiteManagerEmail && (
              <span className="ml-1 text-xs text-slate-500">
                ({placement.onsiteManagerEmail})
              </span>
            )}
          </SummaryItem>
          {placement.remarks && (
            <div className="col-span-2 sm:col-span-3">
              <SummaryItem label="Remarks">{placement.remarks}</SummaryItem>
            </div>
          )}
        </dl>
      </Card>

      <ExtensionHistory
        placementId={placement.id}
        extensions={placement.extensions}
        currentEnd={placement.endDate}
        currentRates={canManageRates ? { bill: placement.billRate, pay: placement.payRate } : null}
        canManageRates={canManageRates}
        canExtend={canExtend}
      />

      {placement.status === "BACKED_OUT" && (
        <Card title="Backed out">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SummaryItem label="Who and why">
              {backoutSummary(
                placement.submission.backedOutBy,
                placement.submission.backoutReason,
              )}
            </SummaryItem>
            <SummaryItem label="Date">
              {placement.submission.backedOutAt
                ? formatDate(placement.submission.backedOutAt)
                : "—"}
            </SummaryItem>
            {placement.submission.backoutNote && (
              <div className="sm:col-span-2">
                <SummaryItem label="Note">{placement.submission.backoutNote}</SummaryItem>
              </div>
            )}
          </dl>
        </Card>
      )}

      {(placement.status === "ENDED" || placement.status === "TERMINATED") && (
        <Card title="End-of-placement">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SummaryItem label="End date">
              {placement.endDate ? formatDate(placement.endDate) : "—"}
            </SummaryItem>
            <SummaryItem label="Reason">
              {placement.endReason
                ? PLACEMENT_END_REASON_LABEL[placement.endReason]
                : "—"}
            </SummaryItem>
            {placement.endNote && (
              <div className="sm:col-span-2">
                <SummaryItem label="Note">{placement.endNote}</SummaryItem>
              </div>
            )}
            {placement.replacementSubmission && (
              <div className="sm:col-span-2">
                <SummaryItem label="Replacement">
                  <Link
                    href={`/submissions/${placement.replacementSubmission.id}`}
                    className="text-indigo-600 hover:underline"
                  >
                    {formatSubmissionDisplayId(placement.replacementSubmission)} —{" "}
                    {placement.replacementSubmission.candidate.fullName}
                  </Link>
                </SummaryItem>
              </div>
            )}
          </dl>
        </Card>
      )}

      <ActivityTimeline entries={timeline} />
    </div>
  );
}
