import { formatValue } from "@openbot/shared/artifacts/format";
import type {
  CellValue,
  Column,
  SheetCell,
  SheetContent,
  SheetTab,
} from "@openbot/shared/artifacts/kinds";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { ALIGN_CLASS, alignOf, CellText } from "./cells";
import { nextSort, SortIcon, type SortState, sortRows } from "./table";
import { ArtifactThemeScope, mergeThemes } from "./theme";
import { ScaledThumbnail } from "./thumbnail";
import type { KindViewProps } from "./types";

/**
 * A spreadsheet: tabs, a grid of typed columns whose header and first columns stay in view, a
 * heading that sorts, and a formula bar that shows what the chosen cell holds. Read-only: the Bot
 * edits the content, and sorting here is the viewer's own and changes nothing stored.
 */

const ROW_NUMBER_WIDTH = 48;
const PAGE = 500;
/** How each arrow key moves the chosen cell: rows, then columns. */
const ARROW_STEPS: Partial<Record<string, readonly [number, number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

const DEFAULT_WIDTH: Record<Column["type"], number> = {
  text: 160,
  number: 112,
  currency: 128,
  percent: 96,
  date: 120,
  datetime: 168,
  boolean: 80,
  link: 200,
};

export function cellValue(cell: SheetCell | undefined): CellValue {
  if (cell === undefined) return null;
  if (cell !== null && typeof cell === "object") return cell.value;
  return cell;
}

/** A1-style name for a column: A, B, … Z, AA, AB. */
export function columnName(index: number): string {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

type Selected = { row: number; column: number } | null;

function SheetGrid({ sheet }: { sheet: SheetTab }) {
  const [sort, setSort] = useState<SortState>(null);
  const [selected, setSelected] = useState<Selected>(null);
  const [shown, setShown] = useState(PAGE);
  const widths = sheet.columns.map(
    (column) => column.width ?? DEFAULT_WIDTH[column.type],
  );
  const frozen = Math.min(sheet.frozenColumns ?? 0, sheet.columns.length);
  const left = (index: number) =>
    ROW_NUMBER_WIDTH +
    widths.slice(0, index).reduce((sum, width) => sum + width, 0);
  const rows = sortRows(
    sheet.rows.map((cells, position) => ({
      cells: cells.map(cellValue),
      raw: cells,
      position,
    })),
    sheet.columns,
    sort,
  );
  const chosen = selected
    ? rows.find((row) => row.position === selected.row)
    : undefined;
  const chosenCell =
    chosen && selected ? chosen.raw[selected.column] : undefined;
  const chosenColumn = selected ? sheet.columns[selected.column] : undefined;
  const formula =
    chosenCell && typeof chosenCell === "object" && chosenCell !== null
      ? chosenCell.formula
      : undefined;
  const note =
    chosenCell && typeof chosenCell === "object" && chosenCell !== null
      ? chosenCell.note
      : undefined;

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div
        aria-live="polite"
        className="flex min-h-9 items-center gap-3 rounded-md border border-border px-3 text-sm"
        data-slot="formula-bar"
      >
        <span className="w-12 shrink-0 font-medium tabular-nums text-muted-foreground">
          {selected
            ? `${columnName(selected.column)}${selected.row + 2}`
            : "fx"}
        </span>
        <span aria-hidden="true" className="h-5 w-px bg-border" />
        {selected && chosenColumn ? (
          <span className="min-w-0 flex-1 truncate font-mono text-xs">
            {formula ??
              formatValue(cellValue(chosenCell), {
                format: chosenColumn.type,
                currency: chosenColumn.currency,
                decimals: chosenColumn.decimals,
              })}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Select a cell to see its formula.
          </span>
        )}
        {note ? (
          <span className="max-w-[50%] truncate text-xs text-muted-foreground">
            {note}
          </span>
        ) : null}
      </div>
      <section
        aria-label={`${sheet.name}, scroll for more`}
        className="relative max-h-[70vh] w-fit max-w-full overflow-auto rounded-lg border border-border"
        data-slot="sheet-grid"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the grid scrolls and needs keyboard focus to.
        tabIndex={0}
      >
        <table
          className="border-separate border-spacing-0 text-sm"
          style={{
            tableLayout: "fixed",
            width:
              ROW_NUMBER_WIDTH + widths.reduce((sum, width) => sum + width, 0),
          }}
        >
          <colgroup>
            <col style={{ width: ROW_NUMBER_WIDTH }} />
            {sheet.columns.map((column, index) => (
              <col key={column.key} style={{ width: widths[index] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                className="sticky top-0 left-0 z-30 border-r border-b border-border bg-background"
                scope="col"
              >
                <span className="sr-only">Row</span>
              </th>
              {sheet.columns.map((column, index) => {
                const active = sort?.column === index;
                const align = alignOf(column);
                return (
                  <th
                    aria-sort={
                      active
                        ? sort.ascending
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                    className={cn(
                      "sticky top-0 border-r border-b border-border bg-background p-0 text-xs font-medium text-muted-foreground",
                      index < frozen ? "z-30" : "z-20",
                    )}
                    key={column.key}
                    scope="col"
                    style={index < frozen ? { left: left(index) } : undefined}
                  >
                    <button
                      className={cn(
                        "group/sort flex h-9 w-full items-center gap-1.5 px-2 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                        align === "right" && "flex-row-reverse",
                        align === "center" && "justify-center",
                      )}
                      onClick={() => setSort(nextSort(sort, index))}
                      title={column.label}
                      type="button"
                    >
                      <span className="truncate">{column.label}</span>
                      <SortIcon active={active} ascending={sort?.ascending} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((row, rowIndex, visible) => (
              <tr key={row.position}>
                <th
                  className="sticky left-0 z-10 border-r border-b border-border bg-background px-2 text-right text-xs font-normal tabular-nums text-muted-foreground"
                  scope="row"
                >
                  {row.position + 2}
                </th>
                {sheet.columns.map((column, index) => {
                  const raw = row.raw[index];
                  const extra =
                    raw !== null && typeof raw === "object" ? raw : undefined;
                  const isSelected =
                    selected?.row === row.position && selected.column === index;
                  // One cell is in the Tab order at a time: the selected one, or the first until
                  // one is chosen. The arrow keys move the selection, and focus with it.
                  const inTabOrder = selected
                    ? isSelected
                    : rowIndex === 0 && index === 0;
                  return (
                    <td
                      data-cell={`${rowIndex}:${index}`}
                      data-selected={isSelected || undefined}
                      className={cn(
                        "relative h-8 cursor-cell truncate border-r border-b border-border px-2",
                        index < frozen ? "sticky z-10 bg-card" : "bg-card",
                        ALIGN_CLASS[alignOf(column)],
                        isSelected &&
                          "outline-2 -outline-offset-2 outline-ring",
                        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      )}
                      key={column.key}
                      onClick={() =>
                        setSelected({ row: row.position, column: index })
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelected({ row: row.position, column: index });
                          return;
                        }
                        const step = ARROW_STEPS[event.key];
                        if (!step) return;
                        event.preventDefault();
                        const nextRow = Math.min(
                          Math.max(rowIndex + step[0], 0),
                          visible.length - 1,
                        );
                        const nextColumn = Math.min(
                          Math.max(index + step[1], 0),
                          sheet.columns.length - 1,
                        );
                        const target = visible[nextRow];
                        if (!target) return;
                        setSelected({
                          row: target.position,
                          column: nextColumn,
                        });
                        event.currentTarget
                          .closest("table")
                          ?.querySelector<HTMLElement>(
                            `[data-cell="${nextRow}:${nextColumn}"]`,
                          )
                          ?.focus();
                      }}
                      tabIndex={inTabOrder ? 0 : -1}
                      style={index < frozen ? { left: left(index) } : undefined}
                      title={extra?.formula ?? extra?.note}
                    >
                      <CellText column={column} value={row.cells[index]} />
                      {extra?.note ? (
                        <span
                          aria-label="Has a note"
                          className="absolute top-0 right-0 size-0 border-t-6 border-l-6 border-t-warning border-l-transparent"
                          role="img"
                        />
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {sheet.rows.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">
            This tab has no rows yet.
          </p>
        ) : null}
      </section>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {sheet.rows.length.toLocaleString()}{" "}
          {sheet.rows.length === 1 ? "row" : "rows"}
          {sort
            ? ` · Sorted by ${sheet.columns[sort.column]?.label}, ${sort.ascending ? "ascending" : "descending"}`
            : ""}
        </span>
        {shown < rows.length ? (
          <Button
            onClick={() => setShown((count) => count + PAGE)}
            size="xs"
            variant="outline"
          >
            Show {Math.min(PAGE, rows.length - shown).toLocaleString()} more
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SheetView({
  content,
  theme,
  mode,
}: KindViewProps<SheetContent>) {
  const merged = mergeThemes(theme);
  const [tab, setTab] = useState(0);
  const sheet = content.sheets[
    Math.min(tab, content.sheets.length - 1)
  ] as SheetTab;

  if (mode === "thumbnail") {
    const first = content.sheets[0] as SheetTab;
    return (
      <ArtifactThemeScope theme={merged}>
        <ScaledThumbnail kind="sheet" width={720}>
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                {first.columns.slice(0, 6).map((column) => (
                  <th
                    className="border-r border-b border-border bg-background px-2 py-1.5 text-left text-xs font-medium text-muted-foreground"
                    key={column.key}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {first.rows.slice(0, 12).map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a still picture of the first rows.
                <tr key={index}>
                  {first.columns.slice(0, 6).map((column, cell) => (
                    <td
                      className={cn(
                        "truncate border-r border-b border-border px-2 py-1.5",
                        ALIGN_CLASS[alignOf(column)],
                      )}
                      key={column.key}
                    >
                      <CellText column={column} value={cellValue(row[cell])} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ScaledThumbnail>
      </ArtifactThemeScope>
    );
  }

  return (
    <ArtifactThemeScope theme={merged}>
      <section
        aria-label="Sheet"
        className="flex w-full min-w-0 flex-col gap-2"
        data-kind="sheet"
        data-mode="view"
      >
        {content.sheets.length > 1 ? (
          <Tabs
            onValueChange={(value) => setTab(Number(value))}
            value={String(tab)}
          >
            <div className="overflow-x-auto">
              <TabsList variant="line">
                {content.sheets.map((entry, index) => (
                  <TabsTrigger key={entry.name} value={String(index)}>
                    {entry.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          </Tabs>
        ) : null}
        <SheetGrid key={tab} sheet={sheet} />
      </section>
    </ArtifactThemeScope>
  );
}
