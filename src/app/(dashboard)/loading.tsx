import { ListSkeleton } from "@/components/ui/list-skeleton";

// Fallback for every dashboard route without its own loading.tsx (the
// dashboard, Reports, detail pages): an instant skeleton instead of a frozen
// screen while the server component loads (audit LT-24).
export default function Loading() {
  return <ListSkeleton />;
}
