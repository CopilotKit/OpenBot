import { expect, test } from "bun:test";
import { filteredRows } from "./dashboard-data";
import type { DashboardFilter, Dataset } from "./kinds";

test("select filters match the exact value shown in the menu", () => {
  const dataset: Dataset = {
    columns: [{ key: "status", label: "Status", type: "text" }],
    rows: [[" Review "], ["Review"], [" "]],
  };
  const filter: DashboardFilter = {
    id: "status",
    type: "select",
    field: "status",
    label: "Status",
  };
  expect(filteredRows(dataset, [filter], { status: " Review " })).toEqual([
    [" Review "],
  ]);
  expect(filteredRows(dataset, [filter], { status: " " })).toEqual([[" "]]);
  expect(
    filteredRows(dataset, [{ ...filter, type: "search" }], {
      status: " review ",
    }),
  ).toEqual([[" Review "], ["Review"]]);
});
