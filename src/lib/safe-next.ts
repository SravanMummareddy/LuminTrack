/**
 * Post-login return path. Only same-origin relative paths are allowed, so a
 * crafted `/login?next=https://evil.example` (or `//evil`, `/\evil`) can't turn
 * the login page into an open redirect. Anything else falls back to "/".
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/")) return "/";
  if (next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next === "/login" || next.startsWith("/login?") || next.startsWith("/login/"))
    return "/";
  return next;
}
