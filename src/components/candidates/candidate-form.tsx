"use client";

import { useActionState, useEffect, useMemo, useState, useTransition } from "react";
import { Star, Plus, X } from "lucide-react";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { DateTimeField } from "@/components/ui/date-field";
import { LocationInput } from "@/components/ui/location-input";
import { SuggestInput } from "@/components/ui/suggest-input";
import { SearchSelect } from "@/components/ui/search-select";
import { FormSection } from "@/components/ui/form-section";
import { VISA_OPTIONS } from "@/lib/visa-options";
import { Button } from "@/components/ui/button";
import { EditConflictNotice } from "@/components/ui/edit-conflict-notice";
import {
  useUnsavedChanges,
  GuardedCancel,
} from "@/components/ui/unsaved-changes";
import { quickAddReferrer } from "@/server/actions/org-quick-add";
import { EMPTY_FORM_STATE, type FormState } from "@/lib/form-state";
import {
  CANDIDATE_STATUSES,
  CANDIDATE_STATUS_LABEL,
  DISCIPLINES,
  DISCIPLINE_LABEL,
} from "@/lib/labels";
import type { CandidateStatus } from "@/generated/prisma/enums";

export type CandidateFormValues = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  currentLocation: string;
  workAuthorization: string;
  totalExperienceYears: string;
  realTimeExperienceYears: string;
  technology: string;
  currentCompany: string;
  skills: string[];
  featuredSkills: string[];
  linkedinUrl: string;
  notes: string;
  isActive: boolean;
  status: CandidateStatus;
  tags: string[];
  lastContactedAt: string | null;
  referrerId: string;
  /** Legacy free-text source, shown read-only for rows that predate referrerId. */
  source: string;
  isWorking: boolean;
  workingType: string;
  discipline: string;
};

type CandidateAction = (prev: FormState, formData: FormData) => Promise<FormState>;
type Option = { id: string; name: string };
const ADD_REFERRER = "__add_referrer__";

type Fields = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  currentLocation: string;
  workAuthorization: string;
  totalExperienceYears: string;
  realTimeExperienceYears: string;
  technology: string;
  currentCompany: string;
  skills: string;
  linkedinUrl: string;
  notes: string;
  status: CandidateStatus;
  tags: string;
  lastContactedAt: string;
  referrerId: string;
  workingType: string;
  discipline: string;
};

function initialFields(values?: CandidateFormValues): Fields {
  return {
    firstName: values?.firstName ?? "",
    lastName: values?.lastName ?? "",
    email: values?.email ?? "",
    phone: values?.phone ?? "",
    currentLocation: values?.currentLocation ?? "",
    workAuthorization: values?.workAuthorization ?? "",
    totalExperienceYears: values?.totalExperienceYears ?? "",
    realTimeExperienceYears: values?.realTimeExperienceYears ?? "",
    technology: values?.technology ?? "",
    currentCompany: values?.currentCompany ?? "",
    skills: values ? values.skills.join(", ") : "",
    linkedinUrl: values?.linkedinUrl ?? "",
    notes: values?.notes ?? "",
    status: values?.status ?? "AVAILABLE",
    tags: values ? values.tags.join(", ") : "",
    lastContactedAt: values?.lastContactedAt ?? "",
    referrerId: values?.referrerId ?? "",
    workingType: values?.workingType ?? "",
    discipline: values?.discipline ?? "",
  };
}

export function CandidateForm({
  action,
  values,
  baseline: openedWith,
  submitLabel,
  workingTypeOptions = [],
  referrers,
  canAddReferrer = false,
}: {
  action: CandidateAction;
  values?: CandidateFormValues;
  /** Fingerprint of the values the form opened with (edit-merge). */
  baseline?: string;
  submitLabel: string;
  workingTypeOptions?: string[];
  referrers: Option[];
  canAddReferrer?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, EMPTY_FORM_STATE);
  // Inputs are controlled — React 19 resets uncontrolled <form action> fields
  // after every submit, which would wipe entries on a validation or duplicate
  // warning. Controlled <select>s must re-mount on each response (bump a key) so
  // React 19's post-action form.reset() doesn't snap them to their first option.
  const [fields, setFields] = useState<Fields>(() => initialFields(values));
  // Frozen with the fields: a refresh must not pair new fingerprints with old text.
  const [baseline] = useState(openedWith);
  // People the user has been warned about. Kept across later prompts, so saving
  // again only re-asks when the contact details match someone new.
  const [warnedIds, setWarnedIds] = useState("");
  const dupIds = state.duplicates?.map((d) => d.id).join(",");
  if (dupIds && dupIds !== warnedIds) setWarnedIds(dupIds);
  const [selectSyncKey, setSelectSyncKey] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectSyncKey((k) => k + 1);
  }, [state]);
  const [isActive, setIsActive] = useState(values?.isActive ?? true);
  const [isWorking, setIsWorking] = useState(values?.isWorking ?? false);

  // Referrer picker list in state so a quick-added referrer appears + is selected.
  const [referrerList, setReferrerList] = useState<Option[]>(referrers);
  const [showReferrerDialog, setShowReferrerDialog] = useState(false);

  // Featured (starred) skills — ≤3, must be a subset of the parsed skills. Kept
  // in state so the chip row reacts to skill edits live. (Behaviour unchanged.)
  const [featured, setFeatured] = useState<string[]>(values?.featuredSkills ?? []);
  const parsedSkills = useMemo(
    () =>
      Array.from(
        new Set(
          fields.skills
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ),
    [fields.skills],
  );
  // Prune any starred skill no longer in the list; auto-seed the top 3 while
  // nothing has been picked yet (owner: "auto-populate top 3", still editable).
  const skillsKey = parsedSkills.join("\u0000");
  const [prevSkillsKey, setPrevSkillsKey] = useState<string | null>(null);
  // Only seed for a new person: opening an old one shouldn't change it.
  const [featuredTouched, setFeaturedTouched] = useState(Boolean(values));
  if (prevSkillsKey !== skillsKey) {
    setPrevSkillsKey(skillsKey);
    setFeatured((prev) => {
      const kept = prev.filter((s) => parsedSkills.includes(s));
      // Seed top-3 only if the user hasn't curated the picks yet.
      if (!featuredTouched && kept.length === 0) return parsedSkills.slice(0, 3);
      return kept;
    });
  }
  function toggleFeatured(skill: string) {
    setFeaturedTouched(true);
    setFeatured((prev) =>
      prev.includes(skill)
        ? prev.filter((s) => s !== skill)
        : prev.length >= 3
          ? prev
          : [...prev, skill],
    );
  }
  const set =
    (name: keyof Fields) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setFields((f) => ({ ...f, [name]: e.target.value }));

  // Technology → if the committed value isn't already a skill, add it.
  function rememberTechInSkills(value: string) {
    const tech = value.trim();
    if (!tech) return;
    setFields((f) => {
      const skills = f.skills
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (skills.some((s) => s.toLowerCase() === tech.toLowerCase())) return f;
      return { ...f, skills: [...skills, tech].join(", ") };
    });
  }

  function onReferrerAdded(row: { id: string; name: string }) {
    setReferrerList((l) => (l.some((o) => o.id === row.id) ? l : [row, ...l]));
    setFields((f) => ({ ...f, referrerId: row.id }));
    setShowReferrerDialog(false);
    markDirty();
  }

  const errors = state.fieldErrors ?? {};
  const cancelHref = values ? `/candidates/${values.id}` : "/candidates";

  const [dirty, setDirty] = useState(false);
  const markDirty = () => setDirty((d) => (d ? d : true));
  useUnsavedChanges(dirty);

  const referrerOptions = referrerList.map((r) => ({ value: r.id, label: r.name }));

  return (
    <>
      <form action={formAction} onInput={markDirty} className="space-y-5">
        {values && <input type="hidden" name="id" value={values.id} />}
        {baseline && <input type="hidden" name="baseline" value={baseline} />}
        <input type="hidden" name="featuredSkills" value={featured.join(", ")} />

        {/* ── 1. Identity ─────────────────────────────────────────── */}
        <FormSection n={1} title="Identity">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="First name" htmlFor="firstName" required error={errors.firstName}>
              <Input id="firstName" name="firstName" value={fields.firstName} onChange={set("firstName")} required />
            </Field>
            <Field label="Last name" htmlFor="lastName" required error={errors.lastName}>
              <Input id="lastName" name="lastName" value={fields.lastName} onChange={set("lastName")} required />
            </Field>
            <Field label="Email" htmlFor="email" required error={errors.email}>
              <Input id="email" name="email" type="email" value={fields.email} onChange={set("email")} />
            </Field>
            <Field label="Phone" htmlFor="phone" required error={errors.phone}>
              <Input id="phone" name="phone" value={fields.phone} onChange={set("phone")} />
            </Field>
            <Field label="Current location" htmlFor="currentLocation" required error={errors.currentLocation}>
              <LocationInput
                id="currentLocation"
                name="currentLocation"
                value={fields.currentLocation}
                onChange={set("currentLocation")}
                placeholder="e.g. Memphis, TN"
              />
            </Field>
            <Field
              label="Work authorization"
              htmlFor="workAuthorization"
              required
              hint="Pick from the list, or type a custom value."
              error={errors.workAuthorization}
            >
              <SuggestInput
                id="workAuthorization"
                name="workAuthorization"
                value={fields.workAuthorization}
                options={VISA_OPTIONS}
                maxResults={VISA_OPTIONS.length}
                onChange={set("workAuthorization")}
                placeholder="e.g. US Citizen, H-1B, Green Card"
              />
            </Field>
          </div>
          <Field
            label="LinkedIn URL"
            htmlFor="linkedinUrl"
            hint="Optional. Résumés are managed on the candidate's page after saving."
            error={errors.linkedinUrl}
          >
            <Input
              id="linkedinUrl"
              name="linkedinUrl"
              type="url"
              value={fields.linkedinUrl}
              onChange={set("linkedinUrl")}
              placeholder="https://linkedin.com/in/…"
            />
          </Field>
        </FormSection>

        {/* ── 2. Experience & skills ──────────────────────────────── */}
        <FormSection n={2} title="Experience & skills">
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                name="isWorking"
                checked={isWorking}
                onChange={(e) => setIsWorking(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-2 focus:ring-indigo-200"
              />
              Working now?
            </label>
            <p className="mt-1 text-xs text-slate-500">
              {isWorking
                ? "Company + engagement type are required while working."
                : "Off → not currently employed; company + engagement type aren't required."}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label="Current company"
              htmlFor="currentCompany"
              required={isWorking}
              error={errors.currentCompany}
              hint={isWorking ? undefined : "Not working — not required."}
            >
              <Input id="currentCompany" name="currentCompany" value={fields.currentCompany} onChange={set("currentCompany")} disabled={!isWorking} />
            </Field>
            <Field
              label="Engagement type"
              htmlFor="workingType"
              required={isWorking}
              hint={
                isWorking
                  ? "C2C / W2 / Full-time — or type a new one (it's remembered)."
                  : "Not working — not required."
              }
              error={errors.workingType}
            >
              {/* Mirror Current company: disabled (greyed) when not working, not
                  a silent value-gate — a non-disabled field that drops every
                  keystroke reads as "can't type / broken". */}
              <SuggestInput
                id="workingType"
                name="workingType"
                value={fields.workingType}
                suggestions={workingTypeOptions}
                onChange={set("workingType")}
                placeholder="e.g. C2C"
                disabled={!isWorking}
              />
            </Field>
            <Field label="Total experience (years)" htmlFor="totalExperienceYears" required hint="Headline / marketed years." error={errors.totalExperienceYears}>
              <Input id="totalExperienceYears" name="totalExperienceYears" type="number" min="0" step="0.1" value={fields.totalExperienceYears} onChange={set("totalExperienceYears")} />
            </Field>
            <Field label="Real-time experience (years)" htmlFor="realTimeExperienceYears" hint="Actual hands-on years (optional)." error={errors.realTimeExperienceYears}>
              <Input id="realTimeExperienceYears" name="realTimeExperienceYears" type="number" min="0" step="0.1" value={fields.realTimeExperienceYears} onChange={set("realTimeExperienceYears")} />
            </Field>
          </div>

          <Field label="Skills" htmlFor="skills" required hint="Separate skills with commas." error={errors.skills}>
            <Input id="skills" name="skills" value={fields.skills} onChange={set("skills")} placeholder="Java, Spring Boot, AWS" />
          </Field>

          <Field
            label="Technology"
            htmlFor="technology"
            required
            hint="One primary focus tech. Pick from the skills above, or type a new one — it's added to Skills too."
            error={errors.technology}
          >
            <SuggestInput
              id="technology"
              name="technology"
              value={fields.technology}
              suggestions={parsedSkills}
              onChange={set("technology")}
              onCommit={rememberTechInSkills}
              placeholder="e.g. Java"
            />
          </Field>

          {parsedSkills.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium text-slate-700">Featured skills</p>
                <span className="text-xs tabular-nums text-slate-500">{featured.length} / 3 picked</span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {values
                  ? "Tap to pick up to 3. These show first on the candidate list."
                  : "Top 3 are auto-picked — tap to change (max 3). These show first on the candidate list."}
              </p>

              {featured.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {featured.map((s) => (
                    <span
                      key={s}
                      title={s}
                      className="inline-flex max-w-[14rem] items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 py-1 pl-2 pr-1 text-xs font-medium text-amber-900"
                    >
                      <Star className="h-3 w-3 shrink-0 fill-amber-500 text-amber-500" aria-hidden />
                      <span className="truncate">{s}</span>
                      <button
                        type="button"
                        onClick={() => toggleFeatured(s)}
                        aria-label={`Remove ${s}`}
                        className="rounded p-0.5 text-amber-700 hover:bg-amber-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {parsedSkills.some((s) => !featured.includes(s)) && (
                <>
                  <div className="mt-3 flex items-center gap-2">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      {featured.length === 0 ? "Tap to feature" : "More skills"}
                    </p>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parsedSkills
                      .filter((s) => !featured.includes(s))
                      .map((s) => {
                        const disabled = featured.length >= 3;
                        return (
                          <button
                            key={s}
                            type="button"
                            onClick={() => toggleFeatured(s)}
                            disabled={disabled}
                            title={s}
                            className={
                              "inline-flex max-w-[14rem] items-center gap-1 rounded-md border px-2 py-1 text-xs transition " +
                              (disabled
                                ? "cursor-not-allowed border-slate-200 bg-white text-slate-500"
                                : "border-slate-300 bg-white text-slate-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900")
                            }
                          >
                            <Plus className="h-3 w-3 shrink-0" aria-hidden />
                            <span className="truncate">{s}</span>
                          </button>
                        );
                      })}
                  </div>
                </>
              )}

              {errors.featuredSkills && <p className="mt-2 text-xs text-red-600">{errors.featuredSkills}</p>}
            </div>
          )}
        </FormSection>

        {/* ── 3. Sourcing ─────────────────────────────────────────── */}
        <FormSection n={3} title="Sourcing">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Source by" htmlFor="referrerId" required error={errors.referrerId} hint="Who found this candidate — a recruiter on the team, or an outside source. Pick, or add one.">
              <SearchSelect
                id="referrerId"
                name="referrerId"
                value={fields.referrerId}
                onChange={(v) =>
                  v === ADD_REFERRER
                    ? setShowReferrerDialog(true)
                    : setFields((f) => ({ ...f, referrerId: v }))
                }
                placeholder="Search sources…"
                options={referrerOptions}
                actionOption={canAddReferrer ? { value: ADD_REFERRER, label: "+ Add new source…" } : undefined}
              />
            </Field>
            <Field label="Discipline" htmlFor="discipline" required hint="IT vs Non-IT — the person's broad domain." error={errors.discipline}>
              <Select
                key={`discipline-${selectSyncKey}`}
                id="discipline"
                name="discipline"
                value={fields.discipline}
                onChange={(e) => setFields((f) => ({ ...f, discipline: e.target.value }))}
              >
                <option value="">— Select —</option>
                {DISCIPLINES.map((d) => (
                  <option key={d} value={d}>{DISCIPLINE_LABEL[d]}</option>
                ))}
              </Select>
            </Field>
          </div>
          {values?.source && !values.referrerId && (
            <>
              {/* Submit the legacy source so the server exempts this old row from
                  the "Reference required" rule (keeps it editable without forcing
                  a referrer onto a historical record). */}
              <input type="hidden" name="source" value={values.source} />
              <p className="text-xs text-slate-500">
                Legacy source by (read-only): <span className="font-medium text-slate-700">{values.source}</span>
              </p>
            </>
          )}
          <Field label="Tags" htmlFor="tags" hint="Free-form labels for filtering (comma-separated). Optional." error={errors.tags}>
            <Input id="tags" name="tags" value={fields.tags} onChange={set("tags")} placeholder="hot prospect, open to relocation" />
          </Field>
        </FormSection>

        {/* ── 4. Status & contact ─────────────────────────────────── */}
        <FormSection n={4} title="Status & contact">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Engagement status" htmlFor="status" error={errors.status}>
              <Select
                key={`status-${selectSyncKey}`}
                id="status"
                name="status"
                value={fields.status}
                onChange={(e) => setFields((f) => ({ ...f, status: e.target.value as CandidateStatus }))}
              >
                {/* "Placed" is derived from a placement (set when a candidate
                    joins) — never hand-set. Offer it only when it's already the
                    current status, so a placed candidate still renders right. */}
                {CANDIDATE_STATUSES.filter(
                  (s) => s !== "PLACED" || fields.status === "PLACED",
                ).map((s) => (
                  <option key={s} value={s}>{CANDIDATE_STATUS_LABEL[s]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Last contacted" htmlFor="lastContactedAt" hint="Optional — set it when you actually reach out (or use “Mark contacted” later)." error={errors.lastContactedAt}>
              <DateTimeField
                id="lastContactedAt"
                name="lastContactedAt"
                value={fields.lastContactedAt}
                onChange={(v) => setFields((f) => ({ ...f, lastContactedAt: v }))}
              />
            </Field>
          </div>

          <Field label="Notes" htmlFor="notes" error={errors.notes}>
            <Textarea id="notes" name="notes" rows={3} value={fields.notes} onChange={set("notes")} />
          </Field>

          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                name="isActive"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-2 focus:ring-indigo-200"
              />
              Active candidate
            </label>
            <p className="mt-1 text-xs text-slate-500">
              Uncheck to retire a candidate who is no longer available — their past submissions are kept.
            </p>
          </div>
        </FormSection>

        <input type="hidden" name="confirmed" value={warnedIds} />

        {state.needsConfirm ? (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {state.error}{" "}
            {state.duplicates?.map((d, i) => (
              <span key={d.id}>
                {i > 0 && ", "}
                <a href={`/candidates/${d.id}`} target="_blank" rel="noreferrer" className="font-medium underline">
                  {d.fullName}
                </a>
              </span>
            ))}
            . Open them to check, or save anyway.
          </div>
        ) : state.editConflict ? (
          <EditConflictNotice state={state} href={cancelHref} pending={pending} />
        ) : state.error || errors.form ? (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {state.error ?? errors.form}
          </p>
        ) : null}

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <GuardedCancel href={cancelHref} dirty={dirty} />
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : state.needsConfirm ? "Save anyway" : submitLabel}
          </Button>
        </div>
      </form>

      {showReferrerDialog && (
        <QuickAddReferrerDialog onClose={() => setShowReferrerDialog(false)} onAdded={onReferrerAdded} />
      )}
    </>
  );
}

// ── Quick-add referrer dialog (reuses the #86 quickAddReferrer action) ────────
function QuickAddReferrerDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (row: { id: string; name: string }) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(fd: FormData) {
    setError(null);
    startTransition(async () => {
      const res = await quickAddReferrer(fd);
      if (res.ok) onAdded({ id: res.id, name: res.name });
      else setError(res.error);
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 pt-16"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-bold text-slate-800">New source</h3>
          <button type="button" onClick={onClose} className="ml-auto rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">✕</button>
        </div>
        <form action={submit} className="space-y-3 px-5 py-4">
          <Field label="Name" htmlFor="qa-ref-name" required>
            <Input id="qa-ref-name" name="name" required autoFocus placeholder="Person or channel (LinkedIn, Dice…)" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Company" htmlFor="qa-ref-company"><Input id="qa-ref-company" name="company" /></Field>
            <Field label="Email" htmlFor="qa-ref-email"><Input id="qa-ref-email" name="email" type="email" /></Field>
            <Field label="Phone" htmlFor="qa-ref-phone"><Input id="qa-ref-phone" name="phone" /></Field>
          </div>
          {error && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <p className="text-xs text-slate-500">Saved to the source directory and selected here.</p>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add source"}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
