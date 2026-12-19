import { PageHeader } from "@/components/ui/page-header";
import { BenchConsultantForm } from "@/components/bench/bench-consultant-form";
import { createBenchConsultant } from "@/server/actions/bench-consultants";
import { listActiveRecruiterOptions } from "@/server/queries/org";
import { listCandidatesForBench } from "@/server/queries/candidates";
import { listLookupValues } from "@/server/queries/lookups";
import { requireUser } from "@/lib/session";
import { canViewBenchCredentials } from "@/lib/permissions";

export const metadata = { title: "Add to bench" };

export default async function NewBenchConsultantPage() {
  const user = await requireUser();
  const [
    recruiters,
    candidates,
    callTypeOptions,
    payrollTypeOptions,
    projectTypeOptions,
  ] = await Promise.all([
    listActiveRecruiterOptions(),
    listCandidatesForBench(),
    listLookupValues("CALL_TYPE"),
    listLookupValues("PAYROLL_TYPE"),
    listLookupValues("PROJECT_TYPE"),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Add bench consultant"
        description="Add a consultant to the marketing roster."
      />
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <BenchConsultantForm
          action={createBenchConsultant}
          submitLabel="Add consultant"
          recruiters={recruiters}
          candidates={candidates}
          canEditCredentials={canViewBenchCredentials(user)}
          callTypeOptions={callTypeOptions}
          payrollTypeOptions={payrollTypeOptions}
          projectTypeOptions={projectTypeOptions}
        />
      </div>
    </div>
  );
}
