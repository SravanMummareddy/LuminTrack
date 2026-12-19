import { redirect } from "next/navigation";

export const metadata = { title: "New job" };

/** Phase 4: a job is created with its requirement. */
export default function NewJobPage() {
  redirect("/vendor-portal/new");
}
