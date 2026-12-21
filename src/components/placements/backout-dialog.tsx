"use client";

import { useState, useTransition } from "react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format";
import { EMPTY_FORM_STATE } from "@/lib/form-state";
import {
  BACKOUT_PARTIES,
  BACKOUT_PARTY_LABEL,
  BACKOUT_REASONS,
  BACKOUT_REASON_LABEL,
  isPositionGone,
} from "@/lib/backout";
import type { BackoutParty, BackoutReason } from "@/generated/prisma/enums";
import {
  bulkChangeSubmissionStatus,
  changeSubmissionStatus,
} from "@/server/actions/submissions";
import { changeStartDate, undoBackout } from "@/server/actions/backouts";

type BackoutDialogProps = {
  onClose: () => void;
  /** Runs after a successful save (bulk: clears the selection). */
  onDone?: () => void;
} & (
  | {
      submissionId: string;
      name: string;
      /** When they're / were due to start, if known. */
      dueDate?: Date | string | null;
      bulkIds?: never;
    }
  | { bulkIds: string[]; submissionId?: never; name?: never; dueDate?: never }
);

/**
 * The one "Mark as backed out" popup, used from Placements, the submission page,
 * the inline status menu and the bulk bar. Mount it only while open so it always
 * starts blank.
 */
export function BackoutDialog({
  submissionId,
  bulkIds,
  name,
  dueDate,
  onClose,
  onDone,
}: BackoutDialogProps) {
  const today = format(new Date(), "yyyy-MM-dd");
  const [by, setBy] = useState<BackoutParty | "">("");
  const [reason, setReason] = useState<BackoutReason | "">("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  const due = dueDate ? new Date(dueDate) : null;
  const startPassed = due !== null && due.toISOString().slice(0, 10) < today;

  function save() {
    const missing: Record<string, string> = {};
    if (!by) missing.by = "Pick who backed out.";
    else if (!reason) missing.reason = "Pick a reason.";
    if (!date) missing.date = "Pick a date.";
    setFieldErrors(missing);
    setError(null);
    if (Object.keys(missing).length) return;

    const fd = new FormData();
    fd.set("status", "BACKED_OUT");
    fd.set("backedOutBy", by);
    fd.set("backoutReason", reason);
    fd.set("backedOutAt", date);
    fd.set("note", note);
    startTransition(async () => {
      if (bulkIds) {
        for (const id of bulkIds) fd.append("ids", id);
        const res = await bulkChangeSubmissionStatus(fd);
        if (res.error) return setError(res.error);
        toast(
          res.changed
            ? {
                tone: "success",
                title: `${res.changed} submission${res.changed === 1 ? "" : "s"} marked backed out`,
                description: res.skipped
                  ? `${res.skipped} skipped. Only people selected or offered can back out here.`
                  : undefined,
              }
            : {
                tone: "error",
                title: "Nothing changed",
                description:
                  "Only people selected or offered can be backed out in bulk. For someone already joined, use Placements.",
              },
        );
      } else {
        fd.set("id", submissionId);
        const res = await changeSubmissionStatus(EMPTY_FORM_STATE, fd);
        if (res.error) {
          setFieldErrors(res.fieldErrors ?? {});
          return setError(res.error);
        }
        toast({
          tone: "success",
          title: `${name} marked as backed out`,
          description: res.toast?.description,
        });
      }
      onDone?.();
      onClose();
    });
  }

  return (
    <Dialog
      open
      onClose={() => (pending ? undefined : onClose())}
      title="Mark as backed out"
      description={
        bulkIds
          ? `${bulkIds.length} selected. The same answer is saved for each of them.`
          : `${name}. For someone who never started work.`
      }
    >
      <div className="space-y-4">
        {startPassed && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Their start date, {formatDate(due)}, has passed. If they worked even
            one day, use End placement instead.
          </p>
        )}

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium text-slate-700">
            Who backed out?<span className="ml-0.5 text-red-500">*</span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {BACKOUT_PARTIES.map((p) => (
              <label
                key={p}
                className={cn(
                  "cursor-pointer rounded-md border px-3 py-1.5 text-sm has-focus-visible:ring-2 has-focus-visible:ring-indigo-500 has-focus-visible:ring-offset-2",
                  by === p
                    ? "border-indigo-500 bg-indigo-50 font-medium text-indigo-700"
                    : "border-slate-300 text-slate-700 hover:bg-slate-50",
                )}
              >
                <input
                  type="radio"
                  name="backout-by"
                  value={p}
                  checked={by === p}
                  onChange={() => {
                    setBy(p);
                    setReason("");
                    setFieldErrors({});
                  }}
                  className="sr-only"
                />
                {BACKOUT_PARTY_LABEL[p]}
              </label>
            ))}
          </div>
          {fieldErrors.by && (
            <p role="alert" className="text-xs text-red-600">
              {fieldErrors.by}
            </p>
          )}
        </fieldset>

        <Field label="Why?" htmlFor="backout-reason" required error={fieldErrors.reason}>
          <Select
            key={by}
            id="backout-reason"
            value={reason}
            disabled={!by}
            onChange={(e) => setReason(e.target.value as BackoutReason)}
          >
            <option value="">{by ? "Choose…" : "Pick who first"}</option>
            {by &&
              BACKOUT_REASONS[by].map((r) => (
                <option key={r} value={r}>
                  {BACKOUT_REASON_LABEL[r]}
                </option>
              ))}
          </Select>
        </Field>

        <Field label="When?" htmlFor="backout-date" required error={fieldErrors.date}>
          <DateField id="backout-date" value={date} onChange={setDate} max={today} />
        </Field>

        <Field label="Note" htmlFor="backout-note">
          <Textarea
            id="backout-note"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional. What happened?"
          />
        </Field>

        <p className="text-xs text-slate-500">
          {isPositionGone(reason || null)
            ? "The requirement won't be reopened. If it was marked Filled, it becomes Cancelled."
            : "If the requirement was marked Filled, it reopens."}{" "}
          A bench consultant goes back on the bench.
        </p>

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" variant="danger" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Mark backed out"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function BackoutButton({
  submissionId,
  name,
  dueDate,
}: {
  submissionId: string;
  name: string;
  dueDate?: Date | string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={`Mark ${name} as backed out`}
        onClick={() => setOpen(true)}
      >
        Backed out
      </Button>
      {open && (
        <BackoutDialog
          submissionId={submissionId}
          name={name}
          dueDate={dueDate}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function UndoBackoutButton({
  submissionId,
  name,
}: {
  submissionId: string;
  name: string;
}) {
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={pending}
      aria-label={`Undo the backout for ${name}`}
      onClick={() =>
        startTransition(async () => {
          const res = await undoBackout(submissionId);
          toast(
            res.error
              ? { tone: "error", title: res.error }
              : { tone: "success", ...res.toast! },
          );
        })
      }
    >
      {pending ? "Undoing…" : "Undo"}
    </Button>
  );
}

/** The start slipped but the deal is still on. */
export function ChangeStartButton({
  submissionId,
  name,
  dueDate,
}: {
  submissionId: string;
  name: string;
  dueDate: Date | string | null;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={`Change the start date for ${name}`}
        onClick={() => {
          setDate(dueDate ? new Date(dueDate).toISOString().slice(0, 10) : "");
          setError(null);
          setOpen(true);
        }}
      >
        Change date
      </Button>
      <Dialog
        open={open}
        onClose={() => (pending ? undefined : setOpen(false))}
        title="Change start date"
        description={`${name} is still joining, just on a different day.`}
        className="max-w-sm"
      >
        <div className="space-y-4">
          <Field label="New start date" htmlFor="new-start" required error={error ?? undefined}>
            <DateField id="new-start" value={date} onChange={setDate} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const res = await changeStartDate(submissionId, date);
                  if (res.error) return setError(res.error);
                  toast({ tone: "success", ...res.toast! });
                  setOpen(false);
                })
              }
            >
              {pending ? "Saving…" : "Save date"}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
