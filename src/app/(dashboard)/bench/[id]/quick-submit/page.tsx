import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { BackLink } from "@/components/ui/back-link";
import { QuickSubmitForm } from "@/components/bench/quick-submit-form";
import { getScopedPrisma, requireUser } from "@/lib/session";
import { canManageRequirements } from "@/lib/permissions";
import { listClients, listVendors } from "@/server/queries/org";
import { formatVendorRequirementDisplayId } from "@/lib/format";

export const metadata = { title: "Quick submit" };

/** PF-5: submit a bench person to a new requirement in one step. */
export default async function QuickSubmitPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await requireUser();
  if (!canManageRequirements(user)) notFound();
  const db = await getScopedPrisma();
  const bench = await db.benchConsultant.findUnique({
    where: { id },
    select: {
      leastRateC2C: true,
      candidate: {
        select: {
          id: true,
          fullName: true,
          deletedAt: true,
          isActive: true,
          resumes: {
            where: { isActive: true },
            orderBy: { createdAt: "desc" },
            select: { id: true, label: true },
          },
        },
      },
    },
  });
  const c = bench?.candidate;
  if (!bench || !c || c.deletedAt || !c.isActive) notFound();

  const [clients, vendors, open] = await Promise.all([
    listClients(),
    listVendors(),
    db.vendorRequirement.findMany({
      where: { job: { deletedAt: null, status: { in: ["OPEN", "ON_HOLD"] } } },
      select: {
        id: true,
        seq: true,
        job: { select: { title: true, clientId: true, vendorId: true } },
      },
    }),
  ]);
  const active = (l: { id: string; name: string; isActive: boolean }[]) =>
    l.filter((o) => o.isActive).map((o) => ({ id: o.id, name: o.name }));

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <BackLink fallbackHref={`/bench/${id}`} label={`Back to ${c.fullName}`} />
      <PageHeader
        title={`Quick submit · ${c.fullName}`}
        description="Creates the requirement and the submission together. Add the JD and other details later from the requirement page."
      />
      <QuickSubmitForm
        candidateId={c.id}
        candidateName={c.fullName}
        leastRateC2C={
          bench.leastRateC2C == null ? null : Number(bench.leastRateC2C)
        }
        clients={active(clients)}
        vendors={active(vendors)}
        resumes={c.resumes}
        openRequirements={open.map((o) => ({
          id: o.id,
          label: `${formatVendorRequirementDisplayId(o)} "${o.job.title}"`,
          title: o.job.title,
          clientId: o.job.clientId,
          vendorId: o.job.vendorId,
        }))}
        todayIso={new Date().toISOString().slice(0, 10)}
        cancelHref={`/bench/${id}`}
      />
    </div>
  );
}
