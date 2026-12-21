"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { changeJobStatus } from "@/server/actions/jobs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/field";
import { DateField } from "@/components/ui/date-field";
import { endPlacement, undoEndPlacement } from "@/server/actions/placements";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import {
  PLACEMENT_END_REASONS,
  PLACEMENT_END_REASON_LABEL,
} from "@/lib/labels";
import { formatSubmissionDisplayId } from "@/lib/format";

export type ReplacementOption = {
  id: string;
  seq: number;
  candidate: { fullName: string };
  status: string;
};

/** An end already planned for a later date, to start the form from. */
type Planned = { reason: string | null; date: Date | null };

export function PlacementEndButton({
  placementId,
  replacements,
  planned,
}: {
  placementId: string;
  replacements: ReplacementOption[];
  planned?: Planned;
}) {
  const [open, setOpen] = useState(false);
  const [reopen, setReopen] = useState<FormState["reopenJob"]>();
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        End placement
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="End placement">
        {open && (
          <EndForm
            placementId={placementId}
            replacements={replacements}
            planned={planned}
            onDone={(job) => {
              setOpen(false);
              setReopen(job);
            }}
          />
        )}
      </Dialog>
      {reopen && <ReopenJobDialog job={reopen} onClose={() => setReopen(undefined)} />}
    </>
  );
}

/** Nobody's in the seat now: offer to reopen the Filled requirement. */
function ReopenJobDialog({
  job,
  onClose,
}: {
  job: NonNullable<FormState["reopenJob"]>;
  onClose: () => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [, startTransition] = useTransition();
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Reopen the requirement?"
      description={`"${job.jobTitle}" is Filled, but nobody is in the seat now. Reopen it to find someone new?`}
      cancelLabel="Keep it Filled"
      confirmLabel="Reopen"
      tone="primary"
      onConfirm={() =>
        startTransition(async () => {
          const fd = new FormData();
          fd.set("id", job.jobId);
          fd.set("status", "OPEN");
          const res = await changeJobStatus({}, fd);
          toast(res.error ? { tone: "error", title: res.error } : { tone: "success", title: "Requirement reopened" });
          onClose();
          router.refresh();
        })
      }
    />
  );
}

/** Ended by mistake: put it back as it was. */
export function UndoEndButton({ placementId, name }: { placementId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const router = useRouter();
  return (
    <>
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => setOpen(true)}>
        {pending ? "Undoing…" : "Undo end"}
      </Button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Undo the end?"
        description={`The placement goes back to Active, with its old end date. ${name} goes back to Placed.`}
        confirmLabel="Undo end"
        tone="primary"
        onConfirm={() => {
          setOpen(false);
          startTransition(async () => {
            const res = await undoEndPlacement(placementId);
            toast(res.error ? { tone: "error", title: res.error } : { tone: "success", ...res.toast! });
            router.refresh();
          });
        }}
      />
    </>
  );
}

function EndForm({
  placementId,
  replacements,
  planned,
  onDone,
}: {
  placementId: string;
  replacements: ReplacementOption[];
  planned?: Planned;
  onDone: (reopen?: FormState["reopenJob"]) => void;
}) {
  const { toast } = useToast();
  const [state, formAction, pending] = useActionState(
    endPlacement,
    EMPTY_FORM_STATE,
  );
  useEffect(() => {
    if (!state.ok) return;
    if (state.toast) toast({ tone: "success", ...state.toast });
    onDone(state.reopenJob);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per save
  }, [state]);
  const errors = state.fieldErrors ?? {};
  const today = new Date().toISOString().slice(0, 10);
  const [endDate, setEndDate] = useState(
    planned?.date ? new Date(planned.date).toISOString().slice(0, 10) : today,
  );
  const future = endDate > today;

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="id" value={placementId} />

      <p className="text-sm text-slate-500">
        For someone who started and has now finished or left. If they never
        started, use Backed out instead.
      </p>

      <Field
        label="End reason"
        htmlFor="endReason"
        required
        error={errors.endReason}
        hint="Completed = clean ending; everything else marks the placement as Terminated."
      >
        <Select id="endReason" name="endReason" required defaultValue={planned?.reason ?? ""}>
          <option value="" disabled>
            Choose…
          </option>
          {PLACEMENT_END_REASONS.map((r) => (
            <option key={r} value={r}>
              {PLACEMENT_END_REASON_LABEL[r]}
            </option>
          ))}
        </Select>
      </Field>

      <Field
        label="End date"
        htmlFor="endDate"
        required
        error={errors.endDate}
        hint={
          future
            ? "A future date plans the end: they stay Placed and working until then, and you get a reminder on the day."
            : undefined
        }
      >
        <DateField id="endDate" name="endDate" value={endDate} onChange={setEndDate} required />
      </Field>

      <Field label="Notes" htmlFor="endNote" error={errors.endNote}>
        <Textarea
          id="endNote"
          name="endNote"
          rows={2}
          placeholder="Optional context for the close-out"
        />
      </Field>

      <Field
        label="Replacement submission (optional)"
        htmlFor="replacementSubmissionId"
        error={errors.replacementSubmissionId}
        hint="Pick another candidate already submitted to the same job."
      >
        <Select
          id="replacementSubmissionId"
          name="replacementSubmissionId"
          defaultValue=""
        >
          <option value="">None</option>
          {replacements.map((r) => (
            <option key={r.id} value={r.id}>
              {formatSubmissionDisplayId(r)} — {r.candidate.fullName} ({r.status})
            </option>
          ))}
        </Select>
      </Field>

      {state.error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {state.error}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : future ? "Set end date" : "End placement"}
        </Button>
      </div>
    </form>
  );
}
