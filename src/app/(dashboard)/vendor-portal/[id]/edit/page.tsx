import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { JobForm } from "@/components/jobs/job-form";
import { saveRequirement } from "@/server/actions/requirements";
import { getVendorRequirement } from "@/server/queries/requirements";
import { getJobForEdit, toJobFormValues } from "@/server/queries/jobs";
import { canManageRequirements } from "@/lib/permissions";
import { loadRequirementFormData } from "../../form-data";

export const metadata = { title: "Edit requirement" };

const rateStr = (v: number | null) => (v === null ? "" : String(v));

/** Phase 2: edit the job + its requirement in one form. */
export default async function EditRequirementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const requirement = await getVendorRequirement(id);
  if (!requirement) notFound();
  const [{ user, job, terms }, jobRow] = await Promise.all([
    loadRequirementFormData(),
    getJobForEdit(requirement.job.id),
  ]);
  if (!canManageRequirements(user ?? undefined))
    redirect(`/vendor-portal/${id}`);
  if (!jobRow) notFound();

  const values = toJobFormValues(jobRow);
  // Legacy rows: the requirement may carry a location / duties the job lacks.
  values.location ||= requirement.location ?? "";
  values.description ||= requirement.jobDuties ?? "";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={`/vendor-portal/${id}`}
        className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to requirement
      </Link>
      <PageHeader title="Edit requirement" description={values.title} />
      <JobForm
        action={saveRequirement}
        {...job}
        values={values}
        submitLabel="Save changes"
        cancelHref={`/vendor-portal/${id}`}
        requirement={{
          ...terms,
          requirementId: requirement.id,
          defaults: {
            candidateId: requirement.candidateId ?? "",
            recruiterId: requirement.recruiterId ?? "",
            payRate: rateStr(requirement.payRate),
            payRateC2c: rateStr(requirement.payRateC2c),
            billRate: rateStr(requirement.billRate),
            engagement: requirement.engagement ?? "",
            vendorRecruiterName: requirement.vendorRecruiterName ?? "",
            teamLead: requirement.teamLead ?? "",
            submissionNotes: requirement.submissionNotes ?? "",
          },
        }}
      />
    </div>
  );
}
