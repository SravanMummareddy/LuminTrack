import { listPerformers, performerName } from "@/server/performers";
import {
  startOfMonth,
  endOfMonth,
  eachWeekOfInterval,
  endOfWeek,
  format,
  max as dateMax,
  min as dateMin,
} from "date-fns";
import { getScopedPrisma } from "@/lib/session";
import { SUBMISSION_STATUS_LABEL } from "@/lib/labels";

/**
 * Monthly Performance scorecard (spreadsheet "Monthly Performance" tab).
 *
 * One row per active recruiter, five metrics, bucketed into the calendar weeks
 * of a chosen month plus a per-recruiter Total. All aggregation is done in
 * memory (the team is <10 recruiters and a month's worth of rows is small) and
 * every recruiter is zero-seeded so the grid is dense — mirrors the in-memory
 * roll-ups in `reports.ts` / `recruiters.ts`.
 *
 * Metrics, and what each one is keyed on:
 *  - Submissions  — submissions by the recruiter, bucketed on `submittedAt`.
 *  - Interviews   — interview rounds whose submission belongs to the recruiter,
 *                   bucketed on the round's `scheduledAt`.
 *  - New vendors  — a vendor new to the *whole company*: the first time anyone
 *                   ever submitted to a job with that vendor. Counts once, in the
 *                   week of that company-first submit, credited to whoever made
 *                   it (no credit shows if that person isn't a listed recruiter).
 *  - Closures     — a submission by the recruiter reaching OFFER_ACCEPTED,
 *                   bucketed on the week that status change happened (read from
 *                   the audit log), not on when the candidate was submitted.
 *                   A deal that later backs out stops counting, so a past month
 *                   can drop by one.
 *  - Backouts     — a submission by the recruiter where the CANDIDATE backed out
 *                   (or nobody recorded who, on older rows). Client / vendor
 *                   backouts aren't the recruiter's doing: they come back
 *                   separately in `companyBackouts`. Counted once per submission,
 *                   and only while it's still backed out. Bucketed
 *                   on the week the back-out happened (from the audit log). A
 *                   back-out of a prior-month submission still lands in the
 *                   month it occurred — it is NOT keyed on the submit date.
 *
 * Backouts/Closures read the status-change date from the Activity log, dated by
 * the real-world `eventAt` when the recruiter set one, else `createdAt`.
 */

export const SCORECARD_METRICS = [
  "submissions",
  "interviews",
  "newVendors",
  "closures",
  "backouts",
] as const;

export type ScorecardMetric = (typeof SCORECARD_METRICS)[number];

export const SCORECARD_METRIC_LABEL: Record<ScorecardMetric, string> = {
  submissions: "Submissions",
  interviews: "Interviews",
  newVendors: "New vendors",
  closures: "Closures",
  backouts: "Backouts",
};

type MetricCounts = Record<ScorecardMetric, number>;

const zeroCounts = (): MetricCounts => ({
  submissions: 0,
  interviews: 0,
  newVendors: 0,
  closures: 0,
  backouts: 0,
});

export type ScorecardRow = {
  recruiterId: string;
  recruiterName: string;
  empId: string | null;
  teamId: string | null;
  teamName: string | null;
  /** One MetricCounts per week, index-aligned with `weekLabels`. */
  weeks: MetricCounts[];
  /** Sum of all weeks for this recruiter. */
  total: MetricCounts;
};

export type MonthlyScorecard = {
  year: number;
  monthIndex: number; // 0-based, matches JS Date
  monthLabel: string; // "June 2026"
  weekLabels: string[]; // "Jun 1–7", "Jun 8–14", …
  rows: ScorecardRow[];
  /** Client / vendor backouts this month, by recruiter. Not in the grid. */
  companyBackouts: { recruiterName: string; client: number; vendor: number }[];
};

export type ScorecardParams = {
  year: number;
  monthIndex: number; // 0-based
  teamId?: string;
};

export async function getMonthlyScorecard({
  year,
  monthIndex,
  teamId,
}: ScorecardParams): Promise<MonthlyScorecard> {
  const db = await getScopedPrisma();
  const monthStart = startOfMonth(new Date(year, monthIndex, 1));
  const monthEnd = endOfMonth(monthStart);
  // lt-exclusive upper bound for range queries (avoids the last-ms edge case).
  const nextMonthStart = new Date(year, monthIndex + 1, 1);

  // Mon-start weeks overlapping the month. The first weekStart may precede
  // monthStart (it's the Monday of the week containing the 1st) — fine, every
  // in-month event still lands in exactly one [weekStart, weekEnd] span.
  const weekStarts = eachWeekOfInterval(
    { start: monthStart, end: monthEnd },
    { weekStartsOn: 1 },
  );
  const weeks = weekStarts.map((start) => ({
    start,
    end: endOfWeek(start, { weekStartsOn: 1 }),
  }));
  const weekLabels = weeks.map((w) => {
    const from = dateMax([w.start, monthStart]);
    const to = dateMin([w.end, monthEnd]);
    return `${format(from, "MMM d")}–${format(to, "d")}`;
  });

  const weekIndexFor = (d: Date): number =>
    weeks.findIndex((w) => d >= w.start && d <= w.end);

  // The team filter shared by every per-recruiter aggregation. Any role: a
  // team lead's or manager's submissions count too, like everywhere else.
  const recruiterWhere = teamId ? { teamId } : {};

  // Status-change audit rows carry the human status LABEL in `newValue`. Match
  // case-insensitively: rows before 2026-12-19 say "Backed Out" / "Offer
  // Accepted", newer ones "Backed out" / "Offer accepted".
  const BACKED_OUT_LABEL = SUBMISSION_STATUS_LABEL.BACKED_OUT.toLowerCase();
  const OFFER_ACCEPTED_LABEL = SUBMISSION_STATUS_LABEL.OFFER_ACCEPTED.toLowerCase();

  const [submissions, rounds, statusEvents, vendorHistory] =
    await Promise.all([
      db.submission.findMany({
        where: {
          submittedAt: { gte: monthStart, lt: nextMonthStart },
          submittedBy: recruiterWhere,
          // Exclude submissions to trashed/erased candidates or jobs so the
          // scorecard never over-credits work on since-removed records.
          candidate: { deletedAt: null },
          job: { deletedAt: null },
        },
        select: { submittedById: true, submittedAt: true },
      }),
      db.interviewRound.findMany({
        where: {
          scheduledAt: { gte: monthStart, lt: nextMonthStart },
          submission: {
            submittedBy: recruiterWhere,
            candidate: { deletedAt: null },
            job: { deletedAt: null },
          },
        },
        select: {
          scheduledAt: true,
          submission: { select: { submittedById: true } },
        },
      }),
      // Backouts + Closures are keyed on WHEN the status change happened, read
      // from the audit log (a change to BACKED_OUT / OFFER_ACCEPTED). Effective
      // date = eventAt when the recruiter set a real-world date, else createdAt;
      // filter on whichever applies so an event lands in the month it occurred.
      db.activity.findMany({
        where: {
          AND: {
            OR: [BACKED_OUT_LABEL, OFFER_ACCEPTED_LABEL].map((v) => ({
              newValue: { equals: v, mode: "insensitive" as const },
            })),
          },
          submission: {
            is: {
              submittedBy: recruiterWhere,
              candidate: { deletedAt: null },
              job: { deletedAt: null },
            },
          },
          OR: [
            { eventAt: { gte: monthStart, lt: nextMonthStart } },
            {
              eventAt: null,
              createdAt: { gte: monthStart, lt: nextMonthStart },
            },
          ],
        },
        select: {
          newValue: true,
          eventAt: true,
          createdAt: true,
          submissionId: true,
          submission: {
            select: { submittedById: true, status: true, backedOutBy: true },
          },
        },
        // Newest first, so a repeated backout counts at its latest date.
        orderBy: { createdAt: "desc" },
      }),
      // Every submission ever, COMPANY-WIDE (not filtered by recruiter/team) —
      // needed to find each vendor's *company-first* use. Small dataset, so the
      // full scan is cheap; ordered ascending so the first row per vendor is the
      // earliest submission to it by anyone.
      db.submission.findMany({
        where: {
          candidate: { deletedAt: null },
          job: { deletedAt: null },
        },
        select: {
          submittedById: true,
          submittedAt: true,
          job: { select: { vendorId: true } },
        },
        orderBy: { submittedAt: "asc" },
      }),
    ]);

  // Active recruiters / team leads (zero rows for a quiet month), plus anyone
  // else with work this month, so someone who has since left still shows in the
  // months they worked and a past month's totals never change.
  const monthIds = [
    ...submissions.map((s) => s.submittedById),
    ...rounds.map((r) => r.submission.submittedById),
    ...statusEvents.flatMap((a) => (a.submission ? [a.submission.submittedById] : [])),
    ...vendorHistory
      .filter((s) => s.submittedAt >= monthStart && s.submittedAt < nextMonthStart)
      .map((s) => s.submittedById),
  ];
  const recruiters = await listPerformers(db, monthIds, recruiterWhere);

  // Zero-seed one row per recruiter.
  const byRecruiter = new Map<string, ScorecardRow>();
  for (const r of recruiters) {
    byRecruiter.set(r.id, {
      recruiterId: r.id,
      recruiterName: performerName(r),
      empId: r.empId,
      teamId: r.team?.id ?? null,
      teamName: r.team?.name ?? null,
      weeks: weeks.map(zeroCounts),
      total: zeroCounts(),
    });
  }

  const bump = (
    recruiterId: string,
    when: Date,
    metric: ScorecardMetric,
  ) => {
    const row = byRecruiter.get(recruiterId);
    if (!row) return; // recruiter inactive / filtered out
    const wi = weekIndexFor(when);
    if (wi < 0) return; // outside the month's weeks (shouldn't happen)
    row.weeks[wi][metric] += 1;
    row.total[metric] += 1;
  };

  for (const s of submissions) {
    bump(s.submittedById, s.submittedAt, "submissions");
  }
  for (const r of rounds) {
    if (r.scheduledAt) bump(r.submission.submittedById, r.scheduledAt, "interviews");
  }
  // Backouts + Closures, keyed on the status-change date (see the fetch above).
  // bump() drops anything whose effective date falls outside the month's weeks.
  const company = new Map<string, { client: number; vendor: number }>();
  const countedBackouts = new Set<string>();
  for (const a of statusEvents) {
    const rid = a.submission?.submittedById;
    if (!rid) continue;
    const when = a.eventAt ?? a.createdAt;
    const v = a.newValue?.toLowerCase();
    const backedOut = a.submission?.status === "BACKED_OUT";
    if (v === OFFER_ACCEPTED_LABEL) {
      if (!backedOut) bump(rid, when, "closures");
      continue;
    }
    if (!backedOut || countedBackouts.has(a.submissionId!)) continue;
    countedBackouts.add(a.submissionId!);
    const by = a.submission?.backedOutBy;
    if (by === "CLIENT" || by === "VENDOR") {
      const c = company.get(rid) ?? { client: 0, vendor: 0 };
      c[by === "CLIENT" ? "client" : "vendor"] += 1;
      company.set(rid, c);
    } else bump(rid, when, "backouts");
  }

  // Company-first use per vendor across all history; if that first-ever submit
  // falls inside this month, credit the recruiter who made it. bump() no-ops
  // when the submitter isn't a listed recruiter (e.g. an admin or another team),
  // so a vendor already "claimed" company-wide never re-counts here.
  const firstSeen = new Set<string>();
  for (const s of vendorHistory) {
    const vendorId = s.job.vendorId;
    if (!vendorId) continue;
    if (firstSeen.has(vendorId)) continue;
    firstSeen.add(vendorId);
    if (s.submittedAt >= monthStart && s.submittedAt < nextMonthStart) {
      bump(s.submittedById, s.submittedAt, "newVendors");
    }
  }

  return {
    year,
    monthIndex,
    monthLabel: format(monthStart, "MMMM yyyy"),
    weekLabels,
    rows: [...byRecruiter.values()],
    companyBackouts: [...byRecruiter.values()].flatMap((r) => {
      const c = company.get(r.recruiterId);
      return c ? [{ recruiterName: r.recruiterName, ...c }] : [];
    }),
  };
}
