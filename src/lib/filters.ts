import { startOfDay, endOfDay, subDays } from "date-fns";

export type DatePreset = "all" | "day" | "week" | "month" | "year" | "custom";

export const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "day", label: "Today" },
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "Last 30 days" },
  { value: "year", label: "Last 12 months" },
  { value: "custom", label: "Custom range" },
];

/** A Prisma-compatible date filter ({} means no bounds). */
export type DateRange = { gte?: Date; lte?: Date };

function parseDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Turns URL search params into a date range usable in a Prisma `where` clause.
 * Presets are rolling windows ending now; "custom" uses explicit from/to.
 */
export function parseDateRange(params: {
  preset?: string;
  from?: string;
  to?: string;
}): DateRange {
  const now = new Date();

  switch (params.preset) {
    case "day":
      return { gte: startOfDay(now), lte: endOfDay(now) };
    case "week":
      return { gte: startOfDay(subDays(now, 6)), lte: endOfDay(now) };
    case "month":
      return { gte: startOfDay(subDays(now, 29)), lte: endOfDay(now) };
    case "year":
      return { gte: startOfDay(subDays(now, 364)), lte: endOfDay(now) };
    case "custom": {
      const range: DateRange = {};
      const from = parseDate(params.from);
      const to = parseDate(params.to);
      // A reversed range (from after to) is almost always a slip: swap it
      // rather than silently returning nothing (audit QA-06).
      const [lo, hi] = from && to && from > to ? [to, from] : [from, to];
      if (lo) range.gte = startOfDay(lo);
      if (hi) range.lte = endOfDay(hi);
      return range;
    }
    default:
      return {};
  }
}

// ─── Pagination & sorting ────────────────────────────────────────────────────

/** Default rows per page on list views (was 10: paging every 10 rows was the
 *  top density complaint in the 2026-12 UI audit, LT-13). Users can pick any of
 *  PAGE_SIZE_OPTIONS; the choice is remembered in the PAGE_SIZE_COOKIE cookie
 *  and read on the server by `listPageSize()`. */
export const PAGE_SIZE = 25;
export const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
export const PAGE_SIZE_COOKIE = "lt_page_size";
/** Validates a stored/typed page size, falling back to the default. */
export function parsePageSize(v: unknown): number {
  const n = Number(v);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(n) ? n : PAGE_SIZE;
}
/** Rows per page in sub-tables on detail pages (candidate/job/recruiter).
 *  Smaller than `PAGE_SIZE` so a long list doesn't dominate the page. */
export const SUB_PAGE_SIZE = 10;

export type SortDir = "asc" | "desc";

/** A validated column-sort selection for a list query. */
export type SortState = { key: string; dir: SortDir };

/** A page of list rows plus the total row count and the clamped page number. */
export type Paginated<T> = { rows: T[]; total: number; page: number };

/**
 * Parses a multi-select param (comma-separated, e.g. `?clientId=a,b,c`) into a
 * de-duplicated string array, or `undefined` when empty. Tolerates a repeated
 * param too (takes the first occurrence).
 */
export function parseList(
  value: string | string[] | undefined,
): string[] | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  if (!single) return undefined;
  const parts = [...new Set(single.split(",").map((s) => s.trim()).filter(Boolean))];
  return parts.length ? parts : undefined;
}

/**
 * Narrows a parsed multi-select list (`parseList` output) to only the values
 * that belong to a known enum, dropping anything unrecognised. Shared by the
 * list pages so status/discipline/etc. filters coerce the same way everywhere
 * (an unknown `?status=GARBAGE` yields `[]` = no filter, not a crash).
 */
export function parseEnumList<T extends string>(
  values: string[] | undefined,
  allowed: readonly T[],
): T[] {
  const set = new Set<string>(allowed);
  return (values ?? []).filter((v): v is T => set.has(v));
}

/**
 * Splits the search param into individual terms (comma-separated, e.g.
 * `?q=engineer,cisco`). Each term narrows the results further (AND), so the
 * list queries match rows that contain *every* term across their searched
 * fields. Returns `[]` when there's no search.
 */
export function searchTerms(q?: string): string[] {
  return q
    ? [...new Set(q.split(",").map((s) => s.trim()).filter(Boolean))]
    : [];
}

/** The number in a typed display ID: "SUB-042", "sub 42" or bare "42" → [42].
 *  Another prefix, or a number past Postgres Int (Prisma throws) → []. */
export function displaySeqs(term: string, prefix: string): number[] {
  const m = /^([a-z]+)?[-\s]*(\d+)$/i.exec(term.trim());
  if (!m || (m[1] && m[1].toLowerCase() !== prefix)) return [];
  const seq = Number(m[2]);
  return seq <= 2_147_483_647 ? [seq] : [];
}

/** Parses a `?page=` value into a 1-based page number (defaults to 1). */
export function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * Validates `?sort=` / `?dir=` against the columns a list supports. Falls back
 * to the page's default sort when the params are missing or unrecognised.
 */
export function parseSort(
  sortValue: string | undefined,
  dirValue: string | undefined,
  allowedKeys: readonly string[],
  fallback: SortState,
): SortState {
  if (!sortValue || !allowedKeys.includes(sortValue)) return fallback;
  return { key: sortValue, dir: dirValue === "asc" ? "asc" : "desc" };
}
