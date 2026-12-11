import { createRoot } from "react-dom/client";
import { CHART_DATA, elementFor } from "./whole-load-copy.page";

/** A chart drawn from all of Recharts, loaded with `import()`. */
export async function draw() {
  const Recharts = await import("recharts");
  createRoot(elementFor("loaded-whole")).render(
    <Recharts.BarChart
      width={300}
      height={200}
      data={CHART_DATA}
      accessibilityLayer
    >
      <Recharts.Bar dataKey="value" isAnimationActive={false} />
    </Recharts.BarChart>,
  );
}
