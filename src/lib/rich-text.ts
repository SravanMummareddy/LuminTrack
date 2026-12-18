import sanitizeHtml from "sanitize-html";

// Job descriptions are stored as HTML from the rich-text editor (phase 2).
// Older JDs are plain text; both must render. Sanitize on every render — the
// HTML is user-supplied (pasted from emails / Word), so this is an XSS boundary.

const ALLOWED = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "s", "h2", "h3", "h4", "ul", "ol", "li", "a", "blockquote"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  transformTags: {
    a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer" }),
  },
};

/** True when the text came from the rich-text editor (starts with a tag). */
export const isHtml = (s: string) => /^\s*<[a-z][\s\S]*>/i.test(s);

export function sanitizeRichText(s: string): string {
  return sanitizeHtml(s, ALLOWED);
}

/** Plain text for places that can't show formatting (textareas, exports). */
export function richTextToPlain(s: string | null | undefined): string {
  if (!s) return "";
  if (!isHtml(s)) return s;
  return sanitizeHtml(
    s.replace(/<\/(p|h[2-4]|li|blockquote)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n").replace(/<li>/gi, "• "),
    { allowedTags: [], allowedAttributes: {} },
  )
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
