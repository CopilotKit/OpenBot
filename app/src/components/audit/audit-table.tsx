import { useQuery } from "@tanstack/react-query";
import {
  type ColumnDef,
  type ColumnFiltersState,
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import type * as React from "react";
import { useMemo, useState } from "react";
import { IconCirclePlus, IconSearch } from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortButton,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import { type AuditOutcome, outcomeOf } from "@/lib/audit/outcome";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { cn } from "@/lib/utils";
import {
  type AuditEvent,
  BotCell,
  botIdOf,
  botText,
  DecisionCell,
  OUTCOME_MARK,
  OUTCOME_ROW,
  StartedByCell,
  searchTextOf,
  startedByText,
  WhatCell,
  WhenCell,
  WhoCell,
  whatText,
} from "./audit-cells";

/**
 * The audit log as a table: newest first, sortable by time, searchable across everything a row
 * shows. Sorting and `query` act on the events already loaded; the saved views above it are what
 * ask the server for a different set. Where the server searches the trail itself (`auditSearch`),
 * the page asks it for the search too and gives this no `query`; where it narrows by the filter
 * buttons (`auditFacets`), the page asks it for those and gives this `serverFacets`.
 */
const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
});

type NameFor = (botId: string) => string;

/** Only the hidden `search` column takes part in search; it holds every visible word of the row. */
const SEARCHABLE = new Set(["search"]);

/**
 * Columns that exist to be searched or filtered by and are not drawn as columns of their own. Who
 * started a row is drawn under its Bot (`WhoCell`), and still has a column for the Started by filter.
 */
const UNDRAWN = new Set(["search", "startedBy"]);

/**
 * Columns a phone draws under What instead of beside it. At 390px the table was When, What and part
 * of Bot, and Decision (the outcome and its reasons) sat off the edge where nobody scrolled to it.
 * The People rows do the same on a phone: what sits beside a name takes a line of its own under it.
 * "A phone" is the app's own (`useIsMobile`): the width the sidebar becomes a sheet at.
 */
const STACKED_ON_A_PHONE = new Set(["bot", "decision"]);

const INITIAL_SORT: SortingState = [{ id: "when", desc: true }];

/** A heading's `aria-sort`, for the column the rows are sorted by. */
function ariaSort(sorted: false | "asc" | "desc") {
  if (sorted === "asc") return "ascending";
  if (sorted === "desc") return "descending";
  return undefined;
}

/** How the Outcome filter and its column name each outcome. */
export const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  allowed: "Allowed",
  refused: "Blocked",
  "did-not-happen": "Did not happen",
};

/**
 * The columns a toolbar button narrows by, each matching any of the values ticked. Where the server
 * narrows by them (`auditFacets`), the page asks it and gives this `serverFacets`; otherwise, like an
 * older server's search, they act on the rows already loaded.
 */
const FACETS = [
  { id: "mark", title: "Outcome" },
  { id: "bot", title: "Bot" },
  { id: "startedBy", title: "Started by" },
] as const;

export type FacetId = (typeof FACETS)[number]["id"];

/** One value a filter button offers: what is asked for, and the words it is shown in. */
export type FacetChoice = { value: string; label: string };

/**
 * A filter button whose choice the page asks the server for, so the table, its count and Export CSV
 * all hold the same events. Its choices are every value the filter can name, not only those loaded,
 * and carry no count: a count of the rows loaded would read as one of the whole trail.
 */
export type ServerFacet = {
  options: FacetChoice[];
  selected: string[];
  onChange: (next: string[]) => void;
};

export function AuditTable({
  deploymentName = "this deployment",
  events,
  footer,
  moreToLoad = false,
  nameFor,
  query,
  rowAction,
  serverFacets,
  storedNames = false,
  toolbar,
}: {
  /** What OpenBot itself is called in a row it started: "this deployment" in Admin. */
  deploymentName?: string;
  events: AuditEvent[];
  /** Drawn under the last row, inside the scroll: where older events are asked for. */
  footer?: React.ReactNode;
  /** Whether the server has older events than `events`, so the count says these are the newest. */
  moreToLoad?: boolean;
  nameFor: NameFor;
  query: string;
  /** The filter buttons the server narrows by, where it does; see {@link ServerFacet}. */
  serverFacets?: Record<FacetId, ServerFacet>;
  /** Whether a row's What shows the trail's stored name on hover: Admin's, not a person's. */
  storedNames?: boolean;
  /** Drawn under a row's Decision: Admin's "Why?" on the rows a control decided. */
  rowAction?: (event: AuditEvent) => React.ReactNode;
  /**
   * Drawn above the table, given how many rows it shows ("3 events", "1 of 3 events", "Newest 50
   * events" while older ones are still to load) and the filter buttons to place beside the search.
   * It stays put; only the rows under it scroll.
   */
  toolbar: (parts: {
    count: string;
    filters: React.ReactNode;
  }) => React.ReactNode;
}) {
  const [sorting, setSorting] = useState<SortingState>(INITIAL_SORT);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  // The person reading the page: a row they started says "you", not their email.
  const viewer = useQuery(currentUserQueryOptions()).data?.email ?? null;
  // On a phone, Bot and Decision are drawn under What (STACKED_ON_A_PHONE).
  const phone = useIsMobile();
  const columns = useMemo(
    () =>
      auditColumns(
        nameFor,
        storedNames,
        deploymentName,
        viewer,
        rowAction,
        phone,
      ),
    [nameFor, storedNames, deploymentName, viewer, rowAction, phone],
  );
  const drawn = (id: string) =>
    !UNDRAWN.has(id) && !(phone && STACKED_ON_A_PHONE.has(id));
  const table = useTable({
    features,
    columns,
    data: events,
    getRowId: (event) => event.id,
    state: { sorting, globalFilter: query, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    enableSortingRemoval: false,
    globalFilterFn: (row, _columnId, value: string) =>
      row
        .getValue<string>("search")
        .includes(String(value).trim().toLowerCase()),
    getColumnCanGlobalFilter: (column) => SEARCHABLE.has(column.id),
  });
  const rows = table.getRowModel().rows;

  return (
    <>
      {toolbar({
        count: countLabel(rows.length, events.length, moreToLoad),
        filters: FACETS.map((facet) => {
          const asked = serverFacets?.[facet.id];
          if (asked)
            return (
              <Facet
                key={facet.id}
                onChange={asked.onChange}
                options={asked.options}
                selected={asked.selected}
                title={facet.title}
              />
            );
          const column = table.getColumn(facet.id);
          const selected = (column?.getFilterValue() as string[]) ?? [];
          return (
            <Facet
              key={facet.id}
              onChange={(next) =>
                column?.setFilterValue(next.length > 0 ? next : undefined)
              }
              options={tally(events, (event) =>
                String(column?.accessorFn?.(event, 0) ?? ""),
              )}
              selected={selected}
              title={facet.title}
            />
          );
        }),
      })}
      {/*
       * Nothing at all to draw (a search or a view that matches no event): the page's empty state
       * above says so, and a header with no rows under it read as a table still loading.
       */}
      {events.length === 0 ? null : (
        /*
         * On a card, as the design draws the trail: a table is a group on the page (the design
         * system's levels), and the card's corner clips the header's strip. While rows fill it, the
         * card takes the page's height and the table scrolls inside it.
         */
        <Card
          className={cn(
            "flex flex-col overflow-hidden",
            rows.length > 0 && "min-h-0 flex-1",
          )}
        >
          <Table
            containerClassName={rows.length > 0 ? "min-h-0 flex-1" : undefined}
          >
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers
                    .filter((header) => drawn(header.column.id))
                    .map((header) => (
                      <TableHead
                        aria-sort={ariaSort(header.column.getIsSorted())}
                        className={cn(
                          header.column.id === "mark" && "w-8 pr-0 pl-4",
                        )}
                        key={header.id}
                      >
                        {header.isPlaceholder ? null : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const outcome = outcomeOf(row.original);
                return (
                  <TableRow
                    className={OUTCOME_ROW[outcome]}
                    data-outcome={outcome}
                    key={row.id}
                  >
                    {row
                      .getAllCells()
                      .filter((cell) => drawn(cell.column.id))
                      .map((cell) => (
                        <TableCell
                          className={cn(
                            cell.column.id === "mark" && "w-8 pr-0 pl-4",
                            cell.column.id === "when" &&
                              "whitespace-nowrap font-mono text-muted-foreground text-xs tabular-nums",
                            // Room for a Bot's name and "Started by a person" on a line each; a longer
                            // name wraps. Without it the column gave way to Decision's longer lines.
                            cell.column.id === "bot" && "min-w-40",
                            // Room for a reason line such as "Stopped by: Bots may not visit social
                            // media sites" on a line or two. Without it the column got what What, whose
                            // longest rows never wrap, left over: about 150px at 1280, and the rule's
                            // name ran to three lines.
                            cell.column.id === "decision" && "min-w-64",
                          )}
                          data-column={cell.column.id}
                          key={cell.id}
                        >
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                  </TableRow>
                );
              })}
              {footer && rows.length > 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell
                    className="p-0"
                    colSpan={
                      columns.filter((column) => drawn(column.id ?? "")).length
                    }
                  >
                    {footer}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </Card>
      )}
      {events.length > 0 && rows.length === 0 ? (
        <div className="px-4">
          <PageEmpty icon={IconSearch} title="No matches">
            Nothing loaded matches this search and these filters.
          </PageEmpty>
          {footer}
        </div>
      ) : null}
    </>
  );
}

/** A row passes when its value is one of those ticked. */
function anyOf(
  row: { getValue: <T>(id: string) => T },
  columnId: string,
  value: string[],
): boolean {
  return value.includes(row.getValue<string>(columnId));
}

/** Each value a column holds across the loaded events, with how many rows have it, most first. */
function tally(
  events: AuditEvent[],
  valueFor: (event: AuditEvent) => string,
): (FacetChoice & { count: number })[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    const value = valueFor(event);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * A dashed button that opens a list of a column's values to tick, as in a data table's toolbar. A
 * value's count is shown where it has one: the rows loaded that hold it.
 */
function Facet({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: (FacetChoice & { count?: number })[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const labelOf = (value: string) =>
    options.find((option) => option.value === value)?.label ?? value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="border-dashed" size="sm" variant="outline" />
        }
      >
        <IconCirclePlus />
        {title}
        {selected.length > 0 ? (
          <span className="ml-1 rounded-sm bg-muted px-1 font-normal text-xs">
            {selected.length === 1
              ? labelOf(selected[0] as string)
              : `${selected.length} selected`}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            checked={selected.includes(option.value)}
            key={option.value}
            onCheckedChange={(next) =>
              onChange(
                next
                  ? [...selected, option.value]
                  : selected.filter((value) => value !== option.value),
              )
            }
          >
            <span className="truncate">{option.label}</span>
            {option.count === undefined ? null : (
              <span className="ml-auto text-muted-foreground text-xs tabular-nums">
                {option.count}
              </span>
            )}
          </DropdownMenuCheckboxItem>
        ))}
        {selected.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange([])}>
              Clear filter
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How many rows the table is showing, for the toolbar. While the server has older events than those
 * loaded, the count names them the newest, so it never reads as the size of the whole trail.
 */
function countLabel(
  shown: number,
  loaded: number,
  moreToLoad: boolean,
): string {
  const noun = loaded === 1 ? "event" : "events";
  if (moreToLoad) {
    return shown === loaded
      ? `Newest ${loaded} ${noun}`
      : `${shown} of the newest ${loaded} ${noun}`;
  }
  return shown === loaded
    ? `${loaded} ${noun}`
    : `${shown} of ${loaded} ${noun}`;
}

function auditColumns(
  nameFor: NameFor,
  storedNames: boolean,
  deployment: string,
  viewer: string | null,
  rowAction?: (event: AuditEvent) => React.ReactNode,
  /** A phone's window: Bot and Decision are drawn under What (STACKED_ON_A_PHONE). */
  phone = false,
): ColumnDef<typeof features, AuditEvent>[] {
  return [
    {
      id: "mark",
      accessorFn: (event) => OUTCOME_LABEL[outcomeOf(event)],
      filterFn: anyOf,
      header: () => <span className="sr-only">Outcome</span>,
      cell: ({ row }) => (
        <span
          aria-hidden
          className={cn(
            "mt-1 block size-2.5 rounded-[3px]",
            OUTCOME_MARK[outcomeOf(row.original)],
          )}
        />
      ),
      enableSorting: false,
    },
    {
      id: "when",
      accessorFn: (event) => Date.parse(event.createdAt),
      header: ({ column }) => {
        const sorted = column.getIsSorted();
        return (
          <TableSortButton
            onClick={column.getToggleSortingHandler()}
            sort={sorted === "asc" ? "ascending" : "descending"}
          >
            When
            <span className="sr-only">
              {sorted === "asc" ? ", oldest first" : ", newest first"}
            </span>
          </TableSortButton>
        );
      },
      cell: ({ row }) => <WhenCell event={row.original} />,
      sortFn: (a, b, id) => a.getValue<number>(id) - b.getValue<number>(id),
    },
    {
      id: "what",
      accessorFn: (event) => whatText(event),
      header: "What",
      cell: ({ row }) => (
        <>
          <WhatCell event={row.original} storedName={storedNames} />
          {phone ? (
            // The Bot and the decision under what was done (STACKED_ON_A_PHONE).
            <div className="mt-2 flex flex-col gap-2">
              {/*
               * Marked with the column each part stands in for, as the cells are. The Bot's name only
               * when there is one: the "-" a column needs says nothing here.
               */}
              <div>
                <div data-column="bot">
                  {botIdOf(row.original) ? (
                    <div>
                      <BotCell event={row.original} nameFor={nameFor} />
                    </div>
                  ) : null}
                </div>
                <div className="text-xs">
                  <StartedByCell
                    deployment={deployment}
                    event={row.original}
                    nameFor={nameFor}
                    viewer={viewer}
                  />
                </div>
              </div>
              <div data-column="decision">
                <DecisionCell event={row.original} storedNames={storedNames} />
                {rowAction?.(row.original)}
              </div>
            </div>
          ) : null}
        </>
      ),
      enableSorting: false,
    },
    {
      id: "bot",
      accessorFn: (event) => botText(event, nameFor) || "None",
      filterFn: anyOf,
      header: "Bot",
      cell: ({ row }) => (
        <WhoCell
          deployment={deployment}
          event={row.original}
          nameFor={nameFor}
          viewer={viewer}
        />
      ),
      enableSorting: false,
    },
    {
      id: "startedBy",
      accessorFn: (event) => startedByText(event, nameFor, deployment, viewer),
      filterFn: anyOf,
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
    {
      id: "decision",
      header: "Decision",
      cell: ({ row }) => (
        <>
          <DecisionCell event={row.original} storedNames={storedNames} />
          {rowAction?.(row.original)}
        </>
      ),
      enableSorting: false,
    },
    {
      id: "search",
      accessorFn: (event) => searchTextOf(event, nameFor, deployment, viewer),
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
  ];
}
