import { notFound } from "next/navigation";
import { RichText } from "@/components/ui/rich-text";
import Link from "next/link";
import { BackLink } from "@/components/ui/back-link";
import { RecentlyViewedTracker } from "@/components/layout/recently-viewed";
import { Pencil, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { ConfirmSubmit } from "@/components/ui/confirm-dialog";
import { EmailRecruiterButton } from "@/components/vendor-portal/email-recruiter-button";
import { SubmitCandidateButton } from "@/components/vendor-portal/submit-candidate-button";
import { ActivityTimeline } from "@/components/timeline/activity-timeline";
import { getVendorRequirement } from "@/server/queries/requirements";
import { deleteVendorRequirement } from "@/server/actions/requirements";
import { getJobDetail } from "@/server/queries/jobs";
import { getJobSubmissions } from "@/server/queries/submissions";
import { getNotesFor } from "@/server/queries/notes";
import { NotesSection } from "@/components/notes/notes-section";
import { JobStatusForm } from "@/components/jobs/job-status-form";
import { JobTrashBanner } from "@/components/jobs/job-trash-banner";
import { JobDangerZone } from "@/components/jobs/job-danger-zone";
import { JOB_TRASH_RETENTION_DAYS } from "@/server/job-erase";
import { Table, Th, Td } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DisciplineBadge } from "@/components/ui/discipline-badge";
import { SUB_PAGE_SIZE as PAGE_SIZE, parsePage } from "@/lib/filters";
import { missingRequirementDetails } from "@/lib/requirement-missing";
import { getTimelineFor } from "@/server/queries/timeline";
import {
  JOB_STATUS_TONE,
  WORK_MODE_LABEL,
  JOB_PRIORITY_LABEL,
  JOB_PRIORITY_TONE,
  jobSourceLabel,
  BENCH_ENGAGEMENT_LABEL,
  SUBMISSION_STATUS_LABEL,
  SUBMISSION_STATUS_TONE,
  JOB_STATUS_LABEL,
} from "@/lib/labels";
import {
  formatDate,
  formatRate,
  formatVendorRequirementDisplayId,
  formatSubmissionDisplayId,
  deletedSuffix,
  jobDuration,
  timeToFirstSubmissionLabel,
} from "@/lib/format";
import { payRatesFor } from "@/lib/validation/requirement";
import { getCurrentUser, getScopedPrisma } from "@/lib/session";
import { canManageRequirements, hasFullAccess, canTrashRecords } from "@/lib/permissions";

export const metadata = { title: "Requirement" };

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

/**
 * Phase 3: the requirement page IS the job page — one record (job + its
 * requirement) with one status (the job's; the requirement follows it), the
 * job's submissions, JD, notes, a combined timeline and the danger zone.
 */
export default async function RequirementDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const subsPage = parsePage(Array.isArray(sp.subs) ? sp.subs[0] : sp.subs);
  const [user, requirement] = await Promise.all([
    getCurrentUser(),
    getVendorRequirement(id),
  ]);
  if (!requirement) notFound();
  const jobId = requirement.job.id;
  const db = await getScopedPrisma();
  const [job, subs, timeline, notes, inFlightCount, activePlacementCount] =
    await Promise.all([
      getJobDetail(jobId),
      getJobSubmissions(jobId, { page: subsPage }),
      getTimelineFor("JOB", jobId),
      getNotesFor("JOB", jobId),
      db.submission.count({
        where: {
          jobId,
          status: {
            in: [
              "SUBMITTED",
              "RESUME_PICKED",
              "VENDOR_SCREENING_CALL",
              "CLIENT_INTERVIEW",
              "SELECTED",
              "ON_HOLD",
              "OFFER_RELEASED",
              "OFFER_ACCEPTED",
            ],
          },
        },
      }),
      db.placement.count({
        where: { jobId, status: { in: ["ACTIVE", "EXTENDED"] } },
      }),
    ]);
  if (!job) notFound();

  const canManage = canManageRequirements(user ?? undefined);
  // Trash/restore and erase are separate permissions (server enforces both).
  const canTrash = canTrashRecords(user);
  const canErase = hasFullAccess(user);
  const isErased = Boolean(job.erasedAt);
  const isTrashed = Boolean(job.deletedAt) && !isErased;
  const isLive = !isTrashed && !isErased;
  const isOpen = requirement.status === "OPEN";
  const jobAccepting = !["CLOSED", "FILLED", "CANCELLED"].includes(job.status);
  const submissions = requirement.submissions;
  const missing = missingRequirementDetails({
    description: job.description ?? requirement.jobDuties,
    location: job.location ?? requirement.location,
    engagement: requirement.engagement,
    billRate: requirement.billRate,
    payRate: requirement.payRate,
    payRateC2c: requirement.payRateC2c,
    recruiterId: requirement.recruiter?.id ?? null,
  });
  const subsPages = Math.max(1, Math.ceil(subs.total / PAGE_SIZE));
  const editHref = `/vendor-portal/${requirement.id}/edit`;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      {/* "job" kind: its link (/jobs/<id>) redirects back here. */}
      <RecentlyViewedTracker
        kind="job"
        id={job.id}
        label={job.title}
        sub={job.client.name}
      />
      <BackLink fallbackHref="/vendor-portal" />

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs text-slate-500">
            {formatVendorRequirementDisplayId(requirement)}
          </p>
          {/* Title the requirement by its job (requisition) — a VPR collects
              many submissions, so it has no single candidate. */}
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            {requirement.job.title}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
            <span>
              {job.client.name} → {job.vendor.name}
            </span>
            <span aria-hidden>·</span>
            <span>received {formatDate(job.receivedAt)}</span>
            {isErased && <Badge tone="red">Erased</Badge>}
            {isTrashed && <Badge tone="amber">In trash</Badge>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={JOB_STATUS_TONE[job.status]}>
            {JOB_STATUS_LABEL[job.status]}
          </Badge>
          {isLive && isOpen && jobAccepting && (
            <SubmitCandidateButton
              href={`/vendor-portal/${requirement.id}/convert`}
              jobId={job.id}
              onHold={job.status === "ON_HOLD"}
              canChangeStatus={canManage}
            />
          )}
          {isLive && canManage && (
            <>
              <Link href={editHref} className={buttonClass("secondary", "sm")}>
                <Pencil className="h-4 w-4" />
                Edit
              </Link>
            </>
          )}
          {isLive && canManage && requirement.recruiter?.email && (
            <EmailRecruiterButton
              requirementId={requirement.id}
              recruiterName={requirement.recruiter.fullName}
              recruiterEmail={requirement.recruiter.email}
              vprDisplayId={formatVendorRequirementDisplayId(requirement)}
              jobTitle={requirement.job.title}
              variant="button"
            />
          )}
          {isLive && canManage && submissions.length === 0 && (
            <ConfirmSubmit
              action={deleteVendorRequirement}
              fields={{ id: requirement.id }}
              title="Delete this requirement?"
              description="It has no submissions, so it moves to trash (a manager can restore it within 30 days). A requirement with submissions can only be closed or cancelled with the status buttons."
              confirmLabel="Delete requirement"
              trigger={
                <span className="inline-flex items-center gap-1.5">
                  <Trash2 className="h-4 w-4" />
                  Delete
                </span>
              }
              triggerClassName={buttonClass("danger", "sm")}
            />
          )}
        </div>
      </header>

      {isTrashed && job.deletedAt && (
        <JobTrashBanner
          jobId={job.id}
          jobTitle={job.title}
          deletedAt={job.deletedAt.toISOString()}
          retentionDays={JOB_TRASH_RETENTION_DAYS}
          canRestore={canTrash}
          canErase={canErase}
        />
      )}

      {isLive && canManage && (
        <Card title="Status">
          <JobStatusForm
            jobId={job.id}
            status={job.status}
            openVprCount={0}
            inFlightCount={inFlightCount}
            positions={job.positions}
            activePlacementCount={activePlacementCount}
          />
        </Card>
      )}

      {isLive && missing.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-slate-200 bg-white px-4 py-2.5 text-sm">
          <span className="text-slate-500">Missing details:</span>
          {missing.map((m) =>
            canManage ? (
              <Link
                key={m.field}
                href={`${editHref}#${m.field}`}
                className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
              >
                {m.label}
              </Link>
            ) : (
              <span
                key={m.field}
                className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200"
              >
                {m.label}
              </span>
            ),
          )}
        </div>
      )}

      {/* V-6: soft per-requirement coverage nudge — an open requirement with a
          single candidate is one short of the 2-submission target. Fires at
          exactly one (zero already has the empty-state CTA); never blocks. */}
      {isLive && isOpen && submissions.length === 1 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>Only 1 candidate submitted against this requirement.</strong>{" "}
          Aim for at least 2 to give the client a real choice
          {jobAccepting
            ? ' — use "Submit a candidate" above to add another.'
            : "."}
        </div>
      )}

      <Card title={`Submissions (${subs.total})`}>
        {subs.total === 0 ? (
          <p className="text-sm text-slate-500">
            No candidates submitted yet.
            {isLive && isOpen && jobAccepting
              ? ' Use "Submit a candidate" above to add one.'
              : ""}
          </p>
        ) : (
          <Table>
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr>
                <Th>Sub ID</Th>
                <Th>Candidate</Th>
                <Th>Submitted by</Th>
                <Th>Submitted</Th>
                <Th>Status</Th>
                <Th>Resume</Th>
                <Th className="text-right">Rounds</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {subs.rows.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <Td label="Sub ID" secondary className="font-mono text-xs">
                    {formatSubmissionDisplayId(s)}
                  </Td>
                  <Td label="Candidate">
                    <Link
                      href={`/submissions/${s.id}`}
                      className="font-medium text-indigo-600 hover:underline"
                    >
                      {s.candidate.fullName}
                      {deletedSuffix(s.candidate)}
                    </Link>
                  </Td>
                  <Td label="Submitted by">{s.submittedBy.fullName}</Td>
                  <Td label="Submitted" className="whitespace-nowrap">
                    {formatDate(s.submittedAt)}
                  </Td>
                  <Td label="Status">
                    <Badge tone={SUBMISSION_STATUS_TONE[s.status]}>
                      {SUBMISSION_STATUS_LABEL[s.status]}
                    </Badge>
                  </Td>
                  <Td label="Resume">
                    {s.candidateResumeId ? (
                      <a
                        href={`/api/resumes/${s.candidateResumeId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-indigo-600 hover:underline"
                      >
                        {s.candidateResume?.label ?? "Resume"}
                      </a>
                    ) : (
                      "—"
                    )}
                  </Td>
                  <Td label="Rounds" className="text-right tabular-nums">
                    {s._count.interviewRounds}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {subs.total > PAGE_SIZE && (
          <div className="mt-3">
            <Pagination
              page={subs.page}
              totalPages={subsPages}
              total={subs.total}
              paramKey="subs"
              pageSize={PAGE_SIZE}
            />
          </div>
        )}
      </Card>

      <Card title="Requirement">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <SummaryItem label="Vendor">
            {requirement.job.vendor?.name ?? "—"}
          </SummaryItem>
          <SummaryItem label="Client">
            {requirement.job.client?.name ?? "—"}
          </SummaryItem>
          <SummaryItem label="Location">
            {job.location ?? requirement.location ?? "—"}
            {job.workMode ? ` · ${WORK_MODE_LABEL[job.workMode]}` : ""}
          </SummaryItem>
          <SummaryItem label="Engagement">
            {requirement.engagement
              ? BENCH_ENGAGEMENT_LABEL[requirement.engagement]
              : "—"}
          </SummaryItem>
          {/* PF-4: Client rate is no longer asked — shown only on older VPRs that have one. */}
          {requirement.clientRate != null && (
            <SummaryItem label="Client rate">
              {formatRate(requirement.clientRate)}
            </SummaryItem>
          )}
          <SummaryItem label="Bill rate">
            {formatRate(requirement.billRate, "Pending")}
          </SummaryItem>
          {payRatesFor(requirement.engagement).needsW2 && (
            <SummaryItem label="Pay rate (W2)">
              {formatRate(requirement.payRate, "Pending")}
            </SummaryItem>
          )}
          {payRatesFor(requirement.engagement).needsC2c && (
            <SummaryItem label="Pay rate (C2C)">
              {formatRate(requirement.payRateC2c, "Pending")}
            </SummaryItem>
          )}
          <SummaryItem label="Recruiter">
            {requirement.recruiter ? (
              <span className="inline-flex items-center gap-2">
                {requirement.recruiter.fullName}
                {canManage && requirement.recruiter.email && (
                  <EmailRecruiterButton
                    requirementId={requirement.id}
                    recruiterName={requirement.recruiter.fullName}
                    recruiterEmail={requirement.recruiter.email}
                    vprDisplayId={formatVendorRequirementDisplayId(requirement)}
                    jobTitle={requirement.job.title}
                    variant="link"
                  />
                )}
              </span>
            ) : (
              "—"
            )}
          </SummaryItem>
          <SummaryItem label="Team lead">
            {requirement.teamLead ?? "—"}
          </SummaryItem>
          <SummaryItem label="Vendor recruiter">
            {requirement.vendorRecruiterName ?? "—"}
          </SummaryItem>
          <SummaryItem label="Source">{jobSourceLabel(job)}</SummaryItem>
          <SummaryItem label="IT / Non-IT">
            <DisciplineBadge discipline={job.discipline} />
          </SummaryItem>
          {job.priority && (
            <SummaryItem label="Priority">
              <Badge tone={JOB_PRIORITY_TONE[job.priority]}>
                {JOB_PRIORITY_LABEL[job.priority]}
              </Badge>
            </SummaryItem>
          )}
          <SummaryItem label="Time to 1st submission">
            {timeToFirstSubmissionLabel(
              job.receivedAt,
              job.submissions[0]?.submittedAt ?? null,
            )}
          </SummaryItem>
          <SummaryItem label="Created">
            {requirement.createdBy?.fullName ?? "—"}
            {requirement.createdAt
              ? ` · ${formatDate(requirement.createdAt)}`
              : ""}
          </SummaryItem>
          <SummaryItem label="Last updated">
            {formatDate(requirement.updatedAt)}
          </SummaryItem>
        </dl>
      </Card>

      <Card title="Job description">
        <div className="text-sm text-slate-800">
          <RichText value={job.description ?? requirement.jobDuties} />
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-4">
          {job.skills.length > 0 && (
            <div className="col-span-2 sm:col-span-4">
              <SummaryItem label="Skills">
                <div className="flex flex-wrap gap-1">
                  {job.skills.map((k) => (
                    <Badge key={k} tone="slate">
                      {k}
                    </Badge>
                  ))}
                </div>
              </SummaryItem>
            </div>
          )}
          {job.positions != null && (
            <SummaryItem label="Positions">{job.positions}</SummaryItem>
          )}
          {job.startDate && (
            <SummaryItem label="Projected start">
              {formatDate(job.startDate)}
              {job.startDateEstimated ? " (est.)" : ""}
            </SummaryItem>
          )}
          {job.endDate && (
            <SummaryItem label="Projected end">
              {formatDate(job.endDate)}
            </SummaryItem>
          )}
          {job.startDate && (
            <SummaryItem label="Duration">
              {jobDuration(job.startDate, job.endDate, job.startDateEstimated)}
            </SummaryItem>
          )}
          {job.targetCloseDate && (
            <SummaryItem label="Target hire-by">
              {formatDate(job.targetCloseDate)}
            </SummaryItem>
          )}
          {job.workAuthRequirement && (
            <SummaryItem label="Work auth">
              {job.workAuthRequirement}
            </SummaryItem>
          )}
          {/* Shown once: skip when the requirement card above already has it. */}
          {requirement.clientRate == null && (
            <SummaryItem label="Client rate">
              {formatRate(job.clientRate, "Undisclosed")}
            </SummaryItem>
          )}
          {job.postingUrl && (
            <SummaryItem label="Posting">
              <a
                href={job.postingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all text-indigo-600 hover:underline"
              >
                Open posting
              </a>
            </SummaryItem>
          )}
        </dl>
        {(job.notes || requirement.submissionNotes) && (
          <div className="mt-4 space-y-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
            {job.notes && (
              <SummaryItem label="Job notes">
                <span className="whitespace-pre-wrap">{job.notes}</span>
              </SummaryItem>
            )}
            {requirement.submissionNotes && (
              <SummaryItem label="Submission notes">
                <span className="whitespace-pre-wrap">
                  {requirement.submissionNotes}
                </span>
              </SummaryItem>
            )}
          </div>
        )}
      </Card>

      <NotesSection entityType="JOB" entityId={job.id} notes={notes} />

      <ActivityTimeline entries={timeline} />

      {isLive && canTrash && (
        <JobDangerZone
          jobId={job.id}
          jobTitle={job.title}
          retentionDays={JOB_TRASH_RETENTION_DAYS}
          canArchive={canErase}
          status={job.status}
          openVprCount={0}
          inFlightCount={inFlightCount}
          activePlacementCount={activePlacementCount}
        />
      )}
    </div>
  );
}
