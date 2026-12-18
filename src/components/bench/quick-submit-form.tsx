"use client";

import { useActionState, useState } from "react";
import { quickSubmit } from "@/server/actions/requirements";
import { Field, Input, Textarea, Select } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { DateField } from "@/components/ui/date-field";
import { SubmitButton } from "@/components/ui/submit-button";
import { LinkButton } from "@/components/ui/button";
import { RateChainWarning } from "@/components/ui/rate-chain-warning";
import { payRatesFor } from "@/lib/validation/requirement";
import type { FormState } from "@/lib/form-state";

type Opt = { id: string; name: string };
type OpenReq = {
  id: string;
  label: string;
  title: string;
  clientId: string;
  vendorId: string;
};

/** Segmented W2 / C2C / Both picker posting one hidden value. */
function Choice({
  name,
  value,
  onChange,
  options,
}: {
  name: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div role="radiogroup" className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(value === o.value ? "" : o.value)}
          className={`rounded-full border px-3 py-1 text-sm ${
            value === o.value
              ? "border-indigo-500 bg-indigo-50 text-indigo-700"
              : "border-slate-300 text-slate-600 hover:bg-slate-50"
          }`}
        >
          {o.label}
        </button>
      ))}
      <input type="hidden" name={name} value={value} />
    </div>
  );
}

/** PF-5: submit a bench person to a brand-new requirement in one save. */
export function QuickSubmitForm({
  candidateId,
  candidateName,
  leastRateC2C,
  clients,
  vendors,
  resumes,
  openRequirements,
  todayIso,
  cancelHref,
}: {
  candidateId: string;
  candidateName: string;
  leastRateC2C: number | null;
  clients: Opt[];
  vendors: Opt[];
  resumes: { id: string; label: string }[];
  openRequirements: OpenReq[];
  todayIso: string;
  cancelHref: string;
}) {
  const [state, action] = useActionState<FormState, FormData>(quickSubmit, {});
  const e = state.fieldErrors ?? {};
  const [f, setF] = useState({
    submittedOn: todayIso,
    title: "",
    clientId: "",
    vendorId: "",
    location: "",
    engagement: "",
    submitAs: "",
    billRate: "",
    payRate: "",
    payRateC2c: "",
    candidateResumeId: resumes[0]?.id ?? "",
    overrideReason: "",
  });
  const set = (k: keyof typeof f) => (v: string) =>
    setF((s) => ({ ...s, [k]: v }));
  const ev =
    (k: keyof typeof f) =>
    (
      x: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) =>
      set(k)(x.target.value);

  const { needsW2, needsC2c } = payRatesFor(f.engagement);
  const subAs = f.engagement === "BOTH" ? f.submitAs : f.engagement;
  const subPay =
    subAs === "W2" ? f.payRate : subAs === "C2C" ? f.payRateC2c : "";
  const opts = (l: Opt[]) => l.map((o) => ({ value: o.id, label: o.name }));

  const typed = f.title.trim().toLowerCase();
  const similar =
    typed.length >= 3 && f.clientId && f.vendorId
      ? openRequirements.filter((o) => {
          const t = o.title.toLowerCase();
          return (
            o.clientId === f.clientId &&
            o.vendorId === f.vendorId &&
            (t.includes(typed) || typed.includes(t))
          );
        })
      : [];

  return (
    <form
      action={action}
      className="space-y-5 rounded-lg border border-slate-200 bg-white p-5"
    >
      <input type="hidden" name="candidateId" value={candidateId} />
      {/* The job was received no later than the submission. */}
      <input type="hidden" name="receivedAt" value={f.submittedOn} />
      {state.error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          {state.error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label="Date submitted"
          htmlFor="submittedOn"
          required
          error={e.submittedOn}
          hint="Today or earlier."
        >
          <DateField
            id="submittedOn"
            name="submittedOn"
            value={f.submittedOn}
            onChange={set("submittedOn")}
            max={todayIso}
            required
          />
        </Field>
        <Field label="Candidate">
          <Input value={candidateName} disabled />
        </Field>
      </div>

      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Requirement
        </h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Job title" htmlFor="title" required error={e.title}>
            <Input
              id="title"
              name="title"
              value={f.title}
              onChange={ev("title")}
              required
            />
          </Field>
          <Field label="Vendor" htmlFor="vendorId" required error={e.vendorId}>
            <SearchSelect
              id="vendorId"
              name="vendorId"
              value={f.vendorId}
              onChange={set("vendorId")}
              options={opts(vendors)}
              placeholder="Select a vendor…"
            />
          </Field>
          <Field label="Client" htmlFor="clientId" required error={e.clientId}>
            <SearchSelect
              id="clientId"
              name="clientId"
              value={f.clientId}
              onChange={set("clientId")}
              options={opts(clients)}
              placeholder="Select a client…"
            />
          </Field>
        </div>
        {similar.length > 0 && (
          <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Open requirement already exists:{" "}
            {similar.slice(0, 3).map((o, k) => (
              <span key={o.id}>
                {k > 0 && " · "}
                {o.label} —{" "}
                <a
                  href={`/vendor-portal/${o.id}/convert?candidateId=${candidateId}`}
                  className="font-medium underline"
                >
                  submit to that one instead
                </a>
              </span>
            ))}
          </div>
        )}
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Job location" htmlFor="location" error={e.location}>
            <Input
              id="location"
              name="location"
              value={f.location}
              onChange={ev("location")}
              placeholder="City, ST or Remote"
            />
          </Field>
          <Field label="Engagement the job accepts" error={e.engagement}>
            <Choice
              name="engagement"
              value={f.engagement}
              onChange={set("engagement")}
              options={[
                { value: "W2", label: "W2" },
                { value: "C2C", label: "C2C" },
                { value: "BOTH", label: "Both (W2 + C2C)" },
              ]}
            />
          </Field>
        </div>
      </div>

      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Rates
        </h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field
            label="Bill rate"
            htmlFor="billRate"
            error={e.billRate}
            hint="$/hr the vendor releases to us."
          >
            <Input
              id="billRate"
              name="billRate"
              type="number"
              min="0"
              step="0.01"
              value={f.billRate}
              onChange={ev("billRate")}
              placeholder="Pending"
            />
          </Field>
          {needsW2 && (
            <Field label="Pay rate (W2)" htmlFor="payRate" error={e.payRate}>
              <Input
                id="payRate"
                name="payRate"
                type="number"
                min="0"
                step="0.01"
                value={f.payRate}
                onChange={ev("payRate")}
                placeholder="Pending"
              />
            </Field>
          )}
          {needsC2c && (
            <Field
              label="Pay rate (C2C)"
              htmlFor="payRateC2c"
              error={e.payRateC2c}
              hint={
                leastRateC2C != null
                  ? `${candidateName}'s lowest C2C: $${leastRateC2C}/hr`
                  : undefined
              }
            >
              <Input
                id="payRateC2c"
                name="payRateC2c"
                type="number"
                min="0"
                step="0.01"
                value={f.payRateC2c}
                onChange={ev("payRateC2c")}
                placeholder="Pending"
              />
            </Field>
          )}
        </div>
        {subPay && f.billRate && (
          <div className="mt-3">
            <RateChainWarning
              rates={{
                payRate: subPay,
                billRate: f.billRate,
                payLabel: `Pay rate (${subAs})`,
              }}
            />
          </div>
        )}
      </div>

      {f.engagement === "BOTH" && (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
          <Field
            label={`Submitting ${candidateName} as`}
            required
            error={e.submitAs}
          >
            <Choice
              name="submitAs"
              value={f.submitAs}
              onChange={set("submitAs")}
              options={[
                { value: "W2", label: "W2" },
                { value: "C2C", label: "C2C" },
              ]}
            />
          </Field>
          <p className="mt-1 text-xs text-slate-500">
            A submission is one or the other; its pay rate is the matching one
            above.
          </p>
        </div>
      )}

      <Field
        label="Résumé"
        htmlFor="candidateResumeId"
        error={e.candidateResumeId}
      >
        <Select
          id="candidateResumeId"
          name="candidateResumeId"
          value={f.candidateResumeId}
          onChange={ev("candidateResumeId")}
        >
          {resumes.map((r, i) => (
            <option key={r.id} value={r.id}>
              {r.label}
              {i === 0 ? " (latest)" : ""}
            </option>
          ))}
          <option value="">No résumé</option>
        </Select>
      </Field>

      {e.overrideReason && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-medium text-amber-800">
            Review before submitting
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-amber-800">
            {e.overrideReason.split("\n").map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <Field
            label="Reason for submitting anyway"
            htmlFor="overrideReason"
            required
            hint="Captured on the audit trail."
          >
            <Textarea
              id="overrideReason"
              name="overrideReason"
              rows={2}
              value={f.overrideReason}
              onChange={ev("overrideReason")}
              required
            />
          </Field>
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <LinkButton href={cancelHref} variant="secondary">
          Cancel
        </LinkButton>
        <SubmitButton pendingLabel="Submitting…">Submit</SubmitButton>
      </div>
    </form>
  );
}
