/** The chart a Bot draws in shared-chart-browser.test.tsx, the same for each way it is read. */
export const CHART_CALL = "call-chart-1";
export const CHART_ARGS = JSON.stringify({
  title: "Sales by region",
  basis: "given",
  points: [
    { label: "North", value: 12 },
    { label: "South", value: 7 },
    { label: "East", value: 9 },
    { label: "West", value: 4 },
  ],
});
export const CHART_DRAWN = "The bar chart is now on screen for the person.";
