import { ListLayout } from "@/components/ui/list-layout";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatusTabs } from "@/components/ui/status-tabs";
import { DealsTable } from "@/components/placements/deals-table";
import { PlacementsTable } from "@/components/placements/placements-table";
import {
  countPlacementViews,
  listDeals,
  listPlacements,
  PLACEMENT_SORT_KEYS,
  PLACEMENT_DEFAULT_SORT,
  type PlacementListFilters,
} from "@/server/queries/placements";
import { listClients, listUsers } from "@/server/queries/org";
import { PlacementsFilters } from "@/components/placements/placements-filters";
import { parseSort, parsePage, parseDateRange, parseList } from "@/lib/filters";
import { requireUser } from "@/lib/session";
import { isManagerTier, canViewFinancials } from "@/lib/permissions";
import { listPageSize } from "@/server/page-size";

export const metadata = { title: "Placements" };

function clean(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  const trimmed = single?.trim();
  return trimmed ? trimmed : undefined;
}

const VIEWS = {
  active: {
    label: "Active",
    empty: "Nobody is working a placement that matches. Placements appear here once someone marked Joined reaches their start date.",
  },
  starting: {
    label: "Starting soon",
    empty: "Nobody is waiting to start. Accepted offers and future start dates show up here.",
  },
  backed_out: {
    label: "Backed out",
    empty: "No backouts. Deals that fall through before the start date show up here.",
  },
  ended: {
    label: "Ended",
    empty: "No ended placements match these filters.",
  },
} as const;
type View = keyof typeof VIEWS;

/** `?view=` picks the tab. Older links and saved views still carry `?status=`. */
function parseView(view: string | undefined, status: string | undefined): View {
  if (view && view in VIEWS) return view as View;
  return status === "ENDED" || status === "TERMINATED" ? "ended" : "active";
}

export default async function PlacementsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const PAGE_SIZE = await listPageSize();
  const user = await requireUser();
  const sp = await searchParams;
  const view = parseView(clean(sp.view), clean(sp.status));
  const current = {
    q: clean(sp.q),
    clientId: parseList(sp.clientId),
    recruiterId: parseList(sp.recruiterId),
    preset: clean(sp.preset),
    from: clean(sp.from),
    to: clean(sp.to),
  };

  const sort = parseSort(
    clean(sp.sort),
    clean(sp.dir),
    PLACEMENT_SORT_KEYS,
    PLACEMENT_DEFAULT_SORT,
  );

  const filters: PlacementListFilters = {
    q: current.q,
    clientId: current.clientId,
    recruiterId: current.recruiterId,
    startedRange: parseDateRange({
      preset: current.preset,
      from: current.from,
      to: current.to,
    }),
    sort,
    page: parsePage(clean(sp.page)),
  };

  const isDeals = view === "starting" || view === "backed_out";
  const [placements, deals, counts, clients, recruiters] = await Promise.all([
    isDeals ? null : listPlacements(filters, user, view),
    isDeals ? listDeals(filters, view) : null,
    countPlacementViews(filters),
    listClients(),
    listUsers(),
  ]);
  const { total, page } = (placements ?? deals)!;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <ListLayout total={total}>
      <PageHeader
        title="Placements"
        description="Who's working, who's about to start, and deals that fell through before day one."
      />

      <StatusTabs
        resultCount={total}
        viewsKey="lumintrack.placements.views"
        basePath="/placements"
        param="view"
        counts={counts}
        defaultStatuses={["active"]}
        tabs={(Object.keys(VIEWS) as View[]).map((v) => ({
          label: VIEWS[v].label,
          statuses: [v],
        }))}
      />

      <PlacementsFilters clients={clients} recruiters={recruiters} />

      {total === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-sm text-slate-500">{VIEWS[view].empty}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {placements ? (
            <PlacementsTable
              rows={placements.rows}
              pageOffset={(page - 1) * PAGE_SIZE}
              viewer={{
                userId: user.id,
                canViewFinancials: canViewFinancials(user),
                isManager: isManagerTier(user),
              }}
            />
          ) : (
            <DealsTable rows={deals!.rows} view={view as "starting" | "backed_out"} />
          )}
          <Pagination pageSize={PAGE_SIZE} page={page} totalPages={totalPages} total={total} />
        </div>
      )}
    </ListLayout>
  );
}
