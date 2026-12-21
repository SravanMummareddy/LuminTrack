import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { JobForm } from "@/components/jobs/job-form";
import { saveRequirement } from "@/server/actions/requirements";
import { canManageRequirements } from "@/lib/permissions";
import { getJobForEdit, toJobFormValues } from "@/server/queries/jobs";
import { loadRequirementFormData } from "../form-data";
import { getScopedPrisma } from "@/lib/session";
import { formatVendorRequirementDisplayId } from "@/lib/format";

export const metadata = { title: "New requirement" };

/** Phase 2: one form creates the job + its requirement together. */
export default async function NewRequirementPage({
  searchParams,
}: {
  searchParams: Promise<{
    clientId?: string;
    vendorId?: string;
    jobId?: string;
  }>;
}) {
  const { user, job, terms } = await loadRequirementFormData();
  if (!canManageRequirements(user ?? undefined)) redirect("/vendor-portal");
  const { clientId, vendorId, jobId } = await searchParams;
  // From the old Job page: add the requirement to that existing job.
  const jobRow = jobId ? await getJobForEdit(jobId) : null;
  const values = jobRow ? toJobFormValues(jobRow) : undefined;
  const db = await getScopedPrisma();
  const open = await db.vendorRequirement.findMany({
    where: { job: { deletedAt: null, status: { in: ["OPEN", "ON_HOLD"] } } },
    select: {
      id: true,
      seq: true,
      job: { select: { title: true, clientId: true, vendorId: true } },
    },
  });
  const openRequirements = open.map((o) => ({
    id: o.id,
    label: `${formatVendorRequirementDisplayId(o)} "${o.job.title}"`,
    title: o.job.title,
    clientId: o.job.clientId,
    vendorId: o.job.vendorId,
  }));

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href="/vendor-portal"
        className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to requirements
      </Link>
      <PageHeader
        title="New requirement"
        description="Only job title, client and vendor are required — fill in the rest as you learn it."
      />
      <JobForm
        action={saveRequirement}
        {...job}
        values={values}
        openRequirements={openRequirements}
        submitLabel="Save"
        cancelHref="/vendor-portal"
        initialClientId={clientId}
        initialVendorId={vendorId}
        requirement={{
          ...terms,
          // Marketing recruiter defaults to whoever creates it; team lead follows.
          defaults: user
            ? {
                recruiterId: user.id,
                teamLead: terms.recruiterLead[user.id] ?? "",
              }
            : undefined,
        }}
      />
    </div>
  );
}
