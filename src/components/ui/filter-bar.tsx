"use client";

import { useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, ChevronDown, X, Check, SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/cn";
import { DATE_PRESETS } from "@/lib/filters";
import { RangeCalendar, formatRangeLabel } from "@/components/ui/range-calendar";
import { ListTools } from "./list-layout";
import { useDismiss } from "@/components/ui/use-dismiss";

export type FilterOption = { value: string; label: string };

/**
 * A declarative filter definition. The shared {@link FilterBar} renders each as
 * a pill that opens a small popover; choosing a value navigates immediately
 * (auto-apply). `primary` filters always show as pills; the rest tuck behind a
 * "More" toggle until expanded (or until they're active, when they surface as a
 * pill so the active state is always visible).
 */
export type FilterDef =
  | {
      kind: "select";
      param: string;
      label: string;
      options: FilterOption[];
      /** Effective value when the param is absent (e.g. "ACTIVE"). Default "". */
      defaultValue?: string;
      /** Adds a search box to the popover (for long option lists). */
      searchable?: boolean;
      /** The page also shows this filter as tabs (each an option set). While the
       *  value equals a tab, the pill stays under "More filters" so it doesn't
       *  repeat the selected tab; any other value surfaces as a pill. */
      tabs?: string[][];
      /** Multiple values, encoded as a comma-separated param. */
      multi?: boolean;
      /** Multi only: the values shown *checked* when the param is absent (a
       *  visible default subset, e.g. bench "On bench + Paused"). Unchecking to
       *  empty then writes an explicit "show all" sentinel — so the default is
       *  never a hidden magic state and clearing the pill returns to it. */
      defaultValues?: string[];
      /** Label for the "reset to default" action in the popover (e.g.
       *  "Being marketed"). Only used with `defaultValues`. */
      defaultValuesLabel?: string;
      /** Other params to reset whenever this filter changes (pick or clear).
       *  E.g. the "User type" filter clears the dependent "User" selection so a
       *  stale person-filter doesn't survive a type change. */
      clearsParams?: string[];
      primary?: boolean;
    }
  | {
      kind: "text";
      param: string;
      label: string;
      placeholder?: string;
      primary?: boolean;
    }
  | {
      kind: "number";
      param: string;
      label: string;
      placeholder?: string;
      /** Appended to the value in the pill / chip (e.g. "yrs"). */
      suffix?: string;
      primary?: boolean;
    }
  | {
      kind: "date";
      /** Pill label, e.g. "Date added". Uses preset/from/to params. */
      label: string;
      primary?: boolean;
    }
  | {
      kind: "toggle";
      param: string;
      label: string;
      primary?: boolean;
    };

export type SearchConfig = { param: string; placeholder?: string };

/** Cap for unsearched long lists — show the top N, then "type to narrow". */
const TOP_N = 8;

const pillBase =
  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition whitespace-nowrap";
const pillIdle = "border-slate-300 bg-white text-slate-600 hover:bg-slate-50";
const pillActive =
  "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100";
const popoverCls =
  "absolute left-0 top-full z-40 mt-1.5 min-w-52 max-w-[calc(100vw-1rem)] rounded-lg border border-slate-200 bg-white p-1.5 text-sm shadow-lg";

function csv(value: string | null): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}

/** Sentinel written to a multi param when the user clears a filter that has a
 *  `defaultValues` subset — means "show all", distinct from an absent param
 *  (which means "use the default subset"). */
const ALL_SENTINEL = "__all__";

/** The effective checked set for a multi select: explicit "all" → empty; an
 *  explicit CSV → those; absent → the filter's `defaultValues` (empty if none). */
function multiSelected(
  def: { param: string; defaultValues?: string[] },
  params: URLSearchParams,
): Set<string> {
  const raw = params.get(def.param);
  if (raw === ALL_SENTINEL) return new Set();
  if (raw != null) return new Set(csv(raw));
  return new Set(def.defaultValues ?? []);
}

/** `{param: null}` for each dependent param a filter clears when it changes. */
function clearsUpdates(params?: string[]): Record<string, null> {
  return Object.fromEntries((params ?? []).map((p) => [p, null]));
}

export function FilterBar({
  basePath,
  search,
  filters,
  viewsKey,
}: {
  basePath: string;
  search?: SearchConfig;
  filters: FilterDef[];
  /** When set, renders a "Views" control that saves the current filter+sort
   *  combo under this localStorage key. Omit to hide saved views. */
  viewsKey?: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const rootRef = useRef<HTMLDivElement>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [term, setTerm] = useState("");
  const [showMore, setShowMore] = useState(false);
  // Filter changes re-render the server page in place (no loading.tsx), so
  // without this the old results sit unchanged for up to a second (LT-24).
  const [pending, startTransition] = useTransition();
  const go = (href: string) => startTransition(() => router.push(href));

  useDismiss(
    openKey !== null,
    () => rootRef.current?.querySelector<HTMLElement>(`[data-pop="${openKey}"]`),
    () => setOpenKey(null),
  );

  // A wrapped pill can land at the right edge. Keep its panel on screen,
  // including when the date picker expands from presets to a calendar.
  useLayoutEffect(() => {
    if (!openKey) return;
    const bar = rootRef.current;
    const trigger = bar?.querySelector<HTMLElement>(`[data-pop="${openKey}"]`);
    const panel = trigger?.querySelector<HTMLElement>(":scope > div");
    if (!bar || !trigger || !panel) return;
    const align = () => {
      if (getComputedStyle(panel).position === "fixed") {
        panel.style.removeProperty("left");
        return;
      }
      // Autofocus can already have scrolled the document sideways on mount.
      const left = trigger.getBoundingClientRect().left + window.scrollX;
      const limit = document.documentElement.clientWidth - panel.offsetWidth - 8;
      panel.style.left = `${Math.max(8, Math.min(left, limit)) - left}px`;
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(panel);
    observer.observe(bar);
    window.addEventListener("resize", align);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", align);
    };
  }, [openKey]);

  function navigate(
    updates: Record<string, string | null>,
    opts?: { keepOpen?: boolean },
  ) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    next.delete("page");
    const qs = next.toString();
    go(qs ? `${basePath}?${qs}` : basePath);
    if (!opts?.keepOpen) setOpenKey(null);
  }

  const keyOf = (def: FilterDef, i: number) =>
    def.kind === "date" ? `date-${i}` : def.param;

  function isActive(def: FilterDef): boolean {
    if (def.kind === "date") {
      const p = params.get("preset");
      return Boolean(p && p !== "all");
    }
    if (def.kind === "select") {
      if (def.multi) {
        const raw = params.get(def.param);
        // Explicit "show all" is the un-filtered state; absent falls back to a
        // default subset (active if one is configured).
        if (raw === ALL_SENTINEL) return false;
        if (raw != null) return csv(raw).length > 0;
        return (def.defaultValues?.length ?? 0) > 0;
      }
      const v = params.get(def.param) ?? def.defaultValue ?? "";
      return v !== (def.defaultValue ?? "");
    }
    return Boolean(params.get(def.param));
  }

  function valueLabel(def: FilterDef): string {
    if (def.kind === "date") {
      const p = params.get("preset");
      if (p === "custom") {
        const label = formatRangeLabel(
          params.get("from") ?? undefined,
          params.get("to") ?? undefined,
        );
        // Fall back to "Custom" only if neither endpoint is set yet.
        return label === "Pick a start and end date" ? "Custom" : label;
      }
      return DATE_PRESETS.find((d) => d.value === p)?.label ?? "";
    }
    if (def.kind === "select") {
      if (def.multi) {
        const vals = [...multiSelected(def, params)];
        if (vals.length === 1)
          return def.options.find((o) => o.value === vals[0])?.label ?? "1 selected";
        return `${vals.length} selected`;
      }
      const v = params.get(def.param) ?? def.defaultValue ?? "";
      return def.options.find((o) => o.value === v)?.label ?? "";
    }
    if (def.kind === "number")
      return `${params.get(def.param) ?? ""}${def.suffix ? ` ${def.suffix}` : ""}`;
    return params.get(def.param) ?? "";
  }

  function clear(def: FilterDef) {
    if (def.kind === "date") navigate({ preset: null, from: null, to: null });
    else {
      const extra =
        def.kind === "select" ? clearsUpdates(def.clearsParams) : {};
      navigate({ [def.param]: null, ...extra });
    }
  }

  const active = filters.map(isActive);

  function renderPill(def: FilterDef, i: number) {
    const key = keyOf(def, i);
    const on = active[i];

    if (def.kind === "toggle") {
      // On/off filters read as checkboxes, not dropdown pills.
      return (
        <button
          key={key}
          type="button"
          role="checkbox"
          aria-checked={on}
          onClick={() => navigate({ [def.param]: on ? null : "1" })}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <span
            className={cn(
              "flex h-3.5 w-3.5 items-center justify-center rounded border",
              on ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-400 bg-white",
            )}
          >
            {on && <Check className="h-3 w-3" strokeWidth={3} />}
          </span>
          {def.label}
        </button>
      );
    }

    const isOpen = openKey === key;
    return (
      <div key={key} data-pop={key} className="relative">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          onClick={() => setOpenKey(isOpen ? null : key)}
          className={cn(pillBase, on ? pillActive : pillIdle)}
        >
          {on ? `${def.label}: ${valueLabel(def)}` : def.label}
          {on ? (
            <X
              className="h-3.5 w-3.5"
              role="button"
              aria-label={`Clear ${def.label}`}
              onClick={(e) => {
                e.stopPropagation();
                clear(def);
              }}
            />
          ) : (
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform", isOpen && "rotate-180")}
            />
          )}
        </button>
        {isOpen && (
          <PopoverBody def={def} params={params} navigate={navigate} onClose={() => setOpenKey(null)} />
        )}
      </div>
    );
  }

  // Date filters lead, then the rest in definition order. Non-primary pills
  // tuck behind "More filters" unless they're active (so active state always
  // shows). Toggles render last, as checkboxes.
  const order = filters
    .map((_, i) => i)
    .sort((a, b) => Number(filters[b].kind === "date") - Number(filters[a].kind === "date"));
  // A multi filter sitting on its default subset (param absent) isn't a user
  // choice — e.g. Requirements' "Open", which the status tabs already show.
  const surfaced = (i: number) => {
    const d = filters[i];
    if (d.kind === "select" && d.tabs) {
      const cur = [...multiSelected(d, params)].sort().join(",");
      if (d.tabs.some((t) => [...t].sort().join(",") === cur)) return false;
    }
    const atDefault = d.kind === "select" && d.multi && params.get(d.param) == null;
    return active[i] && !atDefault;
  };
  const shown = (i: number) => Boolean(filters[i].primary) || surfaced(i) || showMore;
  const hiddenCount = filters.filter(
    (d, i) => d.kind !== "toggle" && !d.primary && !surfaced(i),
  ).length;

  const searchChips = search ? csv(params.get(search.param)) : [];
  // "Clear all" only when the user chose something (not a default or a tab).
  const anyActive =
    filters.some((_, i) => surfaced(i)) || Boolean(search && params.get(search.param));

  function addTerm() {
    if (!search) return;
    const t = term.trim();
    if (!t) return;
    const next = [...new Set([...searchChips, t])];
    navigate({ [search.param]: next.join(",") });
    setTerm("");
  }

  function removeTerm(t: string) {
    if (!search) return;
    navigate({ [search.param]: searchChips.filter((x) => x !== t).join(",") || null });
  }

  return (
    <div
      ref={rootRef}
      aria-busy={pending}
      className="relative flex flex-wrap items-center gap-2"
    >
      {pending && (
        <span
          role="status"
          className="pointer-events-none absolute inset-x-0 -bottom-2 h-0.5 overflow-hidden rounded bg-indigo-100"
        >
          <span className="sr-only">Updating results…</span>
          <span className="block h-full w-1/3 animate-[filter-progress_1s_ease-in-out_infinite] bg-indigo-500 motion-reduce:w-full motion-reduce:animate-none" />
        </span>
      )}
      {search && (
        <div className="relative w-full sm:max-w-72 sm:flex-[1_1_12rem]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            aria-label={search.placeholder ?? "Search"}
            value={term}
            placeholder={search.placeholder ?? "Search…"}
            suppressHydrationWarning
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTerm();
              }
            }}
            className="w-full rounded-full border border-slate-300 bg-slate-50 py-1.5 pl-9 pr-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
          />
        </div>
      )}

      {searchChips.map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => removeTerm(t)}
          className={cn(pillBase, pillActive)}
        >
          <Search className="h-3.5 w-3.5" />
          {t}
          <X className="h-3.5 w-3.5" />
        </button>
      ))}

      {order.filter((i) => filters[i].kind !== "toggle" && shown(i)).map((i) => renderPill(filters[i], i))}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowMore((v) => !v)}
          aria-expanded={showMore}
          className={cn(pillBase, pillIdle)}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          {showMore ? "Fewer filters" : `More filters`}
        </button>
      )}


      {anyActive && (
        <button
          type="button"
          onClick={() => go(basePath)}
          className="px-1.5 py-1 text-sm text-slate-500 hover:text-slate-600"
        >
          Clear all
        </button>
      )}

      {order.filter((i) => filters[i].kind === "toggle").map((i) => renderPill(filters[i], i))}
      {viewsKey && <ListTools viewsKey={viewsKey} basePath={basePath} />}
    </div>
  );
}

type Navigate = (
  updates: Record<string, string | null>,
  opts?: { keepOpen?: boolean },
) => void;

function PopoverBody({
  def,
  params,
  navigate,
  onClose,
}: {
  def: Extract<FilterDef, { kind: "select" | "text" | "number" | "date" }>;
  params: URLSearchParams;
  navigate: Navigate;
  onClose: () => void;
}) {
  if (def.kind === "select")
    return <SelectPopover def={def} params={params} navigate={navigate} />;
  if (def.kind === "date") return <DatePopover params={params} navigate={navigate} />;
  return <TextPopover def={def} params={params} navigate={navigate} onClose={onClose} />;
}

function SelectPopover({
  def,
  params,
  navigate,
}: {
  def: Extract<FilterDef, { kind: "select" }>;
  params: URLSearchParams;
  navigate: Navigate;
}) {
  const [q, setQ] = useState("");
  const selected = useMemo(() => {
    if (def.multi) return multiSelected(def, params);
    return new Set([params.get(def.param) ?? def.defaultValue ?? ""]);
  }, [def, params]);

  // For multi, the empty "All …" option is meaningless (no selection = all).
  const base = def.multi ? def.options.filter((o) => o.value !== "") : def.options;

  const { rows, hidden } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle) {
      return { rows: base.filter((o) => o.label.toLowerCase().includes(needle)), hidden: 0 };
    }
    if (def.searchable && base.length > TOP_N) {
      const sel = base.filter((o) => selected.has(o.value));
      const rest = base.filter((o) => !selected.has(o.value));
      const merged = [...sel, ...rest].slice(0, Math.max(TOP_N, sel.length));
      return { rows: merged, hidden: base.length - merged.length };
    }
    return { rows: base, hidden: 0 };
  }, [base, def.searchable, q, selected]);

  const extra = clearsUpdates(def.clearsParams);

  function pick(value: string) {
    if (def.multi) {
      const set = new Set(multiSelected(def, params));
      if (set.has(value)) set.delete(value);
      else set.add(value);
      // Empty with a configured default → explicit "show all" sentinel, so
      // clearing doesn't silently snap back to the default subset.
      const next =
        set.size === 0
          ? def.defaultValues?.length
            ? ALL_SENTINEL
            : null
          : [...set].join(",");
      navigate({ [def.param]: next, ...extra }, { keepOpen: true });
    } else {
      navigate({
        [def.param]: value === (def.defaultValue ?? "") ? null : value,
        ...extra,
      });
    }
  }

  return (
    <div className={cn(popoverCls, "w-72")}>
      {def.searchable && (
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${def.label.toLowerCase()}…`}
          className="mb-1 w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
        />
      )}
      <div className="max-h-64 overflow-auto">
        {rows.map((o) => {
          const sel = selected.has(o.value);
          return (
            <button
              key={o.value || "__all"}
              type="button"
              title={o.label}
              onClick={() => pick(o.value)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
                sel ? "bg-indigo-50 text-indigo-700" : "text-slate-700 hover:bg-slate-50",
              )}
            >
              {def.multi ? (
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                    sel ? "border-indigo-500 bg-indigo-500 text-white" : "border-slate-300",
                  )}
                >
                  {sel && <Check className="h-3 w-3" />}
                </span>
              ) : sel ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <span className="w-3.5 shrink-0" />
              )}
              <span className="truncate">{o.label}</span>
            </button>
          );
        })}
        {hidden > 0 && (
          <p className="px-2.5 pt-1 text-[11px] text-slate-500">
            +{hidden} more — type to narrow
          </p>
        )}
        {rows.length === 0 && (
          <p className="px-2.5 py-2 text-xs text-slate-500">No matches.</p>
        )}
      </div>
      {def.multi && def.defaultValues?.length ? (
        <div className="mt-1 flex items-center justify-between border-t border-slate-100 pt-1">
          <button
            type="button"
            onClick={() =>
              navigate({ [def.param]: null, ...extra }, { keepOpen: true })
            }
            className="rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-indigo-600 hover:bg-slate-50"
          >
            ↺ {def.defaultValuesLabel ?? "Reset"}
          </button>
          <button
            type="button"
            onClick={() =>
              navigate({ [def.param]: ALL_SENTINEL, ...extra }, { keepOpen: true })
            }
            className="rounded-md px-2.5 py-1.5 text-left text-xs text-slate-500 hover:bg-slate-50"
          >
            Show all
          </button>
        </div>
      ) : def.multi && selected.size > 0 ? (
        <button
          type="button"
          onClick={() =>
            navigate({ [def.param]: null, ...extra }, { keepOpen: true })
          }
          className="mt-1 w-full rounded-md px-2.5 py-1.5 text-left text-xs text-slate-500 hover:bg-slate-50"
        >
          Clear selection
        </button>
      ) : null}
    </div>
  );
}

function DatePopover({
  params,
  navigate,
}: {
  params: URLSearchParams;
  navigate: Navigate;
}) {
  const current = params.get("preset") ?? "all";
  const [custom, setCustom] = useState(current === "custom");
  const [from, setFrom] = useState(params.get("from") ?? "");
  const [to, setTo] = useState(params.get("to") ?? "");

  // While the custom calendar is open, highlight "Custom range" rather than the
  // still-applied preset (which only changes once the user hits Apply).
  const presets = (
    <div className={cn("flex flex-col gap-0.5", custom && "w-36 shrink-0 max-sm:w-full")}>
      {DATE_PRESETS.map((p) => {
        const sel = custom ? p.value === "custom" : current === p.value;
        return (
          <button
            key={p.value}
            type="button"
            onClick={() => {
              if (p.value === "custom") setCustom(true);
              else navigate({ preset: p.value === "all" ? null : p.value, from: null, to: null });
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
              sel ? "bg-indigo-50 text-indigo-700" : "text-slate-700 hover:bg-slate-50",
            )}
          >
            {sel ? <Check className="h-3.5 w-3.5" /> : <span className="w-3.5" />}
            {p.label}
          </button>
        );
      })}
    </div>
  );

  if (!custom) {
    return <div className={popoverCls}>{presets}</div>;
  }

  // Custom: presets become a left rail, the calendar sits to their right.
  return (
    // Narrow screens: a full-width panel with the calendar under the presets, so
    // the calendar is never cut off by the right edge.
    <div
      className={cn(
        popoverCls,
        "flex gap-2 p-2 max-sm:fixed max-sm:inset-x-2 max-sm:top-20 max-sm:max-h-[80vh] max-sm:flex-col max-sm:overflow-y-auto",
      )}
    >
      {presets}
      <div className="space-y-2 border-l border-slate-100 pl-2 max-sm:border-l-0 max-sm:border-t max-sm:pl-0 max-sm:pt-2">
        <RangeCalendar
          from={from || undefined}
          to={to || undefined}
          onChange={(f, t) => {
            setFrom(f ?? "");
            setTo(t ?? "");
          }}
        />
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-xs text-slate-500">
            {formatRangeLabel(from || undefined, to || undefined)}
          </span>
          <button
            type="button"
            disabled={!from && !to}
            onClick={() =>
              navigate({ preset: "custom", from: from || null, to: to || null })
            }
            className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}

function TextPopover({
  def,
  params,
  navigate,
  onClose,
}: {
  def: Extract<FilterDef, { kind: "text" | "number" }>;
  params: URLSearchParams;
  navigate: Navigate;
  onClose: () => void;
}) {
  const [value, setValue] = useState(params.get(def.param) ?? "");
  const apply = () => navigate({ [def.param]: value.trim() || null });

  return (
    <div className={popoverCls}>
      <input
        autoFocus
        type={def.kind === "number" ? "number" : "text"}
        min={def.kind === "number" ? 0 : undefined}
        step={def.kind === "number" ? "0.1" : undefined}
        value={value}
        placeholder={def.placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            apply();
          } else if (e.key === "Escape") onClose();
        }}
        className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
      />
      <button
        type="button"
        onClick={apply}
        className="mt-1.5 w-full rounded-md bg-indigo-600 px-2 py-1.5 text-sm font-medium text-white"
      >
        Apply
      </button>
    </div>
  );
}
