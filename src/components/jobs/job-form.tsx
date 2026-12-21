"use client";

import { RichTextEditor } from "@/components/ui/rich-text-editor";
import {
  RequirementTermsFields,
  type RequirementTermsProps,
} from "@/components/vendor-portal/requirement-form";

import { useActionState, useState, useTransition } from "react";
import { Field, Input, Textarea, Select } from "@/components/ui/field";
import { DateField } from "@/components/ui/date-field";
import { LocationInput } from "@/components/ui/location-input";
import { SearchSelect } from "@/components/ui/search-select";
import { SuggestInput } from "@/components/ui/suggest-input";
import { VISA_OPTIONS } from "@/lib/visa-options";
import { Button } from "@/components/ui/button";
import { RateChainWarning } from "@/components/ui/rate-chain-warning";
import { FormSection } from "@/components/ui/form-section";
import {
  useUnsavedChanges,
  GuardedCancel,
} from "@/components/ui/unsaved-changes";
import { jobDuration } from "@/lib/format";
import {
  JOB_STATUSES,
  JOB_STATUS_LABEL,
  WORK_MODES,
  WORK_MODE_LABEL,
  JOB_PRIORITIES,
  JOB_PRIORITY_LABEL,
  DISCIPLINES,
  DISCIPLINE_LABEL,
} from "@/lib/labels";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import {
  quickAddClient,
  quickAddVendor,
  quickAddReferrer,
} from "@/server/actions/org-quick-add";

type Option = {
  id: string;
  name: string;
  isActive: boolean;
  // Vendors only: "recruited by" (linked user, else free text).
  recruitedBy?: { fullName: string } | null;
  recruitedByName?: string | null;
};
type QuickKind = "client" | "vendor" | "referrer";
const ADD = "__add__";

const SOURCE_TYPES = [
  { value: "JOB_BOARD", label: "Job board" },
  { value: "REFERRAL", label: "Referral" },
  { value: "SISTER_COMPANY", label: "Sister company" },
  { value: "OTHER", label: "Other" },
] as const;

export type JobFormValues = {
  id: string;
  title: string;
  clientId: string;
  vendorId: string;
  sourceType: string;
  jobBoard: string;
  referrerId: string;
  sisterCompanySourceId: string;
  sourceOther: string;
  status: string;
  location: string;
  clientRate: string;
  vendorRate: string;
  description: string;
  notes: string;
  positions: string;
  /** YYYY-MM-DD or "" — bound to the shared DateField. */
  startDate: string;
  startDateEstimated: boolean;
  endDate: string;
  /** D3: YYYY-MM-DD — when the requirement was received. Defaults to today. */
  receivedAt: string;
  workMode: string;
  priority: string;
  discipline: string;
  targetCloseDate: string;
  postingUrl: string;
  workAuthRequirement: string;
  /** Comma-separated; server-action splits + dedupes. */
  skills: string;
};

type JobAction = (prev: FormState, formData: FormData) => Promise<FormState>;

const optionLabel = (name: string, isActive: boolean) =>
  isActive ? name : `${name} (inactive)`;

export function JobForm({
  action,
  clients,
  vendors,
  sources,
  referrers,
  jobBoards,
  values,
  todayIso,
  submitLabel,
  canQuickAdd = true,
  canManageRatesAndAssignment = true,
  requirement,
  cancelHref: cancelHrefProp,
  initialClientId,
  initialVendorId,
  openRequirements = [],
}: {
  action: JobAction;
  clients: Option[];
  vendors: Option[];
  sources: Option[];
  referrers: Option[];
  /** Seeded + learned job-board names for the source picker's datalist. */
  jobBoards: string[];
  values?: JobFormValues;
  /** D3: server-computed today (YYYY-MM-DD) — default + max for received date. */
  todayIso: string;
  submitLabel: string;
  /** Allow adding a new client/vendor/referrer inline (any signed-in user). */
  canQuickAdd?: boolean;
  /** Show the commercial rate fields (`job:edit_rates`). */
  canManageRatesAndAssignment?: boolean;
  /** Phase 2: render the requirement terms + rates too (merged Requirement form). */
  requirement?: RequirementTermsProps;
  cancelHref?: string;
  /** "Save & add another" keeps the client + vendor. */
  initialClientId?: string;
  initialVendorId?: string;
  /** Open requirements, for the "similar requirement exists" hint (never blocks). */
  openRequirements?: { id: string; label: string; title: string; clientId: string; vendorId: string }[];
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);
  const errors = state.fieldErrors ?? {};
  const editing = !!values;
  const cancelHref =
    cancelHrefProp ?? (values ? `/jobs/${values.id}` : "/vendor-portal");

  // Frozen with the fields: a refresh must not pair new fingerprints with old text.
  const [baseline] = useState(requirement?.baseline ?? "");
  const [dirty, setDirty] = useState(false);
  const markDirty = () => setDirty((d) => (d ? d : true));
  useUnsavedChanges(dirty);

  // Anchors (controlled so quick-add can append + select).
  const [clientList, setClientList] = useState(clients);
  const [vendorList, setVendorList] = useState(vendors);
  const [referrerList, setReferrerList] = useState(referrers);
  const [clientValue, setClientValue] = useState(values?.clientId ?? initialClientId ?? "");
  const [vendorValue, setVendorValue] = useState(values?.vendorId ?? initialVendorId ?? "");
  const [referrerValue, setReferrerValue] = useState(values?.referrerId ?? "");

  const [sourceType, setSourceType] = useState(values?.sourceType || "");

  // Dates (controlled → live-derived duration + estimated tag).
  const [startDate, setStartDate] = useState(values?.startDate ?? "");
  const [startEstimated, setStartEstimated] = useState(
    values?.startDateEstimated ?? false,
  );
  const [endDate, setEndDate] = useState(values?.endDate ?? "");
  // D3: received date. Defaults to `todayIso` (server-provided, so it's present
  // from SSR with no hydration mismatch and no reliance on an effect firing).
  // Controlled so the "logged N days later" flag updates live; `todayIso` also
  // caps the input so a future date can't be picked.
  const [receivedAt, setReceivedAt] = useState(values?.receivedAt ?? todayIso);
  const receivedLagDays = receivedAt
    ? Math.round(
        (new Date(todayIso).getTime() - new Date(receivedAt).getTime()) /
          86_400_000,
      )
    : 0;
  const duration = jobDuration(startDate || null, endDate || null, startEstimated);

  // Job description word count + short nudge.
  const [description, setDescription] = useState(values?.description ?? "");
  const plain = description.replace(/<[^>]+>/g, " ").trim();
  const words = plain ? plain.split(/\s+/).length : 0;

  // Plain text/number inputs kept CONTROLLED so React 19's post-action
  // form.reset() (fired when the action returns fieldErrors without redirecting)
  // can't silently blank them. The custom Select/Suggest/Location components
  // already survive reset via internal state; these native inputs would not,
  // producing a baffling partial wipe of the user's input on a validation bounce.
  const [fields, setFields] = useState({
    title: values?.title ?? "",
    postingUrl: values?.postingUrl ?? "",
    sourceOther: values?.sourceOther ?? "",
    positions: values?.positions != null ? String(values.positions) : "1",
    targetCloseDate: values?.targetCloseDate ?? "",
    workAuthRequirement: values?.workAuthRequirement ?? "",
    skills: values?.skills ?? "",
    vendorRate: values?.vendorRate != null ? String(values.vendorRate) : "",
    clientRate: values?.clientRate != null ? String(values.clientRate) : "",
    notes: values?.notes ?? "",
  });
  const setField =
    (k: keyof typeof fields) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setFields((f) => ({ ...f, [k]: e.target.value }));

  // Quick-add dialog.
  const [dialog, setDialog] = useState<QuickKind | null>(null);

  function onQuickAdded(kind: QuickKind, row: { id: string; name: string }) {
    const opt = { id: row.id, name: row.name, isActive: true };
    if (kind === "client") {
      setClientList((l) => (l.some((o) => o.id === opt.id) ? l : [opt, ...l]));
      setClientValue(opt.id);
    } else if (kind === "vendor") {
      setVendorList((l) => (l.some((o) => o.id === opt.id) ? l : [opt, ...l]));
      setVendorValue(opt.id);
    } else {
      setReferrerList((l) => (l.some((o) => o.id === opt.id) ? l : [opt, ...l]));
      setReferrerValue(opt.id);
    }
    setDialog(null);
    markDirty();
  }

  // Duplicate hint: an open requirement with the same client + vendor and a
  // title that contains (or is contained in) what's typed.
  const typed = fields.title.trim().toLowerCase();
  const similar =
    typed.length >= 3 && clientValue && vendorValue
      ? openRequirements.filter((o) => {
          const t = o.title.toLowerCase();
          return (
            o.clientId === clientValue &&
            o.vendorId === vendorValue &&
            o.id !== values?.id &&
            (t.includes(typed) || typed.includes(t))
          );
        })
      : [];

  const anchorOpts = (list: Option[]) =>
    list.map((o) => ({ value: o.id, label: optionLabel(o.name, o.isActive) }));
  const addOpt = (label: string) =>
    canQuickAdd ? { value: ADD, label } : undefined;

  return (
    <>
      <form action={formAction} onInput={markDirty} className="space-y-6">
        {values && <input type="hidden" name="id" value={values.id} />}
        <input type="hidden" name="sourceType" value={sourceType} />

        {/* ── 1. The role ─────────────────────────────────────────── */}
        <FormSection n={1} title="The role">
        <Field label="Job title" htmlFor="title" required error={errors.title}>
          <Input id="title" name="title" value={fields.title} onChange={setField("title")} required />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Client" htmlFor="clientId" required error={errors.clientId}>
            <SearchSelect
              id="clientId"
              name="clientId"
              value={clientValue}
              onChange={(v) => (v === ADD ? setDialog("client") : setClientValue(v))}
              placeholder="Select or type a client…"
              options={anchorOpts(clientList)}
              actionOption={addOpt("+ Add new client…")}
            />
          </Field>
          <Field label="Vendor" htmlFor="vendorId" required error={errors.vendorId}>
            <SearchSelect
              id="vendorId"
              name="vendorId"
              value={vendorValue}
              onChange={(v) => (v === ADD ? setDialog("vendor") : setVendorValue(v))}
              placeholder="Select or type a vendor…"
              options={anchorOpts(vendorList)}
              actionOption={addOpt("+ Add new vendor…")}
            />
          </Field>
          <Field label="Discipline" htmlFor="discipline" error={errors.discipline}>
            <Select id="discipline" name="discipline" defaultValue={values?.discipline ?? ""}>
              <option value="">Select…</option>
              {DISCIPLINES.map((d) => (
                <option key={d} value={d}>{DISCIPLINE_LABEL[d]}</option>
              ))}
            </Select>
          </Field>
          {requirement && editing ? (
            null // status changes only through the buttons on its page
          ) : (
          <Field label="Status" htmlFor="status" error={errors.status}>
            <Select id="status" name="status" defaultValue={values?.status ?? "OPEN"}>
              {/* A brand-new requisition can only start Open or On hold — Closed/
                  Filled/Cancelled are reached later via the status controls. Edit
                  keeps the full set so an existing job can be moved anywhere. */}
              {(editing
                ? JOB_STATUSES
                : JOB_STATUSES.filter((s) => s === "OPEN" || s === "ON_HOLD")
              ).map((s) => (
                <option key={s} value={s}>{JOB_STATUS_LABEL[s]}</option>
              ))}
            </Select>
          </Field>
          )}
          <Field label="Location" htmlFor="location" error={errors.location}>
            <LocationInput
              id="location"
              name="location"
              defaultValue={values?.location ?? ""}
              placeholder="City, ST or Remote"
            />
          </Field>
          <Field label="Work mode" htmlFor="workMode" error={errors.workMode}>
            <Select id="workMode" name="workMode" defaultValue={values?.workMode ?? ""}>
              <option value="">Select…</option>
              {WORK_MODES.map((m) => (
                <option key={m} value={m}>{WORK_MODE_LABEL[m]}</option>
              ))}
            </Select>
          </Field>
        </div>
        {similar.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Similar open requirement{similar.length > 1 ? "s" : ""}:{" "}
            {similar.slice(0, 3).map((o, k) => (
              <span key={o.id}>
                {k > 0 && " · "}
                <a href={`/vendor-portal/${o.id}`} target="_blank" rel="noreferrer" className="font-medium underline">
                  {o.label}
                </a>
              </span>
            ))}
            . You can still save.
          </div>
        )}

        {/* ── 2. Where we found it ────────────────────────────────── */}
        </FormSection>

        <FormSection n={2} title="Where we found it">
        <Field label="Source type" htmlFor="sourceType-seg" error={errors.sourceType}>
          <div className="flex flex-wrap gap-2" id="sourceType-seg">
            {SOURCE_TYPES.map((t) => (
              <label
                key={t.value}
                className={`cursor-pointer select-none rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
                  sourceType === t.value
                    ? "border-indigo-500 bg-indigo-50 text-indigo-600"
                    : "border-slate-300 text-slate-600 hover:border-indigo-300"
                }`}
              >
                <input
                  type="radio"
                  name="sourceType-radio"
                  className="sr-only"
                  checked={sourceType === t.value}
                  onChange={() => {
                    markDirty();
                    setSourceType(t.value);
                  }}
                />
                {t.label}
              </label>
            ))}
          </div>
        </Field>

        {sourceType === "JOB_BOARD" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Job board" htmlFor="jobBoard" required error={errors.jobBoard} hint="Seeded with popular boards; type your own if it's not listed.">
              <SuggestInput
                id="jobBoard"
                name="jobBoard"
                defaultValue={values?.jobBoard ?? ""}
                suggestions={jobBoards}
                maxResults={jobBoards.length}
                placeholder="LinkedIn, Indeed, Dice…"
              />
            </Field>
            <Field label="Posting URL" htmlFor="postingUrl" error={errors.postingUrl} hint="Optional — the board name is enough.">
              <Input id="postingUrl" name="postingUrl" type="url" value={fields.postingUrl} onChange={setField("postingUrl")} placeholder="https://…" />
            </Field>
          </div>
        )}
        {sourceType === "REFERRAL" && (
          <Field label="Referrer" htmlFor="referrerId" required error={errors.referrerId} hint="From your reusable Referrers directory.">
            <SearchSelect
              id="referrerId"
              name="referrerId"
              value={referrerValue}
              onChange={(v) => (v === ADD ? setDialog("referrer") : setReferrerValue(v))}
              placeholder="Select a referrer…"
              options={anchorOpts(referrerList)}
              actionOption={addOpt("+ Add referrer…")}
            />
          </Field>
        )}
        {sourceType === "SISTER_COMPANY" && (
          <Field label="Sister company" htmlFor="sisterCompanySourceId" required error={errors.sisterCompanySourceId}>
            <Select id="sisterCompanySourceId" name="sisterCompanySourceId" defaultValue={values?.sisterCompanySourceId ?? ""} required>
              <option value="">Select…</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>{optionLabel(s.name, s.isActive)}</option>
              ))}
            </Select>
          </Field>
        )}
        {sourceType === "OTHER" && (
          <Field label="Where from" htmlFor="sourceOther" required error={errors.sourceOther}>
            <Input id="sourceOther" name="sourceOther" value={fields.sourceOther} onChange={setField("sourceOther")} placeholder="Describe the source" />
          </Field>
        )}

        {/* D3: received date — when the requirement actually arrived (email /
            referral), often before it's logged. Starts the time-to-submit clock. */}
        <Field
          label="Received date"
          htmlFor="receivedAt"
          error={errors.receivedAt}
          hint="When the requirement actually arrived — not today. The time-to-submit clock starts here."
        >
          <DateField
            id="receivedAt"
            name="receivedAt"
            value={receivedAt}
            max={todayIso}
            onChange={setReceivedAt}
          />
          {receivedLagDays > 0 && (
            <span className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
              ⚑ logged {receivedLagDays} day{receivedLagDays === 1 ? "" : "s"} later
            </span>
          )}
        </Field>

        {/* ── 3. Requirement details ──────────────────────────────── */}
        </FormSection>

        <FormSection n={3} title="Requirement details">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Positions" htmlFor="positions" error={errors.positions}>
            <Input id="positions" name="positions" type="number" min="1" step="1" value={fields.positions} onChange={setField("positions")} />
          </Field>
          <Field label="Priority" htmlFor="priority" error={errors.priority}>
            <Select id="priority" name="priority" defaultValue={values?.priority ?? "MEDIUM"}>
              <option value="">Select…</option>
              {JOB_PRIORITIES.map((p) => (
                <option key={p} value={p}>{JOB_PRIORITY_LABEL[p]}</option>
              ))}
            </Select>
          </Field>
        </div>
        <div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="startDate" className="block text-sm font-medium text-slate-700">Projected start</label>
                <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-slate-600">
                  <input type="checkbox" name="startDateEstimated" value="1" checked={startEstimated} onChange={(e) => { markDirty(); setStartEstimated(e.target.checked); }} className="h-3.5 w-3.5 accent-indigo-600" />
                  estimated
                </label>
              </div>
              <DateField id="startDate" name="startDate" value={startDate} onChange={setStartDate} />
              {errors.startDate && <p className="text-xs font-medium text-red-600">{errors.startDate}</p>}
            </div>
            <Field label="Projected end" htmlFor="endDate" error={errors.endDate}>
              <DateField id="endDate" name="endDate" value={endDate} onChange={setEndDate} />
            </Field>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Duration: <span className="font-medium text-slate-700">{duration}</span>
            {" · "}If the start is unknown, tick <b>estimated</b> — a confirmed date is needed before it can be marked Filled.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Target hire-by" htmlFor="targetCloseDate" error={errors.targetCloseDate}>
            <DateField id="targetCloseDate" name="targetCloseDate" value={fields.targetCloseDate} onChange={(v) => setFields((f) => ({ ...f, targetCloseDate: v }))} />
          </Field>
          <Field label="Work-auth requirement" htmlFor="workAuthRequirement" error={errors.workAuthRequirement}>
            <SuggestInput id="workAuthRequirement" name="workAuthRequirement" value={fields.workAuthRequirement} options={VISA_OPTIONS} maxResults={VISA_OPTIONS.length} onChange={setField("workAuthRequirement")} placeholder="e.g. USC / GC / H-1B ok" />
          </Field>
        </div>
        <Field label="Skills" htmlFor="skills" error={errors.skills} hint="Separate skills with commas.">
          <Input id="skills" name="skills" value={fields.skills} onChange={setField("skills")} placeholder="e.g. React, TypeScript, AWS" />
        </Field>
        {canManageRatesAndAssignment && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {requirement ? (
              // Merged form: the requirement's Bill rate is the one users see; keep
              // the job's manager-only vendor rate as-is (decision D6).
              <input type="hidden" name="vendorRate" value={fields.vendorRate} />
            ) : (
              <Field label="Vendor rate" htmlFor="vendorRate" error={errors.vendorRate} hint="$/hr the vendor releases to us.">
                <Input id="vendorRate" name="vendorRate" type="number" min="0" step="0.01" value={fields.vendorRate} onChange={setField("vendorRate")} />
              </Field>
            )}
            <Field label="Client rate" htmlFor="clientRate" error={errors.clientRate} hint="$/hr the end client releases.">
              <Input id="clientRate" name="clientRate" type="number" min="0" step="0.01" value={fields.clientRate} onChange={setField("clientRate")} />
            </Field>
            {/* Vendor (bill) rate is what we receive; it can't exceed the client
                rate. Live, non-blocking warning — same helper the submission form uses. */}
            <div className="sm:col-span-2">
              <RateChainWarning
                rates={{
                  billRate: fields.vendorRate,
                  clientRate: fields.clientRate,
                }}
              />
            </div>
          </div>
        )}

        {/* ── 4. Description ──────────────────────────────────────── */}
        </FormSection>

        {requirement && (
          <RequirementTermsFields
            {...requirement}
            vendorRecruiter={(() => {
              const v = vendorList.find((o) => o.id === vendorValue);
              return v?.recruitedBy?.fullName ?? v?.recruitedByName ?? "";
            })()}
            errors={errors}
            resetKey={state}
            markDirty={markDirty}
            sectionStart={4}
          />
        )}

        <FormSection n={requirement ? 6 : 4} title="Description">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="description" className="block text-sm font-medium text-slate-700">
              Job description
            </label>
            <span className="text-xs text-slate-500">{words} word{words === 1 ? "" : "s"}</span>
          </div>
          <RichTextEditor id="description" name="description" value={description} onChange={setDescription} />
          {words > 0 && words < 40 && !errors.description && (
            <p className="text-xs text-amber-600">Looks short — paste the full description for better matching.</p>
          )}
          {errors.description && <p className="text-xs font-medium text-red-600">{errors.description}</p>}
        </div>
        <Field label="Notes" htmlFor="notes"  error={errors.notes}>
          <Textarea id="notes" name="notes" rows={3} value={fields.notes} onChange={setField("notes")} />
        </Field>

        </FormSection>

        {requirement?.requirementId && (
          <input type="hidden" name="baseline" value={baseline} />
        )}
        {state.editConflict ? (
          <div role="alert" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p>
              <strong>{state.error}</strong> You both changed:{" "}
              {state.editConflict.join(", ")}. Their other changes are kept.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" name="overwrite" value="1" variant="secondary" size="sm" disabled={pending}>
                Save my version
              </Button>
              <a href={cancelHref} target="_blank" rel="noreferrer" className="font-medium underline">
                See their version
              </a>
            </div>
          </div>
        ) : state.error && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{state.error}</p>
        )}
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <GuardedCancel href={cancelHref} dirty={dirty} />
          {requirement && !editing && (
            <>
              <Button type="submit" name="after" value="another" variant="secondary" disabled={pending}>
                Save &amp; add another
              </Button>
              <Button type="submit" name="after" value="submit" variant="secondary" disabled={pending}>
                Save &amp; submit a candidate
              </Button>
            </>
          )}
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : submitLabel}
          </Button>
        </div>
      </form>

      {dialog && (
        <QuickAddDialog kind={dialog} onClose={() => setDialog(null)} onAdded={(row) => onQuickAdded(dialog, row)} />
      )}
    </>
  );
}

// ── Quick-add dialog (client / vendor / referrer) ─────────────────────────────
function QuickAddDialog({
  kind,
  onClose,
  onAdded,
}: {
  kind: QuickKind;
  onClose: () => void;
  onAdded: (row: { id: string; name: string }) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const title = kind === "client" ? "New client" : kind === "vendor" ? "New vendor" : "New referrer";
  const run = kind === "client" ? quickAddClient : kind === "vendor" ? quickAddVendor : quickAddReferrer;

  function submit(fd: FormData) {
    setError(null);
    startTransition(async () => {
      const res = await run(fd);
      if (res.ok) onAdded({ id: res.id, name: res.name });
      else setError(res.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 pt-16" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-bold text-slate-800">{title}</h3>
          <button type="button" onClick={onClose} className="ml-auto rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">✕</button>
        </div>
        <form action={submit} className="space-y-3 px-5 py-4">
          <Field label="Name" htmlFor="qa-name" required>
            <Input id="qa-name" name="name" required autoFocus placeholder={kind === "referrer" ? "Person's name" : "Company name"} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {kind !== "referrer" ? (
              <Field label="Contact person" htmlFor="qa-contact"><Input id="qa-contact" name="contactPerson" /></Field>
            ) : (
              <Field label="Company" htmlFor="qa-company"><Input id="qa-company" name="company" /></Field>
            )}
            <Field label="Email" htmlFor="qa-email"><Input id="qa-email" name="email" type="email" /></Field>
            <Field label="Phone" htmlFor="qa-phone"><Input id="qa-phone" name="phone" /></Field>
            {kind !== "referrer" && (
              <Field label="Location" htmlFor="qa-location"><Input id="qa-location" name="location" /></Field>
            )}
          </div>
          <Field label="Notes" htmlFor="qa-notes"><Textarea id="qa-notes" name="notes" rows={2} /></Field>
          {error && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <p className="text-xs text-slate-500">Saved to Settings and tagged with who added it. Selected on this job.</p>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Adding…" : `Add ${kind}`}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
