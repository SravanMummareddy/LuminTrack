import { Info } from "lucide-react";

export function PageHeader({
  title,
  count,
  context,
  description,
  children,
}: {
  title: string;
  count?: number;
  context?: React.ReactNode;
  /** Shown as a hover tooltip on an info icon beside the title — keeps the
   *  context without spending a whole subtitle line. */
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {count !== undefined && (
          <span className="text-sm tabular-nums text-slate-500">({count})</span>
        )}
        {description && (
          <span
            tabIndex={0}
            title={description}
            aria-label={description}
            className="inline-flex shrink-0 cursor-help text-slate-500 transition hover:text-slate-600"
          >
            <Info className="h-4 w-4" />
          </span>
        )}
        {context}
      </div>
      {children && (
        // Wraps (no shrink-0) so a long action row never pushes the page wider
        // than the viewport on phones / half-screen windows (audit LT-05).
        <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}
