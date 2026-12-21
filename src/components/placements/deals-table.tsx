import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { Table, Td, Th, cardLink, cardLinkRaise, pinnedActions, titleClamp } from "@/components/ui/table";
import {
  BackoutButton,
  ChangeStartButton,
  UndoBackoutButton,
} from "@/components/placements/backout-dialog";
import { backoutSummary } from "@/lib/backout";
import { deletedSuffix, formatDate } from "@/lib/format";
import { SUBMISSION_STATUS_LABEL, SUBMISSION_STATUS_TONE } from "@/lib/labels";
import type { DealRow } from "@/server/queries/placements";

/**
 * The two Placements views that are about submissions rather than live
 * placements: people due to start, and deals that fell through. A backout can
 * happen before a placement exists, so neither can be a list of placements.
 */
export function DealsTable({
  rows,
  view,
}: {
  rows: DealRow[];
  view: "starting" | "backed_out";
}) {
  const backedOut = view === "backed_out";
  return (
    <Table>
      <thead className="border-b border-slate-200 bg-slate-50">
        <tr>
          <Th>Candidate</Th>
          <Th>{backedOut ? "Was due to start" : "Due to start"}</Th>
          <Th>{backedOut ? "Who and why" : "Status"}</Th>
          <Th>Client</Th>
          <Th>Recruiter</Th>
          <Th className={pinnedActions}>
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.id} className="hover:bg-slate-50">
            <Td heading>
              <Link
                href={r.placementId ? `/placements/${r.placementId}` : `/submissions/${r.id}`}
                className={`${cardLink} font-medium text-indigo-600 hover:underline`}
              >
                {r.candidate.fullName}
                {deletedSuffix(r.candidate)}
              </Link>
              <span
                title={r.job.title}
                className={`block text-xs text-slate-500 ${titleClamp}`}
              >
                {r.job.title}
                {deletedSuffix(r.job)}
              </span>
            </Td>
            <Td label={backedOut ? "Was due" : "Due"} className="md:tabular-nums">
              {r.dueDate ? formatDate(r.dueDate) : "Not set"}
              {r.overdue && (
                <span className="ml-2 text-xs font-medium text-amber-700">
                  Date passed
                </span>
              )}
            </Td>
            <Td label={backedOut ? "Why" : "Status"} className="md:whitespace-normal">
              {backedOut ? (
                <span className="block md:min-w-44">
                  {backoutSummary(r.backedOutBy, r.backoutReason)}
                  <span className="block max-w-xs text-xs text-slate-500">
                    {r.backedOutAt && formatDate(r.backedOutAt)}
                    {r.backedOutAt && r.backoutNote && " · "}
                    {r.backoutNote}
                  </span>
                </span>
              ) : (
                <Badge tone={SUBMISSION_STATUS_TONE[r.status]}>
                  {SUBMISSION_STATUS_LABEL[r.status]}
                </Badge>
              )}
            </Td>
            <Td label="Client">{r.job.client.name}</Td>
            <Td label="Recruiter" secondary>
              {r.submittedBy.fullName}
            </Td>
            <Td className={pinnedActions}>
              <span className={`${cardLinkRaise} inline-flex flex-wrap gap-2 md:flex-nowrap`}>
                {backedOut ? (
                  <>
                    {r.refillHref && (
                      <LinkButton href={r.refillHref} size="sm" variant="secondary">
                        Submit another
                      </LinkButton>
                    )}
                    {r.canUndo && (
                      <UndoBackoutButton submissionId={r.id} name={r.candidate.fullName} />
                    )}
                  </>
                ) : (
                  <>
                    <ChangeStartButton
                      submissionId={r.id}
                      name={r.candidate.fullName}
                      dueDate={r.dueDate}
                    />
                    <BackoutButton
                      submissionId={r.id}
                      name={r.candidate.fullName}
                      dueDate={r.dueDate}
                    />
                  </>
                )}
              </span>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
