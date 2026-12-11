import { describe, expect, test } from "bun:test";
import {
  chartData,
  filteredRows,
  filterOptions,
  metricData,
  progressData,
  tableData,
} from "./dashboard-data";
import { EXAMPLE_DASHBOARD } from "./examples";
import { formatChange, formatValue } from "./format";
import type {
  ChartWidget,
  MetricWidget,
  ProgressWidget,
  TableWidget,
} from "./kinds";

const { datasets, filters = [], widgets } = EXAMPLE_DASHBOARD;
const monthly = datasets.monthly as NonNullable<typeof datasets.monthly>;
const reps = datasets.reps as NonNullable<typeof datasets.reps>;
const widget = <T>(id: string) => widgets.find((entry) => entry.id === id) as T;

describe("the sales dashboard's figures", () => {
  test("bookings for the half sum every month and region", () => {
    const data = metricData(
      widget<MetricWidget>("total_bookings"),
      monthly,
      monthly.rows,
    );
    // Americas 3,035,000 + EMEA 1,715,000.
    expect(data.value).toBe(4_750_000);
  });

  test("latest month against the month before, across regions", () => {
    const data = metricData(
      widget<MetricWidget>("june_bookings"),
      monthly,
      monthly.rows,
    );
    expect(data.value).toBe(960_000);
    expect(data.compareValue).toBe(895_000);
    expect(data.change).toBeCloseTo(0.0726, 3);
  });

  test("bookings against target", () => {
    const data = metricData(
      widget<MetricWidget>("vs_target"),
      monthly,
      monthly.rows,
    );
    expect(data.compareValue).toBe(4_390_000);
    expect(data.change).toBeCloseTo(0.082, 3);
  });

  test("a line chart combines regions per month, one series per column", () => {
    const data = chartData(widget<ChartWidget>("trend"), monthly, monthly.rows);
    expect(data.labels).toEqual(["Jan", "Feb", "Mar", "Apr", "May", "Jun"]);
    expect(data.series.map((line) => line.name)).toEqual([
      "Bookings",
      "Target",
    ]);
    expect(data.series[0]?.values[0]).toBe(630_000);
  });

  test("seriesBy splits bookings into one series per region", () => {
    const data = chartData(
      widget<ChartWidget>("by_region"),
      monthly,
      monthly.rows,
    );
    expect(data.series.map((line) => line.name)).toEqual(["Americas", "EMEA"]);
    expect(data.series[1]?.values).toEqual([
      220_000, 260_000, 240_000, 310_000, 335_000, 350_000,
    ]);
  });

  test("the region filter narrows every widget whose dataset has a region", () => {
    const filter = filters[0];
    if (!filter) throw new Error("fixture moved");
    expect(filterOptions(EXAMPLE_DASHBOARD, filter)).toEqual([
      "Americas",
      "EMEA",
    ]);
    const emea = filteredRows(monthly, filters, { region: "EMEA" });
    expect(emea).toHaveLength(6);
    expect(
      metricData(widget<MetricWidget>("total_bookings"), monthly, emea).value,
    ).toBe(1_715_000);
    // A filter never changes the stored content.
    expect(monthly.rows).toHaveLength(12);
    expect(filteredRows(monthly, filters, {})).toBe(monthly.rows);
  });

  test("quota attainment and the sorted leaderboard", () => {
    const progress = progressData(
      widget<ProgressWidget>("quota"),
      reps,
      reps.rows,
    );
    expect(progress.labels[2]).toBe("Sam Rivera");
    expect(progress.targets[2]).toBe(1_000_000);
    const table = tableData(widget<TableWidget>("reps_table"), reps, reps.rows);
    expect(table.rows.map((row) => row[0])).toEqual([
      "Sam Rivera",
      "Avery Chen",
      "Jordan Patel",
      "Lena Fischer",
      "Noor Haddad",
      "Tomás Silva",
    ]);
  });
});

describe("figures are written the same everywhere", () => {
  test("currency, percent, compact, dates and changes", () => {
    const locale = "en-US";
    expect(formatValue(18_400_000, { format: "currency", locale })).toBe(
      "$18,400,000",
    );
    expect(formatValue(1_250_000, { format: "compact", locale })).toBe("1.3M");
    expect(formatValue(0.021, { format: "percent", decimals: 1, locale })).toBe(
      "2.1%",
    );
    expect(formatValue(1.18, { format: "percent", locale })).toBe("118%");
    expect(formatValue("2026-11-20", { format: "date", locale })).toBe(
      "Nov\u00A020,\u00A02026",
    );
    expect(formatValue(true, { format: "boolean" })).toBe("Yes");
    expect(formatValue(null)).toBe("");
    expect(formatChange(0.14, locale)).toBe("+14%");
    expect(formatChange(-0.004, locale)).toBe("−0.4%");
  });

  test("a bad currency code is written as the number, not an error", () => {
    expect(formatValue(12, { format: "currency", currency: "ZZZZ" })).toBe(
      "12",
    );
  });
});
