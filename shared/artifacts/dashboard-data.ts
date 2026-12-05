/**
 * What a dashboard's widgets show, worked out from its datasets and the viewer's filters.
 *
 * Pure functions over the stored content: the app draws from them and export prints from them, so
 * a figure on screen and in a PDF are the same figure. Filters are the viewer's state; they narrow
 * the rows read and never change the content.
 */
import { compareKeys, sortKey } from "./format";
import type {
  Aggregate,
  CellValue,
  ChartWidget,
  Column,
  DashboardContent,
  DashboardFilter,
  Dataset,
  MetricWidget,
  ProgressWidget,
  TableWidget,
} from "./kinds";

/** The viewer's choice per filter id. An empty string or a missing id means "all". */
export type FilterState = Record<string, string>;

export function columnIndex(dataset: Dataset, key: string): number {
  return dataset.columns.findIndex((column) => column.key === key);
}

export function columnOf(dataset: Dataset, key: string): Column | undefined {
  return dataset.columns.find((column) => column.key === key);
}

/** The values a select filter offers: every distinct value of its field, in first-seen order. */
export function filterOptions(
  content: DashboardContent,
  filter: DashboardFilter,
): string[] {
  const seen = new Set<string>();
  for (const dataset of Object.values(content.datasets)) {
    const index = columnIndex(dataset, filter.field);
    if (index < 0) continue;
    for (const row of dataset.rows) {
      const value = row[index];
      if (value === null || value === undefined || value === "") continue;
      seen.add(String(value));
    }
  }
  return [...seen];
}

/** The state a dashboard opens with: each filter's default, if it has one. */
export function initialFilterState(content: DashboardContent): FilterState {
  const state: FilterState = {};
  for (const filter of content.filters ?? []) {
    if (filter.default) state[filter.id] = filter.default;
  }
  return state;
}

/** The dataset's rows that pass every filter whose field the dataset has. */
export function filteredRows(
  dataset: Dataset,
  filters: readonly DashboardFilter[] | undefined,
  state: FilterState,
): CellValue[][] {
  const active = (filters ?? [])
    .map((filter) => ({
      filter,
      index: columnIndex(dataset, filter.field),
      value:
        filter.type === "search"
          ? (state[filter.id]?.trim() ?? "")
          : (state[filter.id] ?? ""),
    }))
    .filter((entry) => entry.index >= 0 && entry.value !== "");
  if (active.length === 0) return dataset.rows;
  return dataset.rows.filter((row) =>
    active.every(({ filter, index, value }) => {
      const cell = row[index];
      if (cell === null || cell === undefined) return false;
      return filter.type === "search"
        ? String(cell).toLowerCase().includes(value.toLowerCase())
        : String(cell) === value;
    }),
  );
}

function numeric(value: CellValue | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

/** Rows combined the way the widget asks. `count` counts rows; the rest skip non-numbers. */
export function aggregateValues(
  values: readonly (CellValue | undefined)[],
  how: Aggregate = "sum",
): number | null {
  if (how === "count") return values.length;
  const numbers = values
    .map(numeric)
    .filter((value): value is number => value !== null);
  if (numbers.length === 0) return null;
  switch (how) {
    case "avg":
      return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    case "min":
      return Math.min(...numbers);
    case "max":
      return Math.max(...numbers);
    case "first":
      return numbers[0] ?? null;
    case "last":
      return numbers.at(-1) ?? null;
    default:
      return numbers.reduce((sum, value) => sum + value, 0);
  }
}

export type ChartData = {
  labels: string[];
  series: { name: string; values: (number | null)[] }[];
};

/**
 * Labels from the x column (first-seen order), one series per y column, rows sharing a label
 * combined. With `seriesBy`, the first y column is split into one series per value of that column.
 */
export function chartData(
  widget: ChartWidget,
  dataset: Dataset,
  rows: CellValue[][],
): ChartData {
  const x = columnIndex(dataset, widget.x);
  const labels: string[] = [];
  const position = new Map<string, number>();
  for (const row of rows) {
    const label = String(row[x] ?? "");
    if (!position.has(label)) {
      position.set(label, labels.length);
      labels.push(label);
    }
  }
  const how = widget.aggregate ?? "sum";
  const collect = (
    valueIndex: number,
    keep: (row: CellValue[]) => boolean,
  ): (number | null)[] => {
    const buckets: CellValue[][] = labels.map(() => []);
    for (const row of rows) {
      if (!keep(row)) continue;
      const at = position.get(String(row[x] ?? ""));
      if (at !== undefined) buckets[at]?.push(row[valueIndex] ?? null);
    }
    return buckets.map((bucket) =>
      bucket.length === 0 ? null : aggregateValues(bucket, how),
    );
  };
  if (widget.seriesBy) {
    const by = columnIndex(dataset, widget.seriesBy);
    const value = columnIndex(dataset, widget.y[0] as string);
    const names: string[] = [];
    for (const row of rows) {
      const name = String(row[by] ?? "");
      if (!names.includes(name)) names.push(name);
    }
    return {
      labels,
      series: names.map((name) => ({
        name,
        values: collect(value, (row) => String(row[by] ?? "") === name),
      })),
    };
  }
  return {
    labels,
    series: widget.y.map((key) => ({
      name: columnOf(dataset, key)?.label ?? key,
      values: collect(columnIndex(dataset, key), () => true),
    })),
  };
}

export type MetricData = {
  value: number | null;
  /** The figure compared against: the previous row's, or the compare column's. */
  compareValue: number | null;
  /** (value - compareValue) / |compareValue|, when both are there and the base isn't zero. */
  change: number | null;
};

export function metricData(
  widget: MetricWidget,
  dataset: Dataset,
  rows: CellValue[][],
): MetricData {
  const index = columnIndex(dataset, widget.value);
  const how = widget.aggregate ?? "sum";
  let value: number | null;
  let compareValue: number | null = null;
  if (widget.compare === "previous") {
    // The last two values of the column, after rows sharing an x would have been combined: here,
    // rows in order, so "last month against the month before" for a monthly dataset.
    const groups = groupedByFirstColumn(rows, index, how);
    value = groups.at(-1) ?? null;
    compareValue = groups.at(-2) ?? null;
  } else {
    value = aggregateValues(
      rows.map((row) => row[index] ?? null),
      how,
    );
    if (widget.compareField) {
      const other = columnIndex(dataset, widget.compareField);
      compareValue = aggregateValues(
        rows.map((row) => row[other] ?? null),
        how,
      );
    }
  }
  const change =
    value !== null && compareValue !== null && compareValue !== 0
      ? (value - compareValue) / Math.abs(compareValue)
      : null;
  return { value, compareValue, change };
}

/**
 * The column's values grouped by the dataset's first column (its natural key, such as the month),
 * in first-seen order. A dataset with one row per month and region gives one total per month.
 */
function groupedByFirstColumn(
  rows: CellValue[][],
  index: number,
  how: Aggregate,
): number[] {
  const order: string[] = [];
  const buckets = new Map<string, CellValue[]>();
  for (const row of rows) {
    const key = String(row[0] ?? "");
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)?.push(row[index] ?? null);
  }
  return order
    .map((key) => aggregateValues(buckets.get(key) ?? [], how))
    .filter((value): value is number => value !== null);
}

export type ProgressData = {
  labels: string[];
  values: number[];
  targets: number[];
};

export function progressData(
  widget: ProgressWidget,
  dataset: Dataset,
  rows: CellValue[][],
): ProgressData {
  const x = columnIndex(dataset, widget.x);
  const value = columnIndex(dataset, widget.value);
  const target = columnIndex(dataset, widget.target);
  const out: ProgressData = { labels: [], values: [], targets: [] };
  for (const row of rows) {
    out.labels.push(String(row[x] ?? ""));
    out.values.push(numeric(row[value]) ?? 0);
    out.targets.push(numeric(row[target]) ?? 0);
  }
  return out;
}

export type TableData = { columns: Column[]; rows: CellValue[][] };

export function tableData(
  widget: TableWidget,
  dataset: Dataset,
  rows: CellValue[][],
): TableData {
  const keys = widget.columns ?? dataset.columns.map((column) => column.key);
  const indexes = keys.map((key) => columnIndex(dataset, key));
  const columns = indexes
    .map((index) => dataset.columns[index])
    .filter((column): column is Column => column !== undefined);
  let picked = rows.map((row) => indexes.map((index) => row[index] ?? null));
  if (widget.sort) {
    const at = keys.indexOf(widget.sort.field);
    const type = columns[at]?.type;
    const direction = widget.sort.direction === "desc" ? -1 : 1;
    picked = picked
      .map((row, position) => ({ row, position }))
      .sort(
        (a, b) =>
          direction *
            compareKeys(sortKey(a.row[at], type), sortKey(b.row[at], type)) ||
          a.position - b.position,
      )
      .map(({ row }) => row);
  }
  if (widget.limit) picked = picked.slice(0, widget.limit);
  return { columns, rows: picked };
}
