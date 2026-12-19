import { redirect } from "next/navigation";

export const metadata = { title: "Jobs" };

/**
 * Phase 4: the Jobs list is the Requirements list. Carry over the filters the
 * Requirements list understands; a sister-company link becomes the "Sister
 * company" source filter (ponytail: no per-company source filter there yet).
 */
export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const one = (k: string) => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const out = new URLSearchParams();
  for (const k of [
    "q",
    "clientId",
    "vendorId",
    "recruiterId",
    "status",
    "discipline",
    "trash",
    "sort",
    "dir",
    "page",
  ]) {
    const v = one(k);
    if (v) out.set(k, v);
  }
  if (one("sisterCompanySourceId")) out.set("sourceType", "SISTER_COMPANY");
  const qs = out.toString();
  redirect(`/vendor-portal${qs ? `?${qs}` : ""}`);
}
