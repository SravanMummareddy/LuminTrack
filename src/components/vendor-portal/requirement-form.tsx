"use client";

import { useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Field, Input, Textarea, Select } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { RateChainWarning } from "@/components/ui/rate-chain-warning";
import { FormSection } from "@/components/ui/form-section";
import { Button } from "@/components/ui/button";
import { payRatesFor } from "@/lib/validation/requirement";
import { REQUIREMENT_ENGAGEMENTS, BENCH_ENGAGEMENT_LABEL } from "@/lib/labels";
import { quickAddUser } from "@/server/actions/users";

export type Recruiter = { id: string; fullName: string; isActive: boolean };
export type RoleOpt = { id: string; name: string; isManagerTier: boolean };

/** Sentinel value the people-pickers use to trigger the "add user" dialog. */
const ADD_USER = "__add_user__";
/** Which people-picker opened the add-user dialog (drives what gets selected). */
type AddTarget = "vendorRecruiterName" | "teamLead" | "recruiterId";

export type RequirementTermsValues = {
  candidateId: string;
  recruiterId: string;
  payRate: string;
  payRateC2c: string;
  billRate: string;
  engagement: string;
  vendorRecruiterName: string;
  teamLead: string;
  submissionNotes: string;
};

const EMPTY: RequirementTermsValues = {
  candidateId: "",
  recruiterId: "",
  payRate: "",
  payRateC2c: "",
  billRate: "",
  engagement: "",
  vendorRecruiterName: "",
  teamLead: "",
  submissionNotes: "",
};

export type RequirementTermsProps = {
  /** Edit only: fingerprint of the values the form opened with (edit-merge). */
  baseline?: string;
  /** Requirement being edited (absent on create). */
  requirementId?: string;
  recruiters: Recruiter[];
  /** Team-lead / manager users for the "Team lead" picker (stores the name). */
  teamLeads?: { id: string; fullName: string }[];
  /** Assignable roles for the quick-add-user dialog. */
  roles?: RoleOpt[];
  canAddUser?: boolean;
  canGrantManager?: boolean;
  /** userId → their team's active-lead name, for the Team-lead auto-fill. */
  recruiterLead?: Record<string, string>;
  defaults?: Partial<RequirementTermsValues>;
};

/**
 * Phase 2 (requirement merge): the requirement's terms + rates, rendered INSIDE
 * the job form so one form saves the Job and its requirement together. Location
 * and job description come from the job fields above. All fields optional.
 * Controlled inputs so React 19's post-action form reset can't wipe them.
 */
export function RequirementTermsFields({
  requirementId,
  recruiters,
  teamLeads = [],
  roles = [],
  canAddUser = false,
  canGrantManager = false,
  recruiterLead = {},
  defaults,
  errors,
  resetKey,
  markDirty,
  sectionStart,
  vendorRecruiter = "",
}: RequirementTermsProps & {
  /** The picked vendor's "recruited by" person — prefills Vendor recruiter. */
  vendorRecruiter?: string;
  errors: Record<string, string | undefined>;
  /** Changes after each action result — re-keys the plain <Select>s. */
  resetKey: unknown;
  markDirty: () => void;
  /** Number of the first FormSection rendered here. */
  sectionStart: number;
}) {
  const mode = requirementId ? "edit" : "create";
  const [fields, setFields] = useState<RequirementTermsValues>({
    ...EMPTY,
    ...defaults,
    vendorRecruiterName: defaults?.vendorRecruiterName || vendorRecruiter,
  });
  // Vendor recruiter follows the picked vendor's "recruited by" until set by
  // hand (same convenience the old job-picker form had). Adjusted during render
  // when the vendor changes, not in an effect.
  const [vendorRecAuto, setVendorRecAuto] = useState(
    !defaults?.vendorRecruiterName,
  );
  const [lastVendorRec, setLastVendorRec] = useState(vendorRecruiter);
  if (vendorRecruiter !== lastVendorRec) {
    setLastVendorRec(vendorRecruiter);
    if (vendorRecruiter && (vendorRecAuto || !fields.vendorRecruiterName)) {
      setFields((f) => ({ ...f, vendorRecruiterName: vendorRecruiter }));
      setVendorRecAuto(true);
    }
  }
  // The people-picker option lists live in state so a quick-added user appears.
  const [userList, setUserList] = useState<Recruiter[]>(recruiters);
  const [leadNames, setLeadNames] = useState<string[]>(
    teamLeads.map((t) => t.fullName),
  );
  const [addUserFor, setAddUserFor] = useState<AddTarget | null>(null);
  // Team lead follows the picked marketing recruiter until it's set by hand —
  // restores the old "leave blank → derive from the recruiter" convenience while
  // keeping the field required + editable. A saved value starts as "manual".
  const [teamLeadAuto, setTeamLeadAuto] = useState(!defaults?.teamLead);
  // Controlled so React 19's post-action form.reset() can't silently re-check it
  // after a validation bounce — an uncontrolled defaultChecked would revert a
  // deliberate un-check and send an assignment email the user opted out of.
  const [notifyRecruiter, setNotifyRecruiter] = useState(false);

  function onRecruiterChange(v: string) {
    if (v === ADD_USER) return setAddUserFor("recruiterId");
    // Picking someone (the default is yourself) offers the assignment email.
    if (mode === "create") setNotifyRecruiter(true);
    const lead = recruiterLead[v];
    const takeLead = !!lead && (teamLeadAuto || !fields.teamLead);
    setFields((f) => ({
      ...f,
      recruiterId: v,
      ...(takeLead ? { teamLead: lead } : {}),
    }));
    if (takeLead) setTeamLeadAuto(true);
  }

  function onTeamLeadChange(v: string) {
    if (v === ADD_USER) return setAddUserFor("teamLead");
    setTeamLeadAuto(false); // a manual pick pins it — recruiter changes won't override
    setFields((f) => ({ ...f, teamLead: v }));
  }

  // Re-key the plain <Select>s after React 19's post-action <form> reset so they
  // re-apply their controlled value (same fix as the submission form).
  const [selectSyncKey, setSelectSyncKey] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectSyncKey((k) => k + 1);
  }, [resetKey]);

  const set =
    (name: keyof RequirementTermsValues) =>
    (
      e: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) =>
      setFields((f) => ({ ...f, [name]: e.target.value }));

  // "Value or an option that isn't in the list yet" — keep a saved name pickable.
  const withSaved = (names: string[], saved: string) =>
    saved && !names.includes(saved) ? [saved, ...names] : names;
  const userNames = userList.map((u) => u.fullName);
  const vendorRecruiterOpts = withSaved(
    userNames,
    fields.vendorRecruiterName,
  ).map((n) => ({ value: n, label: n }));
  const teamLeadOpts = withSaved(leadNames, fields.teamLead).map((n) => ({
    value: n,
    label: n,
  }));
  const recruiterOpts = userList.map((r) => ({
    value: r.id,
    label: r.isActive ? r.fullName : `${r.fullName} (inactive)`,
  }));
  const addOpt = canAddUser
    ? { value: ADD_USER, label: "+ Add new user…" }
    : undefined;

  function onUserAdded(row: { id: string; fullName: string }) {
    setUserList((l) =>
      l.some((u) => u.id === row.id)
        ? l
        : [{ id: row.id, fullName: row.fullName, isActive: true }, ...l],
    );
    if (addUserFor === "vendorRecruiterName")
      setFields((f) => ({ ...f, vendorRecruiterName: row.fullName }));
    else if (addUserFor === "teamLead") {
      setLeadNames((l) =>
        l.includes(row.fullName) ? l : [row.fullName, ...l],
      );
      setTeamLeadAuto(false); // explicitly-added lead is a manual pick
      setFields((f) => ({ ...f, teamLead: row.fullName }));
    } else if (addUserFor === "recruiterId") {
      setFields((f) => ({ ...f, recruiterId: row.id }));
    }
    setAddUserFor(null);
    markDirty();
  }

  const { needsW2, needsC2c } = payRatesFor(fields.engagement);

  const rateField = (
    key: "billRate" | "payRate" | "payRateC2c",
    label: string,
    _naLabel: string,
    hint: string,
  ) => (
    <Field label={label} htmlFor={key} error={errors[key]} hint={hint}>
      <Input
        id={key}
        name={key}
        type="number"
        min="0"
        step="0.01"
        inputMode="decimal"
        value={fields[key]}
        onChange={set(key)}
        placeholder="Pending"
      />
    </Field>
  );

  return (
    <div onInput={markDirty} className="space-y-6">
      {requirementId && (
        <input type="hidden" name="requirementId" value={requirementId} />
      )}
      {/* Candidate is chosen at submission time — carry any existing value. */}
      <input type="hidden" name="candidateId" value={fields.candidateId} />
      <FormSection n={sectionStart} title="Requirement terms">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Engagement"
            htmlFor="engagement"
            error={errors.engagement}
            hint="C2C, W2, or Both — the recruiter picks the candidate's actual one when submitting."
          >
            <Select
              key={`engagement-${selectSyncKey}`}
              id="engagement"
              name="engagement"
              value={fields.engagement}
              onChange={set("engagement")}
            >
              <option value="">— Select —</option>
              {REQUIREMENT_ENGAGEMENTS.map((e) => (
                <option key={e} value={e}>
                  {BENCH_ENGAGEMENT_LABEL[e]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Vendor recruiter"
            htmlFor="vendorRecruiterName"
            error={errors.vendorRecruiterName}
            hint="Who recruited this vendor — pick a user, or add one."
          >
            <SearchSelect
              id="vendorRecruiterName"
              name="vendorRecruiterName"
              value={fields.vendorRecruiterName}
              onChange={(v) =>
                v === ADD_USER
                  ? setAddUserFor("vendorRecruiterName")
                  : (setVendorRecAuto(false),
                    setFields((f) => ({ ...f, vendorRecruiterName: v })))
              }
              placeholder="Search users…"
              options={vendorRecruiterOpts}
              actionOption={addOpt}
            />
          </Field>
          <Field
            label="Team lead"
            htmlFor="teamLead"
            error={errors.teamLead}
            hint="Owns this requirement."
          >
            <SearchSelect
              id="teamLead"
              name="teamLead"
              value={fields.teamLead}
              onChange={onTeamLeadChange}
              placeholder="Search team leads…"
              options={teamLeadOpts}
              actionOption={addOpt}
            />
          </Field>
        </div>

        <Field
          label="Marketing recruiter"
          htmlFor="recruiterId"
          error={errors.recruiterId}
          hint="Who will market / submit this requirement. Leave blank if unassigned."
        >
          <SearchSelect
            id="recruiterId"
            name="recruiterId"
            value={fields.recruiterId}
            onChange={onRecruiterChange}
            placeholder="Search recruiters…"
            options={recruiterOpts}
            actionOption={addOpt}
          />
        </Field>

        {fields.recruiterId && (
          <label className="flex items-start gap-2.5">
            <input
              type="checkbox"
              name="notifyRecruiter"
              checked={notifyRecruiter}
              onChange={(e) => setNotifyRecruiter(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-green-600"
            />
            <span>
              <span className="block text-sm font-medium text-slate-800">
                Notify recruiter by email
              </span>
              <span className="block text-xs text-slate-500">
                Sends the assignment email when you save (note-less — use the
                Email recruiter button to add a message).
              </span>
            </span>
          </label>
        )}
      </FormSection>

      <FormSection n={sectionStart + 1} title="Rates">
        <p className="text-xs text-slate-500">
          Bill ≥ Pay. The pay rates shown follow the engagement.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {rateField(
            "billRate",
            "Bill rate",
            "Pending",
            "$/hr the vendor releases to us.",
          )}
          {needsW2 &&
            rateField(
              "payRate",
              "Pay rate (W2)",
              "Pending",
              "$/hr to a W2 consultant.",
            )}
          {needsC2c &&
            rateField(
              "payRateC2c",
              "Pay rate (C2C)",
              "Pending",
              "$/hr to a C2C consultant's company.",
            )}
        </div>
        {/* Live, non-blocking check so Pay > Bill is caught here rather than
            at convert time — one per pay rate in play. */}
        {needsW2 && (
          <RateChainWarning
            rates={{
              billRate: fields.billRate || null,
              payRate: fields.payRate || null,
              payLabel: "Pay rate (W2)",
            }}
          />
        )}
        {needsC2c && (
          <RateChainWarning
            rates={{
              billRate: fields.billRate || null,
              payRate: fields.payRateC2c || null,
              payLabel: "Pay rate (C2C)",
            }}
          />
        )}
        <Field
          label="Submission notes"
          htmlFor="submissionNotes"
          error={errors.submissionNotes}
          hint="Optional — carried into the submission when a candidate is submitted."
        >
          <Textarea
            id="submissionNotes"
            name="submissionNotes"
            rows={2}
            value={fields.submissionNotes}
            onChange={set("submissionNotes")}
          />
        </Field>
      </FormSection>

      {addUserFor &&
        createPortal(
          <QuickAddUserDialog
            roles={
              canGrantManager ? roles : roles.filter((r) => !r.isManagerTier)
            }
            onClose={() => setAddUserFor(null)}
            onAdded={onUserAdded}
          />,
          document.body,
        )}
    </div>
  );
}

// ── Quick-add user dialog ─────────────────────────────────────────────────────
function QuickAddUserDialog({
  roles,
  onClose,
  onAdded,
}: {
  roles: RoleOpt[];
  onClose: () => void;
  onAdded: (row: { id: string; fullName: string }) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(fd: FormData) {
    setError(null);
    startTransition(async () => {
      const res = await quickAddUser(fd);
      if (res.ok) onAdded({ id: res.id, fullName: res.fullName });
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
          <h3 className="text-sm font-bold text-slate-800">New user</h3>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <form action={submit} className="space-y-3 px-5 py-4">
          <Field label="Full name" htmlFor="qa-name" required>
            <Input
              id="qa-name"
              name="fullName"
              required
              autoFocus
              placeholder="Jordan Blake"
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Email" htmlFor="qa-email" required>
              <Input
                id="qa-email"
                name="email"
                type="email"
                required
                placeholder="name@company.com"
              />
            </Field>
            <Field label="Role" htmlFor="qa-role" required>
              <Select id="qa-role" name="roleId" defaultValue="">
                <option value="">— Select —</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {error && (
            <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <p className="text-xs text-slate-500">
            Creates a real account. A temporary password is generated — set the
            real one in Settings before they sign in.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Adding…" : "Add user"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
