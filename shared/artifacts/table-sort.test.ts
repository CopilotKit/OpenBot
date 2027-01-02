import { expect, test } from "bun:test";
import { tableData } from "./dashboard-data";
import type { Dataset, TableWidget } from "./kinds";

test("dashboard tables keep missing values after data even when sorting descending", () => {
  const dataset: Dataset = {
    columns: [{ key: "revenue", label: "Revenue", type: "number" }],
    rows: [[null], [2], [""], [10], ["unknown"]],
  };
  const widget: TableWidget = {
    id: "revenue",
    type: "table",
    dataset: "sales",
    sort: { field: "revenue", direction: "desc" },
  };
  expect(tableData(widget, dataset, dataset.rows).rows).toEqual([
    [10],
    [2],
    ["unknown"],
    [null],
    [""],
  ]);
});
