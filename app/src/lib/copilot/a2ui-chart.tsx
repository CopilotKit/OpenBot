import { standardUI } from "@copilotkit/react-core/v2/generative-ui";
import {
  type FormatOptions,
  formatCompact,
  formatValue,
} from "@openbot/shared/artifacts/format";
import {
  type ComponentType,
  lazy,
  memo,
  type ReactElement,
  Suspense,
  type SVGProps,
  useEffect,
  useRef,
  useState,
} from "react";
import { seriesColour } from "@/components/gallery/palette";
import { byPosition } from "@/components/gallery/positions";

/** The standard Chart's props, as CopilotKit's chart schema declares them. */
export type ChartProps = {
  chartType?: "bar" | "line" | "area" | "scatter" | "pie" | "donut";
  data?: Record<string, unknown>[];
  xKey?: string;
  series?: (string | { key: string; label?: string; color?: string })[];
  stacked?: boolean;
  layout?: "vertical" | "horizontal";
  yAxis?: { label?: string; min?: number; max?: number; width?: number };
  showDots?: boolean;
  barRadius?: number;
  innerRadius?: number | string;
  outerRadius?: number | string;
  startAngle?: number;
  endAngle?: number;
  cornerRadius?: number;
  paddingAngle?: number;
  showLabelLines?: boolean;
  height?: number;
  showLegend?: boolean;
  showGrid?: boolean;
  showTooltip?: boolean;
  showValueLabels?: boolean;
  format?: "number" | "currency" | "percent";
  currency?: string;
  title?: string;
};
type Row = Record<string, unknown>;
type Series = { key: string; label: string; colour: string };

/**
 * What a Bot is told a Chart is, in place of the standard words: the standard sentence, then when to
 * use which shape, from Power BI's, Tableau's and Looker's guidance (bars compare and rank, lines
 * show change over time, a horizontal bar holds long names). This is a prompt, written for a model.
 */
export const CHART_DESCRIPTION =
  'A bar, line, area, scatter, pie or donut chart. "data" is a list of objects. "xKey" is the field of the category. "series" are the value fields. Bars compare and rank: for a ranking or long category names use chartType "bar" with layout "horizontal" and the rows sorted largest first. A line shows change over time, its rows in time order. Values are raw numbers; set "format" and "currency" and the chart writes $1.5M, 42% and so on. Bar values always start at zero.';

const DEFAULT_HEIGHT = 240;

/**
 * The widest a bar is drawn. Without it, two bars in a wide panel were each half the panel wide. A
 * column is as wide as the gallery's widest (`max-w-12`, 48px); a bar lying down as tall as a row of
 * text.
 */
export const MAX_COLUMN_WIDTH = 48;
export const MAX_BAR_HEIGHT = 20;

/** The type the axes are set in: the app's small text. */
const TICK_FONT_SIZE = 12;
const TICK_FONT = `${TICK_FONT_SIZE}px "Figtree Variable", ui-sans-serif, system-ui, sans-serif`;

/** The category column of a horizontal chart never takes more than this of a narrow panel. */
const MAX_LABEL_COLUMN = 168;
const MIN_LABEL_COLUMN = 40;

/** Hides an element on screen. Screen readers still read it. */
const VISUALLY_HIDDEN = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

/**
 * The series of a chart, each with a key, a label and a colour, in the order the Bot gave them.
 * Without series, every number field of the first row but the category. A series' colour is the
 * gallery's series colour at its place, so a series reads the same in either kind of chart; a colour
 * the Bot names is kept.
 */
export function chartSeries(
  series: ChartProps["series"],
  data: readonly Row[],
  xKey: string | undefined,
): Series[] {
  const first = data[0];
  const entries =
    (series === undefined || series.length === 0) && first !== undefined
      ? Object.keys(first).filter(
          (key) => key !== xKey && typeof first[key] === "number",
        )
      : (series ?? []);
  return entries.map((item, index) => {
    const entry = typeof item === "string" ? { key: item } : item;
    const label = "label" in entry && entry.label ? entry.label : entry.key;
    const named = "color" in entry ? entry.color?.trim() : undefined;
    return {
      key: entry.key,
      label,
      colour: named ? namedColour(named) : seriesColour(index),
    };
  });
}

/** A colour token the standard catalog knows, else the CSS colour as written. */
function namedColour(colour: string): string {
  const tokens: Record<string, string> = {
    success: "var(--success)",
    danger: "var(--destructive)",
    warning: "var(--warning)",
    caution: "var(--warning)",
    secondary: "var(--muted-foreground)",
    tertiary: "var(--muted-foreground)",
    default: "var(--foreground)",
    primary: "var(--foreground)",
  };
  return tokens[colour] ?? colour;
}

function figureOptions(props: ChartProps): FormatOptions {
  return { format: props.format ?? "number", currency: props.currency };
}

function isFigure(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * A figure where room is short: an axis tick or a value label. Compact keeps one decimal, as an
 * artifact's chart does ($1.5M, $10.2M); CopilotKit's Chart kept none, so $1.5M read "$2M" and
 * $4.58M "$5M", a third off on a bar a person reads as exact.
 */
export function shortFigure(value: unknown, options: FormatOptions): string {
  if (!isFigure(value))
    return value === undefined || value === null ? "" : String(value);
  return formatCompact(value, options);
}

/** The exact figure, for the tooltip and the table a screen reader is given. */
export function exactFigure(value: unknown, options: FormatOptions): string {
  if (!isFigure(value))
    return value === undefined || value === null ? "" : String(value);
  return formatValue(value, options);
}

/** Whether the rows hold a value below zero in any of the series. */
function hasNegative(data: readonly Row[], series: Series[]): boolean {
  return data.some((row) =>
    series.some((item) => {
      const value = row[item.key];
      return typeof value === "number" && value < 0;
    }),
  );
}

/**
 * The value axis' range. A bar or an area is read by its length from zero, so its axis starts at
 * zero whatever the Bot asked: Recharts' "auto" started one at the smallest bar and drew a 23% rise
 * as fivefold. A line may start where its data does.
 */
export function valueDomain(
  props: ChartProps,
  data: readonly Row[],
  series: Series[],
): [number | "auto", number | "auto"] {
  const chartType = props.chartType ?? "bar";
  const max = props.yAxis?.max ?? "auto";
  if (chartType === "bar" || chartType === "area") {
    if (hasNegative(data, series))
      return [Math.min(props.yAxis?.min ?? 0, 0) || "auto", max];
    return [Math.min(props.yAxis?.min ?? 0, 0), max];
  }
  return [props.yAxis?.min ?? "auto", max];
}

let measuring: CanvasRenderingContext2D | null | undefined;

/** The width of a label in the axis type, in pixels; a fair guess where there is no canvas. */
function labelWidth(text: string): number {
  if (measuring === undefined) {
    try {
      measuring =
        typeof document === "undefined"
          ? null
          : document.createElement("canvas").getContext("2d");
    } catch {
      measuring = null;
    }
  }
  if (measuring) {
    measuring.font = TICK_FONT;
    const width = measuring.measureText(text).width;
    if (width > 0) return width;
  }
  return text.length * TICK_FONT_SIZE * 0.58;
}

/**
 * The width of the category column of a horizontal chart: its longest label on one line, within
 * bounds. CopilotKit's Chart gave it a fixed 96px and Recharts wrapped any label wider than that,
 * so "North America" broke over two lines beside one bar.
 */
export function categoryColumnWidth(labels: readonly string[]): number {
  const widest = labels.reduce(
    (most, label) => Math.max(most, labelWidth(label)),
    0,
  );
  // A tenth to spare: a measure taken before Figtree loaded is of a face that may be narrower.
  return Math.round(
    Math.min(Math.max(widest * 1.1 + 12, MIN_LABEL_COLUMN), MAX_LABEL_COLUMN),
  );
}

/**
 * The most a category label may take before it is cut: the widest column, less its gap. A label is
 * cut only for being longer than any column, never against the column of the moment. When it was
 * cut against that, a column measured in the fallback face before Figtree loaded cut "North America"
 * to "North Ameri…" once the ticks were drawn again in Figtree (WebKit on Linux, CI, 2026-12-07).
 */
const LABEL_ROOM = MAX_LABEL_COLUMN - 8;

/** A label cut to fit `room`, with an ellipsis, when it does not. */
function fitted(text: string, room: number): string {
  if (labelWidth(text) <= room) return text;
  let end = text.length;
  while (end > 1 && labelWidth(`${text.slice(0, end)}…`) > room) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

type TickProps = SVGProps<SVGTextElement> & {
  payload?: { value?: unknown };
};

/**
 * A category label of a horizontal chart, on one line, right-aligned to its bar. A label longer than
 * the column is cut with an ellipsis, and its whole name is its tooltip.
 */
function CategoryTick({
  x,
  y,
  payload,
  room,
}: TickProps & { room: number }): ReactElement {
  const label = String(payload?.value ?? "");
  const shown = fitted(label, room);
  return (
    <text
      data-category-tick=""
      dy="0.355em"
      fill="var(--muted-foreground)"
      fontSize={TICK_FONT_SIZE}
      textAnchor="end"
      x={x}
      y={y}
    >
      {shown !== label ? <title>{label}</title> : null}
      {shown}
    </text>
  );
}

type BarLabelProps = {
  viewBox?: { x?: number; y?: number; width?: number; height?: number };
  value?: unknown;
  text: (value: unknown) => string;
};

/**
 * The figure of a bar lying down, just past the end of the bar that points right: the bar's own end
 * when it is above zero, the zero line when it is below. Recharts' "right" puts a figure past a bar
 * below zero at its left end, into the category column, where "-$12.3M" sat over "Outbound SDR"
 * (staging, 2026-12-07). ECharts' bar-negative example and LibreOffice's "near axis, other side"
 * place it the same way.
 */
function HorizontalBarLabel({
  viewBox,
  value,
  text,
}: BarLabelProps): ReactElement | null {
  const shown = text(value);
  if (!shown || !viewBox) return null;
  const { x = 0, y = 0, width = 0, height = 0 } = viewBox;
  return (
    <text
      className="recharts-label"
      dominantBaseline="central"
      fill="var(--muted-foreground)"
      fontSize={11}
      textAnchor="start"
      x={Math.max(x, x + width) + 6}
      y={y + height / 2}
    >
      {shown}
    </text>
  );
}

/**
 * The key of the chart, drawn as the gallery draws its own: a small swatch and the name, in muted
 * text, in the order the Bot gave the series. Recharts' own legend sorts its entries by name, so a
 * chart of [Q3, Q2] listed Q2 first, the other way round from its bars.
 */
function ChartLegend({
  items,
}: {
  items: { label: string; colour: string }[];
}) {
  return (
    <ul
      className="mt-3 flex flex-wrap gap-x-4 gap-y-1"
      data-slot="chart-legend"
    >
      {byPosition(items).map(({ item, key }) => (
        <li className="flex items-center gap-1.5 text-xs" key={key}>
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: item.colour }}
          />
          <span className="text-muted-foreground">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** The tooltip, a surface beside what opened it: the popover's colours, border and shadow. */
const TOOLTIP_STYLE = {
  contentStyle: {
    background: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
    borderRadius: "calc(var(--radius) * 0.8)",
    boxShadow:
      "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
    fontSize: 12,
    padding: "6px 10px",
  },
  labelStyle: { color: "var(--popover-foreground)", fontWeight: 500 },
  itemStyle: { padding: 0 },
  cursor: { fill: "var(--muted)", opacity: 0.6 },
} as const;

type Recharts = typeof import("recharts");

function cartesianChartOf(R: Recharts, chartType: string) {
  switch (chartType) {
    case "line":
      return R.LineChart;
    case "area":
      return R.AreaChart;
    case "scatter":
      return R.ScatterChart;
    default:
      return R.BarChart;
  }
}

/**
 * Draws again once the axis type has loaded. Labels are measured in it, and until Figtree has
 * loaded a measure is of the fallback face, so the category column is measured again in Figtree.
 */
function useFontsLoaded(): number {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (!fonts) return;
    let live = true;
    const again = () => {
      if (live) setLoaded((count) => count + 1);
    };
    fonts.addEventListener("loadingdone", again);
    // Asks for the face itself: a canvas measure does not load it.
    fonts.load(TICK_FONT).then(again, again);
    return () => {
      live = false;
      fonts.removeEventListener("loadingdone", again);
    };
  }, []);
  return loaded;
}

/** The chart, built from the Recharts module once it has loaded. */
function createRechartsChart(R: Recharts) {
  return memo(function RechartsChart({ props }: { props: ChartProps }) {
    useFontsLoaded();
    const data = (props.data ?? []) as Row[];
    const chartType = props.chartType ?? "bar";
    const series = chartSeries(props.series, data, props.xKey);
    const options = figureOptions(props);
    const short = (value: unknown) => shortFigure(value, options);
    const exact = (value: unknown) => exactFigure(value, options);
    const showLegend = (props.showLegend ?? true) && series.length > 1;
    const showGrid = props.showGrid ?? true;
    const showTooltip = props.showTooltip ?? true;
    const height = props.height ?? DEFAULT_HEIGHT;
    const axisTick = {
      fontSize: TICK_FONT_SIZE,
      fill: "var(--muted-foreground)",
    };
    const tooltip = showTooltip ? (
      <R.Tooltip
        formatter={(value: unknown) => exact(value)}
        {...TOOLTIP_STYLE}
      />
    ) : null;

    if (chartType === "pie" || chartType === "donut") {
      const first = series[0];
      const nameKey = props.xKey ?? "name";
      return (
        <>
          <R.ResponsiveContainer
            height={height}
            initialDimension={{ width: 320, height }}
            width="100%"
          >
            <R.PieChart>
              {first ? (
                <R.Pie
                  cornerRadius={props.cornerRadius}
                  data={data}
                  dataKey={first.key}
                  endAngle={props.endAngle ?? -270}
                  innerRadius={
                    props.innerRadius ?? (chartType === "donut" ? "55%" : 0)
                  }
                  isAnimationActive={false}
                  label={
                    props.showValueLabels
                      ? ({ value }: { value?: unknown }) => short(value)
                      : undefined
                  }
                  labelLine={
                    props.showValueLabels
                      ? (props.showLabelLines ?? true)
                      : false
                  }
                  nameKey={nameKey}
                  outerRadius={props.outerRadius ?? "80%"}
                  paddingAngle={props.paddingAngle}
                  startAngle={props.startAngle ?? 90}
                  stroke="var(--card)"
                >
                  {byPosition(data).map(({ key }, index) => (
                    <R.Cell fill={seriesColour(index)} key={key} />
                  ))}
                </R.Pie>
              ) : null}
              {tooltip}
            </R.PieChart>
          </R.ResponsiveContainer>
          {(props.showLegend ?? true) && first ? (
            <ChartLegend
              items={data.map((row, index) => ({
                label: String(row[nameKey] ?? ""),
                colour: seriesColour(index),
              }))}
            />
          ) : null}
        </>
      );
    }

    const CartesianChart = cartesianChartOf(R, chartType);
    const stackId = props.stacked ? "stack" : undefined;
    const isHorizontal = props.layout === "horizontal";
    const xKey = props.xKey;
    const isNumericScatter =
      chartType === "scatter" &&
      xKey !== undefined &&
      data.length > 0 &&
      data.every(
        (row) => typeof row[xKey] === "number" && Number.isFinite(row[xKey]),
      );
    const domain = valueDomain(props, data, series);
    const categoryWidth = isHorizontal
      ? (props.yAxis?.width ??
        categoryColumnWidth(
          xKey ? data.map((row) => String(row[xKey] ?? "")) : [],
        ))
      : 0;
    const valueAxisLabel = props.yAxis?.label
      ? {
          value: props.yAxis.label,
          position: isHorizontal ? "insideBottom" : "insideLeft",
          angle: isHorizontal ? 0 : -90,
          fontSize: TICK_FONT_SIZE,
          fill: "var(--muted-foreground)",
        }
      : undefined;
    const valueLabel = !props.showValueLabels
      ? undefined
      : isHorizontal
        ? {
            content: (label: Omit<BarLabelProps, "text">) => (
              <HorizontalBarLabel {...label} text={short} />
            ),
          }
        : {
            position: "top",
            fontSize: 11,
            fill: "var(--muted-foreground)",
            formatter: (value: unknown) => short(value),
          };
    const dot = props.showDots ? { r: 3, strokeWidth: 0 } : false;
    const marks = series.map((item) => {
      const common = {
        dataKey: item.key,
        name: item.label,
        isAnimationActive: false,
      };
      switch (chartType) {
        case "line":
          return (
            <R.Line
              {...common}
              dot={dot ? { ...dot, fill: item.colour } : false}
              key={item.key}
              label={valueLabel as never}
              stroke={item.colour}
              strokeWidth={2}
              type="monotone"
            />
          );
        case "area":
          return (
            <R.Area
              {...common}
              dot={dot ? { ...dot, fill: item.colour } : false}
              fill={item.colour}
              fillOpacity={0.14}
              key={item.key}
              label={valueLabel as never}
              stackId={stackId}
              stroke={item.colour}
              strokeWidth={2}
              type="monotone"
            />
          );
        case "scatter":
          return <R.Scatter {...common} fill={item.colour} key={item.key} />;
        default:
          return (
            <R.Bar
              {...common}
              fill={item.colour}
              key={item.key}
              label={valueLabel as never}
              maxBarSize={isHorizontal ? MAX_BAR_HEIGHT : MAX_COLUMN_WIDTH}
              radius={
                stackId
                  ? 0
                  : (props.barRadius ??
                    (isHorizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]))
              }
              stackId={stackId}
            />
          );
      }
    });
    // Room after the longest bar for its figure.
    const rightMargin =
      props.showValueLabels && isHorizontal
        ? Math.ceil(
            Math.max(
              0,
              ...data.flatMap((row) =>
                series.map((item) => labelWidth(short(row[item.key]))),
              ),
            ),
          ) + 12
        : 12;
    const valueTicks = {
      tick: axisTick,
      tickLine: false,
      tickFormatter: (value: unknown) => short(value),
    };
    return (
      <>
        <R.ResponsiveContainer
          height={height}
          initialDimension={{ width: 320, height }}
          width="100%"
        >
          <CartesianChart
            data={data}
            layout={isHorizontal ? "vertical" : "horizontal"}
            margin={{ top: 8, right: rightMargin, bottom: 0, left: 0 }}
          >
            {showGrid ? (
              // Solid hairlines in the app's line colour, as the gallery's charts draw their guides.
              <R.CartesianGrid
                horizontal={!isHorizontal}
                stroke="var(--border)"
                vertical={isHorizontal}
              />
            ) : null}
            {isHorizontal ? (
              <>
                <R.XAxis
                  {...valueTicks}
                  axisLine={false}
                  domain={domain}
                  label={valueAxisLabel as never}
                  type="number"
                />
                <R.YAxis
                  axisLine={{ stroke: "var(--border)" }}
                  dataKey={xKey}
                  interval={0}
                  tick={(tick: TickProps) => (
                    <CategoryTick {...tick} room={LABEL_ROOM} />
                  )}
                  tickLine={false}
                  type={isNumericScatter ? "number" : "category"}
                  width={categoryWidth}
                />
              </>
            ) : (
              <>
                <R.XAxis
                  axisLine={{ stroke: "var(--border)" }}
                  dataKey={xKey}
                  tick={axisTick}
                  tickLine={false}
                  type={isNumericScatter ? "number" : "category"}
                />
                <R.YAxis
                  {...valueTicks}
                  axisLine={false}
                  domain={domain}
                  label={valueAxisLabel as never}
                  width={props.yAxis?.width ?? 56}
                />
              </>
            )}
            {tooltip}
            {marks}
          </CartesianChart>
        </R.ResponsiveContainer>
        {showLegend ? (
          <ChartLegend
            items={series.map((item) => ({
              label: item.label,
              colour: item.colour,
            }))}
          />
        ) : null}
      </>
    );
  });
}

/**
 * The chart's figures as a table. Screen readers read it beside the chart, and it is the chart when
 * Recharts cannot load. Exact figures, where the chart's axis shortens them.
 */
function ChartDataTable({
  props,
  hidden,
}: {
  props: ChartProps;
  hidden?: boolean;
}) {
  const data = (props.data ?? []) as Row[];
  const series = chartSeries(props.series, data, props.xKey);
  const options = figureOptions(props);
  const xKey = props.xKey;
  return (
    <table
      className={hidden ? undefined : "w-full text-sm"}
      data-slot="chart-data"
      style={hidden ? VISUALLY_HIDDEN : undefined}
    >
      <thead>
        <tr>
          {xKey ? <th scope="col">{xKey}</th> : null}
          {series.map((item) => (
            <th key={item.key} scope="col">
              {item.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {byPosition(data).map(({ item: row, key }) => (
          <tr key={key}>
            {xKey ? <th scope="row">{String(row[xKey] ?? "")}</th> : null}
            {series.map((item) => (
              <td key={item.key}>{exactFigure(row[item.key], options)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Recharts loads on first draw, so it stays out of the main bundle; without it, the table. */
const LazyRechartsChart = lazy(() =>
  import("recharts").then(
    (R): { default: ComponentType<{ props: ChartProps }> } => ({
      default: createRechartsChart(R),
    }),
    (): { default: ComponentType<{ props: ChartProps }> } => ({
      default: ({ props }: { props: ChartProps }) => (
        <ChartDataTable props={props} />
      ),
    }),
  ),
);

/**
 * The props of the last draw while new props carry the same JSON. A streaming surface hands a
 * component new objects with the same content, and Recharts redrawing on each one flashed the chart.
 */
function useStable(value: ChartProps): ChartProps {
  const ref = useRef<{ key: string; value: ChartProps } | null>(null);
  const key = JSON.stringify(value);
  if (ref.current === null || ref.current.key !== key)
    ref.current = { key, value };
  return ref.current.value;
}

/**
 * The catalog's `Chart`, drawn by OpenBot: the standard props and words, so what a Bot already
 * writes keeps drawing, in the gallery's look. What it changes from CopilotKit's:
 *
 * - Compact figures keep one decimal: $1.5M, not "$2M" (see a2ui-format.ts).
 * - A bar's value axis starts at zero (`valueDomain`).
 * - The key lists the series in the Bot's order, in the gallery's swatches (`ChartLegend`).
 * - A bar is never wider than the gallery's widest column (`MAX_COLUMN_WIDTH`).
 * - The category column of a horizontal chart fits its longest label on one line.
 * - Grid lines are solid hairlines in the app's line colour, not dashes.
 * - The value labels of a horizontal chart sit at the end of each bar, not above it.
 */
export function A2UIChart(props: ChartProps) {
  const stable = useStable(props);
  const height = stable.height ?? DEFAULT_HEIGHT;
  const chartType = stable.chartType ?? "bar";
  return (
    <figure
      className="relative m-0 w-full min-w-0"
      data-a2ui-std=""
      data-slot="a2ui-chart"
    >
      {stable.title ? (
        <figcaption className="mb-2 text-sm font-medium">
          {stable.title}
        </figcaption>
      ) : null}
      <div
        aria-hidden="true"
        className="w-full"
        data-a2ui-chart={chartType}
        style={{ minHeight: height }}
      >
        <Suspense
          fallback={
            <div
              className="rounded-lg bg-muted"
              data-slot="chart-placeholder"
              style={{ height }}
            />
          }
        >
          <LazyRechartsChart props={stable} />
        </Suspense>
      </div>
      <ChartDataTable hidden props={stable} />
    </figure>
  );
}

/**
 * The standard Chart, everything as the SDK declares it but the component and the words. Declared
 * again rather than overridden, since an override replaces the component and never the words.
 */
export const STANDARD_CHART = (() => {
  const chart = standardUI.components.get("Chart");
  if (!chart) throw new Error("The standard catalog has no Chart.");
  const { props, events, slots, parameterOrder } = chart;
  return { props, events, slots, parameterOrder };
})();
