import { compareKeys, sortKey } from "@openbot/shared/artifacts/format";
import type { CellValue, Column } from "@openbot/shared/artifacts/kinds";
import { useContext, useState } from "react";
import { GalleryFrame, UnboxedFrames } from "@/components/gallery/frame";
import { IconArrowDown, IconArrowsSort, IconArrowUp } from "@/components/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortButton,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ALIGN_CLASS, alignOf, CellText } from "./cells";
import { useArtifactMedium } from "./medium";

export type SortState = { column: number; ascending: boolean } | null;

/** Rows in the order a sort asks for, ties kept in their written order. */
export function sortRows<T extends { cells: readonly CellValue[] }>(
  rows: T[],
  columns: readonly Column[],
  sort: SortState,
): T[] {
  if (!sort) return rows;
  const type = columns[sort.column]?.type;
  return rows
    .map((row, position) => ({ row, position }))
    .sort((a, b) => {
      const order = compareKeys(
        sortKey(a.row.cells[sort.column], type),
        sortKey(b.row.cells[sort.column], type),
        sort.ascending ? 1 : -1,
      );
      return order || a.position - b.position;
    })
    .map(({ row }) => row);
}

/** The next sort when a heading is pressed: ascending, descending, then as written. */
export function nextSort(current: SortState, column: number): SortState {
  if (current?.column !== column) return { column, ascending: true };
  if (current.ascending) return { column, ascending: false };
  return null;
}

export function SortIcon({
  active,
  ascending,
}: {
  active: boolean;
  ascending?: boolean;
}) {
  if (!active)
    return (
      <IconArrowsSort
        aria-hidden="true"
        className="size-3.5 text-muted-foreground/60"
      />
    );
  return ascending ? (
    <IconArrowUp aria-hidden="true" className="size-3.5" />
  ) : (
    <IconArrowDown aria-hidden="true" className="size-3.5" />
  );
}

/**
 * A table of typed columns: figures formatted and aligned, a heading sorts its column, the header
 * stays in view. Built from the app's table primitive, in the gallery's frame when `framed`.
 */
export function ArtifactTable({
  columns,
  rows,
  title,
  caption,
  framed = true,
  maxHeight,
  className,
  size = "default",
}: {
  columns: Column[];
  rows: CellValue[][];
  title?: string;
  caption?: string;
  framed?: boolean;
  /** `large` for a slide, which is drawn big and shown small. */
  size?: "default" | "large";
  /** A height the rows scroll within, under a header that stays put. */
  maxHeight?: number;
  className?: string;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const onPaper = useArtifactMedium() === "print";
  const unboxed = useContext(UnboxedFrames);
  const ordered = sortRows(
    rows.map((cells, position) => ({ cells, position })),
    columns,
    sort,
  );
  const label = title ?? caption ?? "Table";
  const table = (
    <div
      className={cn(
        "flex flex-col overflow-hidden",
        // In its card the table runs to the card's edges, its heading row a strip across it.
        framed &&
          !unboxed &&
          "-mx-4 -mb-3 [&_:is(th,td):first-child]:pl-4 [&_:is(th,td):last-child]:pr-4",
        // Unboxed, it is drawn as a document's table: no strip, its first column in line with the title.
        unboxed && "[&_:is(th,td):first-child]:pl-0",
        /*
         * Its last column ends at the edge only where nothing is drawn over that edge. A table that
         * scrolls within its own height has its scrollbar there: on a Mac, and anywhere scrollbars
         * overlay the page, it is drawn on top of the content as the rows scroll, and it covered the
         * last column's figures (a dashboard's counts, reported 2026-12-16). So the last column keeps
         * its usual room from the edge there, the width the scrollbar takes.
         */
        unboxed &&
          (maxHeight
            ? "[&_:is(th,td):last-child]:pr-3"
            : "[&_:is(th,td):last-child]:pr-0"),
        !framed && className,
      )}
      data-slot="artifact-table"
      style={maxHeight ? { maxHeight } : undefined}
    >
      <Table
        aria-label={label}
        className={size === "large" ? "text-lg" : undefined}
        containerClassName="min-h-0 flex-1"
      >
        {/*
         * Unboxed, as a document's table: no strip, a line under the heading as the rows have, and
         * opaque for the heading that stays in view, in the colour of the page it sits on (the
         * card, or a theme's own background).
         */}
        <TableHeader
          className={
            unboxed
              ? "bg-card in-data-own-surface:bg-background [&_tr]:border-b"
              : undefined
          }
        >
          <TableRow>
            {columns.map((column, index) => {
              const align = alignOf(column);
              const order =
                sort?.column === index
                  ? sort.ascending
                    ? "ascending"
                    : "descending"
                  : undefined;
              return (
                <TableHead
                  aria-sort={order}
                  className={cn(
                    size === "large" ? "h-12 text-base" : "h-9",
                    align === "right" && "text-right",
                    align === "center" && "text-center",
                  )}
                  key={column.key}
                  style={column.width ? { minWidth: column.width } : undefined}
                >
                  {onPaper ? (
                    // Paper can't be sorted: the heading alone.
                    column.label
                  ) : (
                    <TableSortButton
                      // A right-aligned column's words end at its edge, the arrow before them.
                      className={cn(align === "right" && "flex-row-reverse")}
                      onClick={() => setSort(nextSort(sort, index))}
                      sort={order ?? false}
                    >
                      {column.label}
                    </TableSortButton>
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {ordered.map((row) => (
            <TableRow key={row.position}>
              {columns.map((column, index) => (
                <TableCell
                  className={cn(
                    "max-w-xs break-words",
                    size === "large" && "px-4 py-3",
                    ALIGN_CLASS[alignOf(column)],
                  )}
                  key={column.key}
                >
                  <CellText column={column} value={row.cells[index]} />
                </TableCell>
              ))}
            </TableRow>
          ))}
          {rows.length === 0 ? (
            <TableRow>
              <TableCell
                className="py-8 text-center text-muted-foreground"
                colSpan={columns.length}
              >
                No rows to show.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
  if (!framed) return table;
  return (
    <GalleryFrame caption={caption} className={className} title={title}>
      {table}
    </GalleryFrame>
  );
}
