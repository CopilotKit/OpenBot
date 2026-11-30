import type {
  Aggregate,
  CellValue,
  ChartWidget,
  DashboardContent,
  DashboardFilter,
  Dataset,
  MetricWidget,
  ProgressWidget,
  TableWidget,
} from "@openbot/shared/artifacts/kinds";
import type { ChartData } from "./renderers/chart";

/**
 * A dashboard's datasets turned into what its widgets show, as kinds.ts defines it: filters narrow
 * the rows (never the data), rows sharing a label are combined by the widget's aggregate (sum unless
 * it says otherwise; count counts rows), and `seriesBy` splits one value column into a series per
 * value of another.
 *
 * SEAM. The kinds slice's dashboard renderer computes the same; at the fuse both read one module.
 */

/** The rows of a dataset that pass the filters' default values. */
export function filteredRows(
  dataset: Dataset,
  filters: DashboardFilter[] | undefined,
): CellValue[][] {
  const active = (filters ?? []).filter(
    (filter) => filter.default !== undefined && filter.default !== "",
  );
  if (active.length === 0) return dataset.rows;
  return dataset.rows.filter((row) =>
    active.every((filter) => {
      const at = dataset.columns.findIndex(
        (column) => column.key === filter.field,
      );
      if (at === -1) return true;
      const cell = row[at];
      const wanted = String(filter.default);
      if (filter.type === "search") {
        return String(cell ?? "")
          .toLowerCase()
          .includes(wanted.toLowerCase());
      }
      return String(cell ?? "") === wanted;
    }),
  );
}

/** What the filters are set to, said in a line for paper: "Region: EMEA · Stage: All". */
export function filterLine(
  filters: DashboardFilter[] | undefined,
): string | null {
  if (!filters || filters.length === 0) return null;
  return filters
    .map((filter) => {
      if (filter.default === undefined || filter.default === "") {
        return `${filter.label}: All`;
      }
      return filter.type === "search"
        ? `${filter.label}: contains "${filter.default}"`
        : `${filter.label}: ${filter.default}`;
    })
    .join(" · ");
}

function numeric(value: CellValue | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Combine values the way a widget's aggregate says. Null when there is nothing to combine. */
export function aggregate(
  values: (CellValue | undefined)[],
  how: Aggregate = "sum",
): number | null {
  if (how === "count") return values.length;
  const numbers = values.map(numeric).filter((value) => value !== null);
  if (how === "first") return numbers[0] ?? null;
  if (how === "last") return numbers.at(-1) ?? null;
  if (numbers.length === 0) return null;
  switch (how) {
    case "avg":
      return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    case "min":
      return Math.min(...numbers);
    case "max":
      return Math.max(...numbers);
    default:
      return numbers.reduce((sum, value) => sum + value, 0);
  }
}

function columnIndex(dataset: Dataset, key: string | undefined): number {
  return key === undefined
    ? -1
    : dataset.columns.findIndex((column) => column.key === key);
}

function label(value: CellValue | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

/** A bar, line, area or pie widget's series. Labels keep the order they first appear in. */
export function chartData(
  widget: ChartWidget,
  dataset: Dataset,
  rows: CellValue[][],
): ChartData {
  const x = columnIndex(dataset, widget.x);
  const labels: string[] = [];
  const groups = new Map<string, CellValue[][]>();
  for (const row of rows) {
    const key = label(row[x]);
    if (!groups.has(key)) {
      groups.set(key, []);
      labels.push(key);
    }
    groups.get(key)?.push(row);
  }
  const first = widget.y[0] as string;
  const valueColumn = dataset.columns.find((column) => column.key === first);
  let series: ChartData["series"];
  if (widget.seriesBy) {
    const by = columnIndex(dataset, widget.seriesBy);
    const y = columnIndex(dataset, first);
    const names: string[] = [];
    for (const row of rows) {
      const name = label(row[by]);
      if (!names.includes(name)) names.push(name);
    }
    series = names.map((name) => ({
      name,
      values: labels.map((key) =>
        aggregate(
          (groups.get(key) ?? [])
            .filter((row) => label(row[by]) === name)
            .map((row) => row[y]),
          widget.aggregate,
        ),
      ),
    }));
  } else {
    series = widget.y.map((field) => {
      const y = columnIndex(dataset, field);
      return {
        name:
          dataset.columns.find((column) => column.key === field)?.label ??
          field,
        values: labels.map((key) =>
          aggregate(
            (groups.get(key) ?? []).map((row) => row[y]),
            widget.aggregate,
          ),
        ),
      };
    });
  }
  const columnFormat =
    valueColumn?.type === "currency" || valueColumn?.type === "percent"
      ? valueColumn.type
      : undefined;
  return {
    chart: widget.type,
    labels,
    series: widget.type === "pie" ? series.slice(0, 1) : series,
    stacked: widget.stacked,
    horizontal: widget.horizontal,
    format: widget.format ?? columnFormat,
    currency: widget.currency ?? valueColumn?.currency,
    decimals: widget.decimals ?? valueColumn?.decimals,
  };
}

/** A progress widget: each row's value against its target. */
export function progressData(
  widget: ProgressWidget,
  dataset: Dataset,
  rows: CellValue[][],
): ChartData {
  const x = columnIndex(dataset, widget.x);
  const value = columnIndex(dataset, widget.value);
  const target = columnIndex(dataset, widget.target);
  const column = dataset.columns[value];
  return {
    chart: "progress",
    labels: rows.map((row) => label(row[x])),
    series: [
      {
        name: column?.label ?? widget.value,
        values: rows.map((row) => numeric(row[value])),
      },
    ],
    targets: rows.map((row) => numeric(row[target]) ?? 0),
    format:
      widget.format ??
      (column?.type === "currency" || column?.type === "percent"
        ? column.type
        : undefined),
    currency: widget.currency ?? column?.currency,
    decimals: widget.decimals ?? column?.decimals,
  };
}

/** A metric widget's figure, and its change when it compares. */
export function metricData(
  widget: MetricWidget,
  dataset: Dataset,
  rows: CellValue[][],
): { value: number | null; change?: number; label: string } {
  const at = columnIndex(dataset, widget.value);
  const column = dataset.columns[at];
  const label = widget.title ?? column?.label ?? widget.value;
  const values = rows.map((row) => row[at]);
  if (widget.compare === "previous") {
    const last = numeric(values.at(-1));
    const before = numeric(values.at(-2));
    return {
      label,
      value: last,
      change:
        last !== null && before !== null && before !== 0
          ? (last - before) / Math.abs(before)
          : undefined,
    };
  }
  const value = aggregate(values, widget.aggregate);
  if (widget.compareField) {
    const against = columnIndex(dataset, widget.compareField);
    const base = aggregate(
      rows.map((row) => row[against]),
      widget.aggregate,
    );
    return {
      label,
      value,
      change:
        value !== null && base !== null && base !== 0
          ? (value - base) / Math.abs(base)
          : undefined,
    };
  }
  return { label, value };
}

/** A table widget's columns and rows: the columns it names, sorted, cut to its limit. */
export function tableData(
  widget: TableWidget,
  dataset: Dataset,
  rows: CellValue[][],
) {
  const keys = widget.columns ?? dataset.columns.map((column) => column.key);
  const columns = keys
    .map((key) => dataset.columns.find((column) => column.key === key))
    .filter((column) => column !== undefined);
  const indexes = columns.map((column) => dataset.columns.indexOf(column));
  let ordered = rows;
  if (widget.sort) {
    const by = columnIndex(dataset, widget.sort.field);
    const direction = widget.sort.direction === "desc" ? -1 : 1;
    const type = dataset.columns[by]?.type ?? "text";
    ordered = [...rows].sort(
      (a, b) => compare(a[by] ?? null, b[by] ?? null, type) * direction,
    );
  }
  const limited = widget.limit ? ordered.slice(0, widget.limit) : ordered;
  return {
    columns,
    rows: limited.map((row) => indexes.map((index) => row[index] ?? null)),
    total: rows.length,
  };
}

function compare(a: CellValue, b: CellValue, type: string): number {
  if (a === null || a === "") return b === null || b === "" ? 0 : 1;
  if (b === null || b === "") return -1;
  if (type === "date" || type === "datetime") {
    return Date.parse(String(a)) - Date.parse(String(b));
  }
  const left = numeric(a);
  const right = numeric(b);
  if (left !== null && right !== null) return left - right;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** Where a dashboard's figures came from, once each, from every dataset its widgets read. */
export function dashboardProvenance(content: DashboardContent) {
  const used = new Set(
    content.widgets.flatMap((widget) =>
      widget.type === "text" ? [] : [widget.dataset],
    ),
  );
  const sources = new Map<string, { title: string; url?: string }>();
  const asOf = new Set<string>();
  for (const key of used) {
    const dataset = content.datasets[key];
    for (const source of dataset?.sources ?? []) {
      sources.set(`${source.title}|${source.url ?? ""}`, source);
    }
    if (dataset?.asOf) asOf.add(dataset.asOf);
  }
  return {
    sources: [...sources.values()],
    asOf: asOf.size > 0 ? [...asOf].join(", ") : undefined,
  };
}
