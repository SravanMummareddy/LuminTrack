import { ScorecardPicker } from "@/components/reports/scorecard-picker";
import { ScorecardGrid } from "@/components/reports/scorecard-grid";
import {
  getMonthlyScorecard,
  SCORECARD_METRIC_LABEL,
} from "@/server/queries/monthly-scorecard";
import { listTeams } from "@/server/queries/org";

type SearchParams = { [key: string]: string | string[] | undefined };

function clean(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  const trimmed = single?.trim();
  return trimmed ? trimmed : undefined;
}

/** Parse `?month=YYYY-MM` into {year, monthIndex}. Falls back to the current
 *  month on a missing or malformed value. */
function parseMonth(raw: string | undefined): { year: number; monthIndex: number } {
  const now = new Date();
  const fallback = { year: now.getFullYear(), monthIndex: now.getMonth() };
  if (!raw) return fallback;
  const m = /^(\d{4})-(\d{2})$/.exec(raw);
  if (!m) return fallback;
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return fallback;
  return { year, monthIndex };
}

export async function MonthlyPerformanceTab({
  searchParams: sp,
}: {
  searchParams: SearchParams;
}) {
  const { year, monthIndex } = parseMonth(clean(sp.month));
  const team = clean(sp.team) ?? ""; // selected team id ("" = all)

  const [scorecard, teams] = await Promise.all([
    getMonthlyScorecard({ year, monthIndex, teamId: team || undefined }),
    listTeams(),
  ]);

  const monthValue = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  const legend = Object.values(SCORECARD_METRIC_LABEL).join(" · ");
  // Resolve the selected team id → name for the header (a stale ?team= id just
  // shows no label rather than a raw id).
  const teamName = team ? teams.find((t) => t.id === team)?.name : undefined;

  return (
    <div className="space-y-4">
      <ScorecardPicker month={monthValue} team={team} teams={teams} />

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-700">
          {scorecard.monthLabel}
          {teamName && (
            <span className="ml-2 text-xs font-normal text-slate-500">· {teamName}</span>
          )}
        </h2>
        <p className="text-xs text-slate-500">
          Per recruiter, by week — {legend}
        </p>
      </div>

      <ScorecardGrid scorecard={scorecard} />

      {scorecard.companyBackouts.length > 0 && (
        <p className="text-sm text-slate-600">
          <span className="font-medium text-slate-700">
            Client and vendor backouts (not counted above):
          </span>{" "}
          {scorecard.companyBackouts
            .map(
              (c) =>
                `${c.recruiterName} ${[
                  c.client && `${c.client} client`,
                  c.vendor && `${c.vendor} vendor`,
                ]
                  .filter(Boolean)
                  .join(", ")}`,
            )
            .join(" · ")}
        </p>
      )}

      <p className="text-xs text-slate-500">
        Submissions are counted on the submission date; Interviews on the
        scheduled date; Backouts on the date the candidate backed out; Closures
        on the date the offer was accepted, unless the deal later backed out; New vendors when the company first
        ever submits to a vendor (credited to whoever made that first
        submission).
      </p>
    </div>
  );
}
