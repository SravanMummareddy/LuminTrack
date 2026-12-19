/**
 * PF-6 cleanup: take people OFF the bench who were put there automatically
 * (before PF-6, saving an Available candidate or submitting anyone created a
 * bench entry). Real bench consultants are kept.
 *
 * "Auto-created" = the bench entry's creation audit row says
 * `added (auto from candidate)`. An entry is only PROPOSED for removal when it
 * is still On bench / Paused / Placed AND nobody has touched it since: no manual bench
 * edit, no bench notes, no marketing details (marketing start date / email /
 * number, rate, notes).
 *
 * Dry run by default — prints the proposed list and changes nothing.
 *   npx tsx prisma/pf6-bench-cleanup.ts                 # dry run
 *   npx tsx prisma/pf6-bench-cleanup.ts --apply         # apply ALL proposed
 *   npx tsx prisma/pf6-bench-cleanup.ts --apply BC-12,BC-40   # apply only these
 * Applying sets marketingStatus INACTIVE ("Off bench") + an audit row. Nothing
 * is deleted; "Add to bench" on the candidate reverses it.
 *
 * Prod: (set -a; . ./.env.neon-prod.bak; set +a; npx tsx prisma/pf6-bench-cleanup.ts)
 */
import "dotenv/config";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set.");
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString }) });

const AUTO_MARK = "(auto from candidate)";

async function main() {
  const apply = process.argv.includes("--apply");
  const only = process.argv
    .slice(2)
    .find((a) => /^BC-\d+/i.test(a))
    ?.split(",")
    .map((s) => Number(s.replace(/^BC-/i, "")));

  const autoCreated = await prisma.activity.findMany({
    where: { action: "BENCH_CONSULTANT_CREATED", description: { endsWith: AUTO_MARK } },
    select: { benchConsultantId: true },
  });
  const ids = [...new Set(autoCreated.map((a) => a.benchConsultantId).filter(Boolean))] as string[];

  const rows = await prisma.benchConsultant.findMany({
    where: { id: { in: ids }, marketingStatus: { in: ["ACTIVE", "PAUSED", "PLACED"] } },
    select: {
      id: true,
      seq: true,
      organizationId: true,
      fullName: true,
      marketingStatus: true,
      createdAt: true,
      createdById: true,
      marketingStartDate: true,
      marketingEmail: true,
      marketingNumber: true,
      leastRateC2C: true,
      notes: true,
      _count: { select: { noteEntries: true } },
      activities: {
        where: { action: "BENCH_CONSULTANT_UPDATED" },
        select: { description: true },
      },
      candidate: { select: { _count: { select: { submissions: true } } } },
    },
    orderBy: { seq: "asc" },
  });

  const touched = (r: (typeof rows)[number]) =>
    !!(r.marketingStartDate || r.marketingEmail || r.marketingNumber || r.leastRateC2C || r.notes) ||
    r._count.noteEntries > 0 ||
    // Manual bench edits ("Bench consultant updated (...)"); lifecycle flips don't count.
    r.activities.some((a) => a.description.startsWith("Bench consultant updated"));

  const proposed = rows.filter((r) => !touched(r));
  const kept = rows.filter(touched);

  console.log(`Auto-created bench entries still live (On bench / Paused / Placed): ${rows.length}`);
  console.log(`Kept (someone worked on them): ${kept.length}`);
  for (const r of kept) console.log(`  keep   BC-${r.seq}  ${r.fullName}`);
  console.log(`Proposed to take off the bench: ${proposed.length}`);
  for (const r of proposed)
    console.log(
      `  remove BC-${r.seq}  ${r.fullName}  (${r.marketingStatus}, added ${r.createdAt.toISOString().slice(0, 10)}, ${r.candidate?._count.submissions ?? 0} submissions)`,
    );

  if (!apply) {
    console.log("\nDry run — nothing changed. Re-run with --apply (optionally a BC-list) to apply.");
    return;
  }

  const targets = only ? proposed.filter((r) => only.includes(r.seq)) : proposed;
  for (const r of targets) {
    await prisma.$transaction([
      prisma.benchConsultant.update({ where: { id: r.id }, data: { marketingStatus: "INACTIVE" } }),
      prisma.activity.create({
        data: {
          organizationId: r.organizationId,
          entityType: "CONSULTANT",
          action: "BENCH_CONSULTANT_UPDATED",
          description: `Removed from bench — was auto-added before PF-6 (marketing status ${r.marketingStatus} → INACTIVE)`,
          oldValue: r.marketingStatus,
          newValue: "INACTIVE",
          performedById: r.createdById,
          benchConsultantId: r.id,
        },
      }),
    ]);
  }
  console.log(`\nApplied: ${targets.length} taken off the bench.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
