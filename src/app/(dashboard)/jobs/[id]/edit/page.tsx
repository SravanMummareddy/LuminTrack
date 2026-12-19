import { notFound, redirect } from "next/navigation";
import { requirementIdForJob } from "@/server/queries/requirements";
import { PageHeader } from "@/components/ui/page-header";
import { JobForm } from "@/components/jobs/job-form";
import { updateJob } from "@/server/actions/jobs";
import { getJobForEdit, toJobFormValues } from "@/server/queries/jobs";
import { getCurrentUser } from "@/lib/session";
import { canEditJobRatesAndAssignment } from "@/lib/permissions";
import {
  listClients,
  listVendors,
  listSisterCompanies,
  listReferrers,
} from "@/server/queries/org";
import { listLookupValues } from "@/server/queries/lookups";

export const metadata = { title: "Edit job" };

export default async function EditJobPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const reqId = await requirementIdForJob(id);
  if (reqId) redirect(`/vendor-portal/${reqId}/edit`);
  const [job, clients, vendors, sources, referrers, jobBoards, user] =
    await Promise.all([
      getJobForEdit(id),
      listClients(),
      listVendors(),
      listSisterCompanies(),
      listReferrers(),
      listLookupValues("JOB_BOARD"),
      getCurrentUser(),
    ]);
  if (!job) notFound();
  const canRates = canEditJobRatesAndAssignment(user);

  const values = toJobFormValues(job);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Edit job" description={job.title} />
      <JobForm
        action={updateJob}
        clients={clients}
        vendors={vendors}
        sources={sources}
        referrers={referrers}
        jobBoards={jobBoards}
        values={values}
        todayIso={new Date().toISOString().slice(0, 10)}
        submitLabel="Save changes"
        canManageRatesAndAssignment={canRates}
      />
    </div>
  );
}
