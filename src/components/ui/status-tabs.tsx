"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { cn } from "@/lib/cn";

/** One tab: the statuses it selects (`null` = the "All" tab) and its label. */
export type StatusTab = { label: string; statuses: string[] | null };

/**
 * Status tabs with counts above a list — a one-click stand-in for the Status
 * filter. Writes the same comma-separated `param` the Status pill uses, so the
 * two stay in sync; other filters are kept. `counts` are per status under the
 * page's other filters; a tab shows the sum of its statuses.
 */
export function StatusTabs({
  tabs,
  counts,
  basePath,
  param = "status",
  defaultStatuses,
  allValue,
}: {
  tabs: StatusTab[];
  counts: Record<string, number>;
  basePath: string;
  param?: string;
  /** What an absent param means (e.g. ["OPEN"]); empty = all. */
  defaultStatuses?: string[];
  /** Value the "All" tab writes when an absent param isn't "all" (e.g. "__all__"). */
  allValue?: string;
}) {
  const params = useSearchParams();
  const raw = params.get(param);
  const current =
    raw == null ? (defaultStatuses ?? []) : raw === allValue ? [] : raw.split(",").filter(Boolean);
  const key = (xs: string[]) => [...xs].sort().join(",");
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  function href(tab: StatusTab) {
    const next = new URLSearchParams(params.toString());
    next.delete("page");
    if (tab.statuses) {
      const isDefault = defaultStatuses && key(tab.statuses) === key(defaultStatuses);
      if (isDefault) next.delete(param);
      else next.set(param, tab.statuses.join(","));
    } else if (allValue) next.set(param, allValue);
    else next.delete(param);
    const qs = next.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  }

  return (
    <nav aria-label="Status" className="flex gap-5 overflow-x-auto border-b border-slate-200">
      {tabs.map((tab) => {
        const selected = tab.statuses ? key(tab.statuses) === key(current) : current.length === 0;
        const n = tab.statuses
          ? tab.statuses.reduce((a, s) => a + (counts[s] ?? 0), 0)
          : total;
        return (
          <Link
            key={tab.label}
            href={href(tab)}
            aria-current={selected ? "page" : undefined}
            className={cn(
              "-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pb-2 text-sm",
              selected
                ? "border-indigo-600 font-medium text-slate-900"
                : "border-transparent text-slate-500 hover:text-slate-800",
            )}
          >
            {tab.label}
            <span
              className={cn(
                "rounded-full px-1.5 text-xs tabular-nums",
                selected ? "bg-indigo-50 text-indigo-700" : "bg-slate-100 text-slate-500",
              )}
            >
              {n}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
