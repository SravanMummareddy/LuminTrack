import { Children } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Below `md` the table collapses into a stacked card list: the header row is
 * hidden and every `<Td>` shows its `label` inline. At `md+` it renders as a
 * normal table. Pages keep their existing `<thead>/<tbody>/<tr>` markup — the
 * responsive switch is driven entirely by descendant variants here.
 */
// CSS scroll-shadow trick (Lea Verou): two white masks attached to the
// scrolled content (so they slide with it) hide a pair of inner shadows
// pinned to the viewport. When content extends past the right (or left)
// edge, the mask slides out of the way and the shadow becomes visible —
// no JS, indicates scrollability only when there actually is overflow.
const scrollShadowStyle: React.CSSProperties = {
  background: [
    "linear-gradient(to right, #fff 30%, rgba(255,255,255,0))",
    "linear-gradient(to right, rgba(255,255,255,0), #fff 70%) 100% 0",
    "radial-gradient(farthest-side at left, rgba(15,23,42,0.14), rgba(15,23,42,0))",
    "radial-gradient(farthest-side at right, rgba(15,23,42,0.14), rgba(15,23,42,0)) 100% 0",
  ].join(","),
  backgroundRepeat: "no-repeat",
  backgroundColor: "#fff",
  backgroundSize: "40px 100%, 40px 100%, 14px 100%, 14px 100%",
  backgroundAttachment: "local, local, scroll, scroll",
};

// Desktop: long lists scroll inside the card so the column headers stay in
// view (audit LT-13: 25-100 rows lost their headers). Short tables are
// unaffected — the cap only bites past ~a screenful. `isolate` keeps the
// header's z-index inside the card, so it can't cover an open dropdown above.
export const stickyHead =
  "isolate md:max-h-[calc(100dvh-9rem)] md:overflow-y-auto [&_thead_th]:md:sticky [&_thead_th]:md:top-0 [&_thead_th]:md:z-30 [&_thead_th]:md:bg-slate-50 [&_thead_th]:md:shadow-[inset_0_-1px_0_#e2e8f0]";

export function Table({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      style={scrollShadowStyle}
      className={cn("overflow-x-auto rounded-lg border border-slate-200", stickyHead)}
    >
      <table
        className={cn(
          "block w-full text-sm md:table",
          "[&_thead]:hidden md:[&_thead]:table-header-group",
          "[&_tbody]:block md:[&_tbody]:table-row-group",
          // Mobile card = flex column so the title cell can lead (order-first).
          "[&_tbody_tr]:flex [&_tbody_tr]:flex-col md:[&_tbody_tr]:table-row",
          // Each mobile card is a positioning context for the stretched card
          // link, with a right gutter that keeps content clear of the chevron.
          "[&_tbody_tr]:relative [&_tbody_tr]:pr-8 md:[&_tbody_tr]:static md:[&_tbody_tr]:pr-0",
          className,
        )}
      >
        {Children.toArray(children)}
      </table>
    </div>
  );
}

/**
 * Apply to the title cell's `<Link>` so the whole mobile card is tappable: the
 * `::before` pseudo-element covers the relative `<tr>`. Removed at `md+`, so the
 * desktop table is unaffected.
 *
 * Any other interactive descendant inside the same `<tr>` (e.g. a secondary
 * `<Link>` in another cell) needs `cardLinkRaise` so it sits above the
 * `::before` overlay on mobile — otherwise the row-tap eats the click and
 * routes the user to the title link.
 */
export const cardLink =
  "before:absolute before:inset-0 before:z-10 before:content-[''] md:before:content-none";

/** Requirement titles: size to the text up to a cap, then wrap to two lines, so
 *  one long title can't stretch the column. `w-max` stops the table squeezing
 *  short titles onto two lines. Pair with a `title` attribute for the overflow. */
export const titleClamp =
  "md:line-clamp-2 md:w-max md:max-w-[20rem] md:whitespace-normal";

/** Pins a row's action cell to the right edge on desktop, so its buttons stay in
 *  view when a wide table scrolls sideways. Use on both the `<Th>` and `<Td>`. */
export const pinnedActions =
  "md:sticky md:right-0 md:bg-white md:text-right md:shadow-[inset_1px_0_0_#e2e8f0] [tr:hover>&]:md:bg-slate-50";

/** Add to a secondary interactive child inside a `cardLink` row to keep it
 *  clickable on mobile. Pairs with the `cardLink` overlay above. */
export const cardLinkRaise = "relative z-20";

export function Th({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <th
      className={cn(
        "whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  label,
  heading,
  secondary,
  className,
}: {
  children?: React.ReactNode;
  /** Column name shown beside the value when the table is collapsed on mobile. */
  label?: string;
  /** The card's title cell on mobile — rendered prominently with a tap chevron. */
  heading?: boolean;
  /** Non-essential cell — hidden on mobile, still shown in the desktop table. */
  secondary?: boolean;
  className?: string;
}) {
  if (heading) {
    return (
      <td
        className={cn(
          "block px-3 py-2 pr-8 text-[15px] text-slate-700 max-md:order-first",
          "md:table-cell md:whitespace-nowrap md:px-4 md:py-3 md:align-middle md:text-sm",
          className,
        )}
      >
        {children}
        <ChevronRight
          aria-hidden
          className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 md:hidden"
        />
      </td>
    );
  }

  if (secondary) {
    return (
      <td
        className={cn(
          "hidden whitespace-nowrap px-4 py-3 align-middle text-slate-700 md:table-cell",
          className,
        )}
      >
        {children}
      </td>
    );
  }

  return (
    <td
      className={cn(
        "flex gap-3 px-3 py-1.5 text-slate-700 max-md:text-left md:table-cell md:whitespace-nowrap md:px-4 md:py-3 md:align-middle",
        className,
      )}
    >
      {label && (
        <span className="w-28 shrink-0 text-left text-xs font-medium uppercase tracking-wide text-slate-500 md:hidden">
          {label}
        </span>
      )}
      <span className="min-w-0 flex-1 md:contents">{children}</span>
    </td>
  );
}
