import { useContext, useState } from "react";
import { z } from "zod";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { FailedCard, UNREADABLE } from "./failed";
import { Badge, GalleryFrame, GalleryPlaceholder } from "./frame";
import { GalleryMarkdown } from "./markdown";
import { byPosition } from "./positions";
import { GalleryStreamingContext } from "./streaming";

const TITLE = "Data table";
const PLACEHOLDER_ROWS = [0, 1, 2];

function PlaceholderRow({ columns }: { columns: number }) {
  return (
    <tr aria-hidden>
      {byPosition(
        Array.from({ length: columns }, (_, position) => position),
      ).map(({ item: position, key }) => (
        <td className="h-10 min-w-24 px-3 py-2.5" key={key}>
          <GalleryPlaceholder
            className={position % 2 === 0 ? "h-2.5 w-3/5" : "h-2.5 w-2/5"}
          />
        </td>
      ))}
    </tr>
  );
}

export const DataTableProps = z
  .object({
    title: z.string().trim().min(1).max(120),
    caption: z.string().max(500).optional(),
    columns: z
      .array(z.string().trim().min(1).max(80))
      .min(1)
      .max(8)
      .describe("Unique column labels, in display order"),
    rows: z
      .array(
        z.object({
          cells: z
            .array(z.union([z.string().max(2000), z.number()]))
            .min(1)
            .max(8),
        }),
      )
      .max(100)
      .describe(
        "One cell per column. Use numbers for numeric sorting; strings for formatted values.",
      ),
  })
  .refine(
    (table) =>
      new Set(table.columns).size === table.columns.length &&
      table.rows.every((row) => row.cells.length === table.columns.length),
    "Column labels must be unique and every row must have one cell per column",
  );

/**
 * The table without its last row while that row is still being written.
 *
 * The table is validated whole, and a row must have one cell per column, so a row half written made
 * the whole table invalid: it dropped to "Waiting for complete table data" every time a new row
 * started, and a table whose last column is a number (held back while it arrives) never drew until
 * the call ended. Only a short LAST row, and only while the call streams, is set aside: a short row
 * anywhere else, or in a finished table, is still wrong.
 */
function withoutArrivingRow(props: Record<string, unknown>): {
  table: Record<string, unknown>;
  arriving: boolean;
} {
  const { columns, rows } = props;
  if (!Array.isArray(columns) || !Array.isArray(rows) || rows.length === 0) {
    return { table: props, arriving: false };
  }
  const last = rows.at(-1) as { cells?: unknown } | undefined;
  const cells = Array.isArray(last?.cells) ? last.cells.length : 0;
  if (cells >= columns.length) return { table: props, arriving: false };
  return { table: { ...props, rows: rows.slice(0, -1) }, arriving: true };
}

/** A real table: header buttons sort while the native row/column relationships stay intact. */
export function DataTable(props: Record<string, unknown>) {
  const [sort, setSort] = useState<{
    column: number;
    ascending: boolean;
  } | null>(null);
  const streaming = useContext(GalleryStreamingContext);
  const { table, arriving } = streaming
    ? withoutArrivingRow(props)
    : { table: props, arriving: false };
  const parsed = DataTableProps.safeParse(table);
  if (!parsed.success) {
    // Only a table still being written is waited for. Once its arguments are final, nothing more
    // is coming, and waiting would last for good.
    if (!streaming) return <FailedCard reason={UNREADABLE} title={TITLE} />;
    const columns =
      Array.isArray(props.columns) && props.columns.length
        ? Math.min(props.columns.length, 8)
        : 3;
    return (
      <GalleryFrame
        action={<GalleryPlaceholder className="h-5 w-10" />}
        pendingTitle
        title={typeof props.title === "string" ? props.title : undefined}
      >
        <div role="status">
          <span className="sr-only">Drawing the table…</span>
          <div aria-hidden className="overflow-hidden">
            <table className="w-full table-fixed">
              <tbody className="divide-y divide-border">
                <PlaceholderRow columns={columns} />
                {PLACEHOLDER_ROWS.map((row) => (
                  <PlaceholderRow columns={columns} key={row} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </GalleryFrame>
    );
  }
  const { title, caption, columns, rows } = parsed.data;
  const pendingRows = streaming
    ? Math.max(PLACEHOLDER_ROWS.length - rows.length, arriving ? 1 : 0)
    : 0;
  const ordered = rows.map((row, position) => ({ ...row, position }));
  if (sort) {
    ordered.sort((left, right) => {
      const a = left.cells[sort.column];
      const b = right.cells[sort.column];
      const order =
        typeof a === "number" && typeof b === "number"
          ? a - b
          : String(a).localeCompare(String(b), undefined, { numeric: true });
      return (
        (sort.ascending ? order : -order) || left.position - right.position
      );
    });
  }
  return (
    <GalleryFrame
      title={title}
      caption={caption}
      action={
        streaming && rows.length === 0 ? (
          <GalleryPlaceholder className="h-5 w-10" />
        ) : (
          <Badge>
            {rows.length} {rows.length === 1 ? "row" : "rows"}
          </Badge>
        )
      }
    >
      {streaming && rows.length === 0 && (
        <span role="status" className="sr-only">
          Drawing the table…
        </span>
      )}
      <section
        className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
        aria-busy={streaming || undefined}
        aria-label={`${title} table, scroll for more columns`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Overflow regions need keyboard focus to scroll in Safari; the region has an accessible name.
        tabIndex={0}
      >
        <table className="w-full border-collapse text-left text-sm [&_td:first-child]:pl-0 [&_th:first-child>button]:pl-0 [&_th:last-child>button]:pr-0 [&_td:last-child]:pr-0">
          <caption className="sr-only">
            {title}. Select a column heading to sort.
          </caption>
          <thead className="text-xs text-muted-foreground">
            <tr>
              {byPosition(columns).map(({ item: column, key }, index) => (
                <th
                  key={key}
                  scope="col"
                  aria-sort={
                    sort?.column === index
                      ? sort.ascending
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                  className="border-b border-border font-medium"
                >
                  <button
                    type="button"
                    className="group/sort flex w-full items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-left hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    onClick={() =>
                      setSort({
                        column: index,
                        ascending:
                          sort?.column === index ? !sort.ascending : true,
                      })
                    }
                  >
                    {column}
                    <span
                      aria-hidden="true"
                      className={
                        sort?.column === index
                          ? undefined
                          : // Shown on hover or focus where there is hover; always on a touch screen.
                            "transition-opacity motion-reduce:transition-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/sort:opacity-100 [@media(hover:hover)]:group-focus-visible/sort:opacity-100"
                      }
                    >
                      {sort?.column === index
                        ? sort.ascending
                          ? "↑"
                          : "↓"
                        : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ordered.map((row) => (
              <tr key={row.position}>
                {byPosition(columns).map(({ key }, index) => (
                  <td
                    key={key}
                    className={`min-w-24 max-w-xs break-words px-3 py-2.5 align-top ${typeof row.cells[index] === "number" ? "text-right tabular-nums" : ""}`}
                  >
                    {row.cells[index] === "" ? (
                      <>
                        <span
                          className="text-muted-foreground"
                          aria-hidden="true"
                        >
                          —
                        </span>
                        <span className="sr-only">Empty</span>
                      </>
                    ) : typeof row.cells[index] === "string" ? (
                      <GalleryMarkdown>{row.cells[index]}</GalleryMarkdown>
                    ) : (
                      row.cells[index]
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {PLACEHOLDER_ROWS.slice(0, pendingRows).map((row) => (
              <PlaceholderRow columns={columns.length} key={`pending-${row}`} />
            ))}
            {rows.length === 0 && !streaming && (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  No rows to show.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      {rows.length > 1 ? (
        // Said to a screen reader; on screen the arrow shows the sort.
        <p className="sr-only" aria-live="polite">
          {sort
            ? `Sorted by ${columns[sort.column]}, ${sort.ascending ? "ascending" : "descending"}.`
            : "Select a column heading to sort."}
        </p>
      ) : null}
    </GalleryFrame>
  );
}

export const GALLERY: GalleryComponent[] = [
  {
    name: "showTable",
    title: TITLE,
    kind: "card",
    summary:
      "Shows a table you can sort by any column, for comparing records side by side.",
    description:
      "Show a sortable table to compare records, plans, or other structured facts. Use when there are enough rows or fields that a Markdown list would be hard to compare. Supply up to eight columns and 100 rows, with exactly one cell per column. Use numbers for quantities so sorting is numeric. Show only data you have; do not invent rows.",
    parameters: DataTableProps,
    Component: DataTable,
    confirmation: "The sortable table is now on screen for the person.",
    preview: {
      title: "Team capacity",
      caption: "Three teams, one shared launch. Hours available this week.",
      columns: ["Team", "Available hours", "Focus"],
      rows: [
        { cells: ["Product", 24, "Customer onboarding"] },
        { cells: ["Engineering", 72, "Release readiness"] },
        { cells: ["Design", 18, "Workspace polish"] },
      ],
    },
  },
];
