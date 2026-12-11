import { createRoot } from "react-dom/client";
import { Bar, BarChart } from "recharts";
import { CHART_DATA, elementFor } from "./whole-load-copy.page";

/** A chart drawn from Recharts imported by name. */
export function draw() {
  createRoot(elementFor("by-name")).render(
    <BarChart width={300} height={200} data={CHART_DATA} accessibilityLayer>
      <Bar dataKey="value" isAnimationActive={false} />
    </BarChart>,
  );
}
