import type { CellValue, Column } from "@openbot/shared/artifacts/kinds";
import { cn } from "@/lib/utils";
import { formatValue } from "../format";

const NUMERIC = new Set(["number", "currency", "percent"]);

/** A column's alignment: as given, else figures to the right. */
function alignOf(column: Column): "left" | "right" | "center" {
  return column.align ?? (NUMERIC.has(column.type) ? "right" : "left");
}

const ALIGN = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
} as const;

/**
 * A table from an artifact, in the gallery's table look (`components/gallery/table.tsx`): a hairline
 * frame, a muted header in small type, hairline rows with a faint stripe, figures right-aligned in
 * tabular digits. Without the sort buttons: paper can't be sorted. Long tables break between rows
 * and repeat their header on each page.
 */
export function PrintTable({
  columns,
  rows,
  caption,
  size = "page",
  className,
}: {
  columns: Column[];
  rows: CellValue[][];
  caption?: string;
  size?: "page" | "slide";
  className?: string;
}) {
  const cell = size === "slide" ? "px-4 py-3" : "px-3 py-2";
  return (
    <figure className={cn("print-avoid-break w-full", className)}>
      <div className="overflow-hidden rounded-lg border border-border">
        <table
          className={cn(
            "w-full border-collapse",
            size === "slide" ? "text-lg" : "text-sm",
          )}
        >
          <thead
            className={cn(
              "bg-muted/50 text-muted-foreground",
              size === "slide" ? "text-base" : "text-xs",
            )}
          >
            <tr>
              {columns.map((column) => (
                <th
                  className={cn(
                    "border-b border-border font-medium",
                    cell,
                    ALIGN[alignOf(column)],
                  )}
                  key={column.key}
                  scope="col"
                  style={column.width ? { width: column.width } : undefined}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are drawn in their given order
              <tr className="print-row even:bg-muted/20" key={index}>
                {columns.map((column, at) => (
                  <td
                    className={cn(
                      "align-top break-words",
                      cell,
                      ALIGN[alignOf(column)],
                      NUMERIC.has(column.type) ? "tabular-nums" : "",
                    )}
                    key={column.key}
                  >
                    <Cell column={column} value={row[at] ?? null} />
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td
                  className="px-3 py-6 text-center text-muted-foreground"
                  colSpan={columns.length}
                >
                  No rows to show.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {caption ? (
        <figcaption
          className={cn(
            "mt-2 text-muted-foreground",
            size === "slide" ? "text-base" : "text-xs",
          )}
        >
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

function Cell({ column, value }: { column: Column; value: CellValue }) {
  if (value === null || value === "") {
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">
          –
        </span>
        <span className="sr-only">Empty</span>
      </>
    );
  }
  if (column.type === "link" && typeof value === "string") {
    return (
      <a className="underline underline-offset-2" href={value}>
        {value.replace(/^https?:\/\//i, "")}
      </a>
    );
  }
  return <>{formatValue(value, { ...column, format: column.type })}</>;
}
