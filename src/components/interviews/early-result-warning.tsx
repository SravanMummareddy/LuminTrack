import { formatDateInZone, formatTimeInZone } from "@/lib/format";

/** Shown when a result is being logged before the interview's own time. */
export function EarlyResultWarning({
  at,
  tz,
}: {
  at: Date | string;
  tz: string | null;
}) {
  return (
    <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      This interview is booked for {formatDateInZone(at, tz)}, {formatTimeInZone(at, tz)}{" "}
      and hasn&apos;t happened yet.
    </p>
  );
}
