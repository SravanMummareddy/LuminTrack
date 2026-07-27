/**
 * Backfill: seed the Referrer directory ("Source by" picker on the candidate
 * form) with every active user, so the team's own names are pickable without
 * anyone having to "+ Add new source…" themselves in first.
 *
 *   npx tsx --env-file=.env prisma/backfill-recruiter-referrers.ts            # dry run
 *   npx tsx --env-file=.env prisma/backfill-recruiter-referrers.ts --confirm  # apply
 *
 * Idempotent: skips any user whose name already has a matching Referrer row.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DIRECT_URL / DATABASE_URL is not set. Fill in .env first.");
}
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

async function main() {
  const confirm = process.argv.includes("--confirm");

  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true, fullName: true, email: true },
    orderBy: { fullName: "asc" },
  });
  const existing = await prisma.referrer.findMany({ select: { name: true } });
  const existingNames = new Set(existing.map((r) => r.name.trim().toLowerCase()));

  const missing = users.filter((u) => !existingNames.has(u.fullName.trim().toLowerCase()));

  console.log(
    `${missing.length} of ${users.length} active user(s) missing from the Referrer directory.` +
      (confirm ? "" : " (dry run — pass --confirm to apply)"),
  );
  if (!missing.length) return;

  for (const u of missing) {
    console.log(`  • ${u.fullName}${confirm ? "" : " → would add as a source"}`);
    if (!confirm) continue;
    await prisma.referrer.create({
      data: { name: u.fullName, email: u.email, createdById: u.id, isActive: true },
    });
  }

  console.log(confirm ? `Added ${missing.length} source(s).` : "Dry run complete.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
