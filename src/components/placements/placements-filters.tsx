import { FilterBar, type FilterDef } from "@/components/ui/filter-bar";

/**
 * Placement list filters as the shared pill `FilterBar`. Status is the tabs
 * above it, so it isn't repeated here.
 */
export function PlacementsFilters({
  clients,
  recruiters,
}: {
  clients: { id: string; name: string }[];
  recruiters: { id: string; fullName: string }[];
}) {
  const filters: FilterDef[] = [
    { kind: "date", label: "Start date", primary: true },
    {
      kind: "select",
      param: "clientId",
      label: "Client",
      searchable: true,
      multi: true,
      options: [
        { value: "", label: "All clients" },
        ...clients.map((c) => ({ value: c.id, label: c.name })),
      ],
    },
    {
      kind: "select",
      param: "recruiterId",
      label: "Recruiter",
      searchable: true,
      multi: true,
      options: [
        { value: "", label: "All recruiters" },
        ...recruiters.map((r) => ({ value: r.id, label: r.fullName })),
      ],
    },
  ];

  return (
    <FilterBar
      basePath="/placements"
      search={{ param: "q", placeholder: "Candidate or job…" }}
      filters={filters}
      viewsKey="lumintrack.placements.views"
    />
  );
}
