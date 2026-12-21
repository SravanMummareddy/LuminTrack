"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { ChevronDown } from "lucide-react";
import { Td } from "@/components/ui/table";
import { Dialog } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { BackoutDialog } from "@/components/placements/backout-dialog";
import { OfferCloseDialog } from "@/components/submissions/offer-close-dialog";
import { EMPTY_FORM_STATE, type OfferClose } from "@/lib/form-state";
import { changeSubmissionStatus } from "@/server/actions/submissions";
import { undoBackout } from "@/server/actions/backouts";
import { statusMoves, type RoundLite } from "@/lib/submission-flow";
import {
  SUBMISSION_STATUS_LABEL,
  SUBMISSION_STATUS_TONE,
  STATUS_CHANGE_REASONS,
  STATUS_CHANGE_REASON_LABEL,
} from "@/lib/labels";
import type { PlacementStatus, SubmissionStatus } from "@/generated/prisma/enums";

const labelClass = "mb-1 block text-xs font-medium text-slate-500";

type Move = {
  /** A status, or an action that isn't a plain status change. */
  value: SubmissionStatus | "UNDO" | "END_PLACEMENT";
  label: string;
  hint?: string;
  /** Moving back: say why. */
  needsReason?: boolean;
};

/**
 * Inline status editor for the Submissions list "Status" column. The popup
 * offers only the moves that are valid from the current status (`statusMoves`),
 * with the usual next step already picked, and asks for a date where one is
 * needed. The server enforces the same rules.
 */
export function SubmissionStatusCell({
  submissionId,
  status,
  candidateName,
  rounds,
  placement,
  dueDate,
  canUndoBackout,
}: {
  submissionId: string;
  candidateName: string;
  status: SubmissionStatus;
  rounds: RoundLite[];
  placement: { id: string; status: PlacementStatus } | null;
  /** When they're due to start (for the backout popup). */
  dueDate: Date | string | null;
  canUndoBackout: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [backingOut, setBackingOut] = useState(false);
  const [choice, setChoice] = useState<Move["value"] | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [joinDate, setJoinDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const router = useRouter();
  const [offerClose, setOfferClose] = useState<OfferClose | null>(null);

  const label = (s: SubmissionStatus) => SUBMISSION_STATUS_LABEL[s];
  const moves = statusMoves(status, rounds);
  const joined = status === "JOINED";
  const undo = status === "BACKED_OUT" && canUndoBackout;
  const next = moves.next && !moves.next.blocked ? moves.next.status : null;
  const live = placement?.status === "ACTIVE" || placement?.status === "EXTENDED";

  const others: Move[] = [
    ...moves.reopen.map((s) => ({
      value: s,
      label: label(s),
      needsReason: status === "REJECTED",
    })),
    ...(joined && placement?.status === "ACTIVE"
      ? [{ value: "BACKED_OUT" as const, label: "Never started", hint: "Marks them backed out" }]
      : []),
    ...(joined && live
      ? [
          {
            value: "END_PLACEMENT" as const,
            label: "Started, then left",
            hint: "Opens the placement so you can end it",
          },
        ]
      : []),
    ...moves.branches.map((s) => ({
      value: s,
      label: s === "ON_HOLD" ? "Put on hold" : s === "REJECTED" ? "Reject" : label(s),
      hint: s === "BACKED_OUT" ? "Asks who and why" : undefined,
    })),
    ...(undo
      ? [{ value: "UNDO" as const, label: "Undo the backout", hint: "Puts them back where they were" }]
      : moves.back
        ? [
            {
              value: moves.back,
              label: joined ? "Joined by mistake" : `Move back to ${label(moves.back)}`,
              hint: joined ? `Back to ${label(moves.back)}, needs a reason` : "Needs a reason",
              needsReason: true,
            },
          ]
        : []),
  ];
  // Null when nothing is picked, or the pick stopped being valid because
  // someone else moved this submission while the popup was open.
  const picked: Move | null =
    choice && choice === next
      ? { value: next, label: label(next) }
      : (others.find((m) => m.value === choice) ?? null);

  const target = picked?.value;
  const leaves = target === "BACKED_OUT" || target === "END_PLACEMENT";
  const showReason = target === "REJECTED" || target === "ON_HOLD";
  const dateLabel =
    target === "JOINED"
      ? "Date they joined"
      : target === "OFFER_ACCEPTED" && target === next
        ? "Expected start date"
        : null;

  const choose = (value: Move["value"] | null) => {
    setChoice(value);
    setError(null);
    // Joining is usually logged the same day; an expected date is never a guess.
    setJoinDate(value === "JOINED" ? format(new Date(), "yyyy-MM-dd") : "");
  };

  const openPicker = () => {
    choose(next);
    setReason("");
    setNote("");
    setOpen(true);
  };

  const onSave = () => {
    if (!picked) return setError("Pick what to change.");
    if (dateLabel && !joinDate) return setError(`Add the ${dateLabel.toLowerCase()}.`);
    if (picked.needsReason && !note.trim()) return setError("Say why you're moving it back.");
    setError(null);
    if (target === "BACKED_OUT") {
      setOpen(false);
      setBackingOut(true);
      return;
    }
    if (target === "END_PLACEMENT") {
      router.push(`/placements/${placement!.id}`);
      return;
    }
    const fd = new FormData();
    fd.set("id", submissionId);
    fd.set("status", picked.value);
    fd.set("from", status);
    if (showReason && reason) fd.set("reason", reason);
    if (note) fd.set("note", note);
    if (dateLabel)
      fd.set(target === "JOINED" ? "actualJoinDate" : "expectedJoinDate", joinDate);
    startTransition(async () => {
      const res =
        target === "UNDO"
          ? await undoBackout(submissionId)
          : await changeSubmissionStatus(EMPTY_FORM_STATE, fd);
      if (res.error) {
        setError(res.error);
        return;
      }
      if (res.toast)
        toast({
          tone: "success",
          title: res.toast.title,
          description: res.toast.description,
        });
      setOpen(false);
      if (res.offerClose) setOfferClose(res.offerClose);
    });
  };

  const option = (m: Move) => (
    <label
      key={m.value}
      className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-800 hover:bg-slate-50 has-[:checked]:border-indigo-300 has-[:checked]:bg-indigo-50"
    >
      <input
        type="radio"
        name={`status-${submissionId}`}
        checked={choice === m.value}
        onChange={() => choose(m.value)}
        disabled={pending}
        className="mt-1 accent-indigo-600"
      />
      <span>
        {m.label}
        {m.hint && <span className="block text-xs text-slate-500">{m.hint}</span>}
      </span>
    </label>
  );

  const dateField = dateLabel && (
    <div>
      <label htmlFor="inline-join-date" className={labelClass}>
        {dateLabel} <span className="text-rose-500">*</span>
      </label>
      <DateField id="inline-join-date" value={joinDate} onChange={setJoinDate} />
    </div>
  );

  return (
    <Td label="Status">
      <button
        type="button"
        onClick={openPicker}
        aria-label={`Status: ${label(status)}. Click to change.`}
        className="-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 focus-visible:[outline-offset:-2px]"
      >
        <Badge tone={SUBMISSION_STATUS_TONE[status]}>{label(status)}</Badge>
        <ChevronDown className="h-3 w-3 flex-shrink-0 text-slate-400" />
      </button>

      <Dialog
        open={open}
        onClose={() => (pending ? undefined : setOpen(false))}
        title="Update status"
        description={`${candidateName} · now ${label(status)}`}
        className="max-w-sm"
      >
        <div className="space-y-3">
          {moves.next && (
            <div className="space-y-1.5">
              <p className={labelClass}>Next step</p>
              {next ? (
                option({ value: next, label: label(next) })
              ) : (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                  {moves.next.blocked}{" "}
                  <Link
                    href={`/submissions/${submissionId}#interview-rounds`}
                    className="font-medium text-indigo-600 hover:underline"
                  >
                    Open interview rounds
                  </Link>
                </div>
              )}
            </div>
          )}
          {next && choice === next && dateField}

          {others.length > 0 && (
            <div className="space-y-1.5">
              <p className={labelClass}>
                {joined
                  ? "What happened?"
                  : status === "ON_HOLD"
                    ? "Resume at, or reject"
                    : status === "REJECTED"
                      ? "Reopen at"
                      : moves.next
                        ? "Or"
                        : "Change to"}
              </p>
              {others.map(option)}
            </div>
          )}

          {showReason && (
            <div>
              <label htmlFor="inline-reason" className={labelClass}>
                Reason
              </label>
              <Select
                id="inline-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              >
                <option value="">Select a reason (optional)…</option>
                {STATUS_CHANGE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {STATUS_CHANGE_REASON_LABEL[r]}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {picked && !leaves && target !== "UNDO" && (
            <div>
              <label htmlFor="inline-note" className={labelClass}>
                {picked.needsReason ? (
                  <>
                    Why? <span className="text-rose-500">*</span>
                  </>
                ) : (
                  "Note (optional)"
                )}
              </label>
              <Textarea
                id="inline-note"
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          )}
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </p>
        )}

        <div className="mt-4 flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={() => setOpen(false)}
            disabled={pending}
            className={buttonClass("ghost", "sm")}
          >
            Cancel
          </button>
          <Button type="button" onClick={onSave} disabled={pending} size="sm">
            {pending ? "Updating…" : leaves ? "Continue" : "Update status"}
          </Button>
        </div>
      </Dialog>
      {backingOut && (
        <BackoutDialog
          submissionId={submissionId}
          name={candidateName}
          dueDate={dueDate}
          onClose={() => setBackingOut(false)}
        />
      )}
      {offerClose && (
        <OfferCloseDialog offer={offerClose} onClose={() => setOfferClose(null)} />
      )}
    </Td>
  );
}
