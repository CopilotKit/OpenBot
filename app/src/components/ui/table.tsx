import type * as React from "react";
import {
  IconArrowDown,
  IconArrowsVertical,
  IconArrowUp,
} from "@/components/icons";

import { cn } from "@/lib/utils";

/**
 * A data table's parts, for a log or report read across the full pane.
 *
 * No card around it. The container is the scroller: given a height (`containerClassName`), the
 * rows scroll under a header that stays put; without one, a table wider than the pane scrolls sideways.
 */
function Table({
  className,
  containerClassName,
  ...props
}: React.ComponentProps<"table"> & { containerClassName?: string }) {
  return (
    <div
      data-slot="table-container"
      className={cn("relative w-full overflow-auto", containerClassName)}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      /*
       * A strip of `muted`, pinned to the top of the container. The strip alone sets it apart from
       * the rows, with no line under it: `muted` differs from the panel, a card and a popover in light
       * and in dark. Its row is not a row of data, so the pointer doesn't light it.
       */
      className={cn(
        "sticky top-0 z-10 bg-muted [&_tr]:border-b-0 [&_tr]:hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-border border-b transition-colors hover:bg-muted/50",
        className,
      )}
      {...props}
    />
  );
}

/** A column's heading: a label, so `text-xs` in regular weight and `muted-foreground`. */
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 whitespace-nowrap px-3 text-left align-middle font-normal text-muted-foreground text-xs",
        className,
      )}
      {...props}
    />
  );
}

/*
 * A heading that sorts its column: the words and an arrow, with no fill. The arrow says the order:
 * up for ascending, down for descending, and a pair when the column isn't sorted. The sorted
 * column's arrow is `foreground`, its words stay `muted-foreground`. Under the pointer the words and
 * the arrow turn `foreground`. Keyboard focus is the button's solid ring, drawn round the words; the
 * button reaches 6px into the cell's padding on each side so the words line up with the column's.
 * Disabled is half strength. The heading cell carries `aria-sort`.
 */
function TableSortButton({
  className,
  children,
  sort = false,
  ...props
}: React.ComponentProps<"button"> & {
  sort?: "ascending" | "descending" | false;
}) {
  const Arrow =
    sort === "ascending"
      ? IconArrowUp
      : sort === "descending"
        ? IconArrowDown
        : IconArrowsVertical;
  return (
    <button
      data-slot="table-sort-button"
      data-sort={sort || undefined}
      type="button"
      className={cn(
        "-mx-1.5 inline-flex h-6 items-center gap-1 rounded-md border border-transparent px-1.25 align-middle outline-none transition-colors duration-150 ease-out hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&>svg]:size-3.5 [&>svg]:shrink-0 data-sort:[&>svg]:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <Arrow aria-hidden="true" />
    </button>
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn("px-3 py-2 align-top", className)}
      {...props}
    />
  );
}

export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortButton,
};
