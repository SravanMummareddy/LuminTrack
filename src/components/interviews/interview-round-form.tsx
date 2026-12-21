"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { Field, Input, Textarea, Select } from "@/components/ui/field";
import { format } from "date-fns";
import { clockToInstant, instantToClock } from "@/lib/zone-time";
import { EditConflictNotice } from "@/components/ui/edit-conflict-notice";
import { DateTimeField } from "@/components/ui/date-field";
import { FormSection } from "@/components/ui/form-section";
import { NullableField } from "@/components/ui/nullable-field";
import { Button } from "@/components/ui/button";
import {
  createInterviewRound,
  updateInterviewRound,
} from "@/server/actions/interviews";
import { quickAddSupportProvider } from "@/server/actions/org-quick-add";
import {
  INTERVIEW_TYPES,
  INTERVIEW_TYPE_LABEL,
  INTERVIEW_RESULTS,
  INTERVIEW_RESULT_LABEL,
  INTERVIEW_MODES,
  INTERVIEW_MODE_LABEL,
  INTERVIEW_PLATFORMS,
  INTERVIEW_PLATFORM_LABEL,
} from "@/lib/labels";
import { useToast } from "@/components/ui/toast";
import { EMPTY_FORM_STATE } from "@/lib/form-state";
import { formatDateTimeInZone } from "@/lib/format";
import { resolveCouplingTarget } from "@/lib/submission-flow";
import { EarlyResultWarning } from "./early-result-warning";
import type {
  InterviewType,
  InterviewResult,
  SubmissionStatus,
} from "@/generated/prisma/enums";

export type InterviewRoundData = {
  id: string;
  roundOrder: number;
  roundName: string;
  interviewType: InterviewType;
  interviewerName: string | null;
  interviewMode: string | null;
  interviewPlatform: string | null;
  meetingLink: string | null;
  scheduledAt: Date | string | null;
  scheduledTimezone: string | null;
  supportNeeded: boolean;
  supportProviderId: string | null;
  supportMethod: string | null;
  supportProvider: { name: string; email: string | null; phone: string | null } | null;
  result: InterviewResult;
  feedback: string | null;
  notes: string | null;
  updatedAt: Date | string;
  updatedBy: { fullName: string } | null;
  /** Fingerprint of the values the form opens with (edit-merge). */
  baseline: string;
};

/** The recruiter's own zone. Some browsers still use the old India name. */
function browserZone(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz === "Asia/Calcutta" ? "Asia/Kolkata" : tz;
}

// Curated common zones (US + India) for the timezone picker — the recruiter's
// browser-detected zone is preselected, and any zone not in this list (a stored
// value, or an unusual detected zone) is added on the fly so it stays selectable.
const TIMEZONES: { value: string; label: string }[] = [
  { value: "America/New_York", label: "Eastern (New York)" },
  { value: "America/Chicago", label: "Central (Chicago)" },
  { value: "America/Denver", label: "Mountain (Denver)" },
  { value: "America/Los_Angeles", label: "Pacific (Los Angeles)" },
  { value: "America/Phoenix", label: "Arizona (Phoenix)" },
  { value: "America/Anchorage", label: "Alaska (Anchorage)" },
  { value: "Pacific/Honolulu", label: "Hawaii (Honolulu)" },
  { value: "Asia/Kolkata", label: "India (Kolkata)" },
];

export function InterviewRoundForm({
  submissionId,
  submissionStatus,
  round,
  supportProviders,
  onDone,
  startMode,
}: {
  submissionId: string;
  submissionStatus: SubmissionStatus;
  round?: InterviewRoundData;
  supportProviders: { id: string; name: string; skills: string[] }[];
  onDone: () => void;
  /** Force the initial scheduling/done mode — "Log result" opens an awaiting
   *  round straight in "done" mode so the recruiter just records the outcome. */
  startMode?: "scheduling" | "done";
}) {
  const [state, formAction, pending] = useActionState(
    round ? updateInterviewRound : createInterviewRound,
    EMPTY_FORM_STATE,
  );
  const { toast } = useToast();

  useEffect(() => {
    if (state.ok) {
      // e.g. the "status not advanced" notice from createInterviewRound.
      if (state.toast)
        toast({ tone: "success", title: state.toast.title, description: state.toast.description });
      onDone();
    }
  }, [state.ok, state.toast, onDone, toast]);

  const errors = state.fieldErrors ?? {};

  // Inputs are controlled so the N/A toggle can clear + disable them. On EDIT a
  // field that was left blank opens pre-marked N/A (the value was a conscious
  // gap, and forcing the editor to re-touch every empty field is friction); on a
  // NEW round nothing is pre-marked, so each field must get a value or an N/A.
  const isEdit = round != null;
  const naInit = (v: string | null | undefined) => isEdit && !v;
  // The effective initial mode: an explicit startMode ("Log result" → done) wins,
  // else a round already carrying an outcome opens in done, otherwise scheduling.
  const initialMode: "scheduling" | "done" =
    startMode ??
    (round && (round.result !== "WAITING" || round.feedback) ? "done" : "scheduling");
  const [fields, setFields] = useState({
    roundName: round?.roundName ?? "",
    interviewType: (round?.interviewType as string) ?? "",
    // In done mode the result must be a real outcome (WAITING is excluded). H2:
    // no silent Completed default — a blank forces the recruiter to pick.
    result:
      initialMode === "done" &&
      !round?.feedback &&
      ((round?.result as string) ?? "WAITING") === "WAITING"
        ? ""
        : ((round?.result as string) ?? "WAITING"),
    interviewerName: round?.interviewerName ?? "",
    interviewerNameNa: naInit(round?.interviewerName),
    interviewMode: round?.interviewMode ?? "",
    interviewModeNa: naInit(round?.interviewMode),
    interviewPlatform: round?.interviewPlatform ?? "",
    interviewPlatformNa: naInit(round?.interviewPlatform),
    meetingLink: round?.meetingLink ?? "",
    meetingLinkNa: naInit(round?.meetingLink),
    // The clock in the round's zone ("2026-12-15T14:00"), not an instant: it
    // stays as typed when the zone below changes.
    scheduledAt: round?.scheduledAt
      ? instantToClock(round.scheduledAt, round.scheduledTimezone || browserZone())
      : "",
    scheduledTimezone: round?.scheduledTimezone || browserZone(),
    supportProviderId: round?.supportProviderId ?? "",
    supportProviderIdNa: naInit(round?.supportProviderId),
    supportMethod: round?.supportMethod ?? "",
    supportMethodNa: naInit(round?.supportMethod),
    feedback: round?.feedback ?? "",
    feedbackNa: naInit(round?.feedback),
    notes: round?.notes ?? "",
    reason: "",
  });
  // "Done with support" reveals the provider + method fields.
  const [withSupport, setWithSupport] = useState(round?.supportNeeded ?? false);
  // Support providers can be quick-added inline (no trip to Settings). New rows
  // merge into the local option list and get auto-selected.
  const [providerOptions, setProviderOptions] = useState(supportProviders);
  const [addingProvider, setAddingProvider] = useState(false);
  function onProviderAdded(p: { id: string; name: string }) {
    setProviderOptions((opts) =>
      opts.some((o) => o.id === p.id) ? opts : [...opts, { ...p, skills: [] }],
    );
    setFields((f) => ({
      ...f,
      supportProviderId: p.id,
      supportProviderIdNa: false,
    }));
    setAddingProvider(false);
  }

  type Fields = typeof fields;
  const set =
    (name: keyof Fields) =>
    (
      e: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) =>
      setFields((f) => ({ ...f, [name]: e.target.value }));
  // Toggling N/A on clears the paired value; off leaves it for re-entry.
  const naToggle =
    (field: keyof Fields, naField: keyof Fields) => (v: boolean) =>
      setFields((f) => ({ ...f, [naField]: v, ...(v ? { [field]: "" } : {}) }));

  const isVideo = fields.interviewMode === "VIDEO";

  // Model B: is the recruiter *scheduling* a future interview or *logging* one
  // that happened? Scheduling locks the result to Waiting and hides the outcome
  // section; a round that already carries a real result opens in "done" mode.
  const [mode, setMode] = useState<"scheduling" | "done">(initialMode);
  function switchMode(next: "scheduling" | "done") {
    setMode(next);
    setFields((f) => ({
      ...f,
      result:
        next === "scheduling"
          ? "WAITING"
          : f.result === "WAITING"
            ? round?.feedback
              ? "WAITING" // happened, decision still pending
              : "" // force an explicit outcome pick in done mode (H2)
            : f.result,
    }));
  }

  const tzOptions = useMemo(() => {
    const opts = [...TIMEZONES];
    const has = (v: string) => opts.some((o) => o.value === v);
    if (fields.scheduledTimezone && !has(fields.scheduledTimezone))
      opts.push({ value: fields.scheduledTimezone, label: fields.scheduledTimezone });
    return opts;
  }, [fields.scheduledTimezone]);

  // Unchanged → the stored instant exactly (seconds and all), so an untouched
  // save never reads as a reschedule.
  const [openedAt] = useState(fields.scheduledAt);
  const scheduledIso = !fields.scheduledAt
    ? ""
    : round?.scheduledAt &&
        fields.scheduledAt === openedAt &&
        fields.scheduledTimezone === round.scheduledTimezone
      ? new Date(round.scheduledAt).toISOString()
      : clockToInstant(fields.scheduledAt, fields.scheduledTimezone).toISOString();
  const myZone = browserZone();
  const myZoneName = TIMEZONES.find((z) => z.value === myZone)?.label.split(" (")[0];
  const yourTime =
    scheduledIso && fields.scheduledTimezone !== myZone
      ? `For you, that's ${formatDateTimeInZone(scheduledIso, myZone)}${myZoneName ? ` ${myZoneName} time` : ""}.`
      : undefined;
  // A verdict for an interview that hasn't taken place yet is usually a slip.
  const [openedNow] = useState(() => Date.now());
  const early =
    mode === "done" &&
    !["", "NO_SHOW", "CANCELLED"].includes(fields.result) &&
    fields.result !== round?.result &&
    scheduledIso !== "" &&
    Date.parse(scheduledIso) > openedNow;
  const couples =
    mode === "done" && fields.result && fields.result !== round?.result
      ? resolveCouplingTarget(submissionStatus, fields.result as InterviewResult)
      : null;
  const needsReason = couples === "REJECTED" || couples === "ON_HOLD";

  // In done mode WAITING means "happened, decision pending". COMPLETED is hidden
  // (dropped in H2 — a passing outcome is SELECTED), keeping COMPLETED only when
  // editing a legacy round that already carries it.
  const resultOptions =
    mode === "scheduling"
      ? INTERVIEW_RESULTS
      : INTERVIEW_RESULTS.filter(
          (r) =>
            r !== "COMPLETED" || round?.result === "COMPLETED",
        );

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="submissionId" value={submissionId} />
      {/* Enter means a plain save, never one of the "anyway" buttons below. */}
      <button type="submit" hidden />
      {round && <input type="hidden" name="id" value={round.id} />}
      {round && <input type="hidden" name="baseline" value={round.baseline} />}
      <input type="hidden" name="scheduledAt" value={scheduledIso} />
      {/* Hidden while scheduling, but still posted: saving must not wipe them. */}
      {mode === "scheduling" && (
        <>
          <input type="hidden" name="result" value="WAITING" />
          <input type="hidden" name="feedback" value={fields.feedback} />
          {fields.feedbackNa && <input type="hidden" name="feedback__na" value="1" />}
          <input type="hidden" name="notes" value={fields.notes} />
        </>
      )}

      <div className="inline-flex gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
        {([
          ["scheduling", "Scheduling", "Booked for later"],
          ["done", "Already happened", "Log the outcome"],
        ] as const).map(([m, label, sub]) => (
          <button
            key={m}
            type="button"
            onClick={() => switchMode(m)}
            aria-pressed={mode === m}
            className={
              mode === m
                ? "rounded-md bg-white px-3 py-1.5 text-sm font-medium text-indigo-700 shadow-sm"
                : "rounded-md px-3 py-1.5 text-sm font-medium text-slate-500 hover:text-slate-700"
            }
            title={sub}
          >
            {label}
          </button>
        ))}
      </div>

      <FormSection n={1} title="Round & outcome">
        <Field label="Round name" htmlFor="roundName" required error={errors.roundName}>
          <Input
            id="roundName"
            name="roundName"
            value={fields.roundName}
            onChange={set("roundName")}
            placeholder="e.g. Technical Round 1"
            required
          />
        </Field>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Interview type" htmlFor="interviewType" required error={errors.interviewType}>
            <Select id="interviewType" name="interviewType" value={fields.interviewType} onChange={set("interviewType")} required>
              <option value="" disabled>
                Select a type…
              </option>
              {INTERVIEW_TYPES.map((t) => (
                <option key={t} value={t}>
                  {INTERVIEW_TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          </Field>

          <Field
            label="Result"
            htmlFor="result"
            required
            error={errors.result}
            hint={mode === "scheduling" ? "Locked to Waiting — log the outcome later." : undefined}
          >
            <Select
              id="result"
              name="result"
              value={fields.result}
              onChange={set("result")}
              disabled={mode === "scheduling"}
              required={mode === "done"}
            >
              {mode === "done" && (
                <option value="" disabled>
                  Select an outcome…
                </option>
              )}
              {resultOptions.map((r) => (
                <option key={r} value={r}>
                  {mode === "done" && r === "WAITING"
                    ? "Awaiting decision"
                    : INTERVIEW_RESULT_LABEL[r]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </FormSection>

      <FormSection n={2} title="Schedule & support">
        {/* Only mode + date/time are hard-required to book a slot (Model B). The
            interviewer is often unknown when scheduling → required-or-TBD. Video
            adds platform + link. Time zone / feedback / support stay
            required-or-N/A. */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Interview mode" htmlFor="interviewMode" required error={errors.interviewMode}>
            <Select id="interviewMode" name="interviewMode" value={fields.interviewMode} onChange={set("interviewMode")} required>
              <option value="" disabled>
                Select a mode…
              </option>
              {INTERVIEW_MODES.map((m) => (
                <option key={m} value={m}>
                  {INTERVIEW_MODE_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>

          <NullableField label="Interviewer name" naLabel="TBD" htmlFor="interviewerName" name="interviewerName" na={fields.interviewerNameNa} onToggleNa={naToggle("interviewerName", "interviewerNameNa")} error={errors.interviewerName} hint="Often unknown when booking — mark TBD and fill it in later.">
            <Input id="interviewerName" name="interviewerName" value={fields.interviewerName} onChange={set("interviewerName")} placeholder="Who is interviewing — if known" disabled={fields.interviewerNameNa} />
          </NullableField>

          {/* Full width: half a column cut off the AM/PM. */}
          <div className="space-y-4 sm:col-span-2">
          <Field label="Interview date & time" htmlFor="scheduledAt" required error={errors.scheduledAt}>
            {/* The picker only works in the browser's zone, so it is handed the
                clock time as if local; the instant is worked out from the zone
                field and posted above.
                ponytail: an hour the browser's own zone skips on its clock-change
                night can't be picked; needs a zone-aware picker if it matters. */}
            <DateTimeField
              id="scheduledAt"
              value={fields.scheduledAt}
              onChange={(v) =>
                setFields((f) => ({
                  ...f,
                  scheduledAt: v ? format(new Date(v), "yyyy-MM-dd'T'HH:mm") : "",
                }))
              }
              required
            />
          </Field>

          <Field
            label="Time zone of the interview"
            htmlFor="scheduledTimezone"
            required
            error={errors.scheduledTimezone}
            hint={yourTime}
          >
            <Select
              id="scheduledTimezone"
              name="scheduledTimezone"
              value={fields.scheduledTimezone}
              onChange={set("scheduledTimezone")}
              required
            >
              {tzOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          </div>

          {isVideo && (
            <Field label="Video platform" htmlFor="interviewPlatform" error={errors.interviewPlatform} hint="Optional.">
              <Select id="interviewPlatform" name="interviewPlatform" value={fields.interviewPlatform} onChange={set("interviewPlatform")}>
                <option value="">— Select —</option>
                {INTERVIEW_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {INTERVIEW_PLATFORM_LABEL[p]}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {isVideo && (
            <Field label="Meeting link" htmlFor="meetingLink" error={errors.meetingLink} hint="Optional — add it when you have it.">
              <Input id="meetingLink" name="meetingLink" type="url" inputMode="url" placeholder="https://…" value={fields.meetingLink} onChange={set("meetingLink")} />
            </Field>
          )}
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              name="supportNeeded"
              checked={withSupport}
              onChange={(e) => setWithSupport(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            An external person assisted with this interview (support)
          </label>
          {withSupport && (
            <div className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2">
              <NullableField label="Support provider" htmlFor="supportProviderId" name="supportProviderId" na={fields.supportProviderIdNa} onToggleNa={naToggle("supportProviderId", "supportProviderIdNa")} error={errors.supportProviderId}>
                <Select id="supportProviderId" name="supportProviderId" value={fields.supportProviderId} onChange={set("supportProviderId")} disabled={fields.supportProviderIdNa}>
                  <option value="">— Select —</option>
                  {providerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.skills.length ? ` · ${p.skills.slice(0, 3).join(", ")}` : ""}
                    </option>
                  ))}
                </Select>
                {!fields.supportProviderIdNa &&
                  (addingProvider ? (
                    <AddProviderInline
                      onAdded={onProviderAdded}
                      onCancel={() => setAddingProvider(false)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAddingProvider(true)}
                      className="mt-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"
                    >
                      + Add a new provider
                    </button>
                  ))}
              </NullableField>
              <NullableField label="Support method" htmlFor="supportMethod" name="supportMethod" na={fields.supportMethodNa} onToggleNa={naToggle("supportMethod", "supportMethodNa")} error={errors.supportMethod} hint="How support was given (free text).">
                <Input id="supportMethod" name="supportMethod" placeholder="e.g. live audio support" value={fields.supportMethod} onChange={set("supportMethod")} disabled={fields.supportMethodNa} />
              </NullableField>
            </div>
          )}
        </div>
      </FormSection>

      {/* Model B: the outcome only exists once the interview happened — hidden
          while scheduling so a new round captures just the schedule. */}
      {mode === "done" && (
        <FormSection n={3} title="Outcome & feedback">
          {needsReason && (
            <Field
              label={couples === "REJECTED" ? "Rejection reason" : "Hold reason"}
              htmlFor="reason"
              required
              error={errors.reason}
            >
              <Textarea
                id="reason"
                name="reason"
                rows={2}
                value={fields.reason}
                onChange={set("reason")}
                placeholder={
                  couples === "REJECTED"
                    ? "Why was the candidate rejected?"
                    : "Why is this on hold?"
                }
              />
            </Field>
          )}
          <NullableField label="Feedback" htmlFor="feedback" name="feedback" na={fields.feedbackNa} onToggleNa={naToggle("feedback", "feedbackNa")} error={errors.feedback}>
            <Textarea id="feedback" name="feedback" rows={3} value={fields.feedback} onChange={set("feedback")} disabled={fields.feedbackNa} />
          </NullableField>

          <Field label="Notes" htmlFor="notes" error={errors.notes} hint="Optional.">
            <Textarea id="notes" name="notes" rows={2} value={fields.notes} onChange={set("notes")} />
          </Field>
        </FormSection>
      )}

      {state.editConflict ? (
        <EditConflictNotice
          state={state}
          href={`/submissions/${submissionId}`}
          pending={pending}
        />
      ) : state.error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {state.error}
        </p>
      )}

      {early && <EarlyResultWarning at={scheduledIso} tz={fields.scheduledTimezone} />}

      {state.clash && !pending && (
        <div role="alert" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p>{state.clash}</p>
          {/* Reaching this check means any edit conflict was already settled. */}
          <input type="hidden" name="overwrite" value="1" />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => document.getElementById("scheduledAt")?.click()}
            >
              Change the time
            </Button>
            <Button type="submit" name="clashOk" value="1" variant="secondary" size="sm">
              Book anyway
            </Button>
          </div>
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending
            ? "Saving…"
            : early
              ? "Save result anyway"
              : round
                ? "Save changes"
                : "Add round"}
        </Button>
      </div>
    </form>
  );
}

/** Inline quick-add for a support provider. Not a <form> (it lives inside the
 *  round form — nested forms are invalid); submits via a button handler that
 *  calls the quick-add action and hands the new row back to be selected. */
function AddProviderInline({
  onAdded,
  onCancel,
}: {
  onAdded: (p: { id: string; name: string }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    if (!name.trim()) return;
    setPending(true);
    setError(null);
    const fd = new FormData();
    fd.set("name", name.trim());
    fd.set("email", email);
    fd.set("phone", phone);
    const res = await quickAddSupportProvider(fd);
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onAdded({ id: res.id, name: res.name });
  }

  return (
    <div className="mt-2 space-y-2 rounded-md border border-indigo-200 bg-indigo-50/40 p-2.5">
      <Input
        placeholder="Provider name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
      />
      <div className="grid grid-cols-2 gap-2">
        <Input
          type="email"
          placeholder="Email (optional)"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          placeholder="Phone (optional)"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="text-xs font-medium text-slate-500 hover:text-slate-700"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={pending || !name.trim()}
          className="rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {pending ? "Adding…" : "Add provider"}
        </button>
      </div>
    </div>
  );
}
