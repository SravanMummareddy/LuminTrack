import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { JobForm } from "@/components/jobs/job-form";
import { saveRequirement } from "@/server/actions/requirements";
import { loadRequirementEdit } from "@/server/requirement-edit";
import { editBaseline } from "@/lib/edit-merge";
import { canManageRequirements } from "@/lib/permissions";
import { loadRequirementFormData } from "../../form-data";

export const metadata = { title: "Edit requirement" };

/** Phase 2: edit the job + its requirement in one form. */
export default async function EditRequirementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [edit, { user, job, terms }] = await Promise.all([
    loadRequirementEdit(id),
    loadRequirementFormData(),
  ]);
  // Gone, in trash (the page offers Restore) or not allowed.
  if (!edit || !canManageRequirements(user ?? undefined))
    redirect(`/vendor-portal/${id}`);
  const { values, defaults, editable } = edit;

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
          requirementId: id,
          baseline: editBaseline(editable),
          defaults,
        }}
      />
    </div>
  );
}
