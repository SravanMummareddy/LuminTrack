import { isHtml, sanitizeRichText } from "@/lib/rich-text";

/** Read-only job description: sanitized HTML, or legacy plain text as-is. */
export function RichText({ value, className = "" }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className="text-slate-500">—</span>;
  if (!isHtml(value))
    return <div className={`whitespace-pre-wrap ${className}`}>{value}</div>;
  return (
    <div
      className={`rich-text ${className}`}
      // Sanitized above (allow-list of formatting tags only).
      dangerouslySetInnerHTML={{ __html: sanitizeRichText(value) }}
    />
  );
}
