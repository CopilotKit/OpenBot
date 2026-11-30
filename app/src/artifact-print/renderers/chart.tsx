import type {
  ChartType,
  ColumnType,
  Source,
  ValueFormat,
} from "@openbot/shared/artifacts/kinds";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatCompact, formatValue } from "../format";
import { useSeriesColour } from "../theme";

/**
 * A chart from an artifact, drawn for paper or a slide.
 *
 * IN THE GALLERY'S LOOK. The colours are the gallery's palette (or the theme's), bars stand on
 * rounded tops, guides are dashed hairlines, labels and figures are `text-xs` in `muted-foreground`
 * with tabular figures, and a legend is a row of swatches, as `components/gallery/charts.tsx` draws
 * them in a conversation.
 *
 * MORE THAN THE GALLERY DRAWS. An artifact's chart has several series, stacking, lying-down bars,
 * gaps (null) and a value format, and is drawn at a size the page decides. So it has an axis with
 * round ticks and its own geometry. Everything is laid out in percentages of the box it is given,
 * so it needs no measuring and draws the same in a 300px dashboard card and on a 1280px slide.
 */
export type ChartData = {
  chart: ChartType;
  labels: string[];
  series: { name: string; values: (number | null)[] }[];
  targets?: number[];
  stacked?: boolean;
  horizontal?: boolean;
  format?: ValueFormat | ColumnType;
  currency?: string;
  decimals?: number;
};

export type ChartSize = "page" | "slide";

const TEXT: Record<ChartSize, string> = {
  page: "text-xs",
  slide: "text-base",
};

function isValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Round ticks covering [min, max] and zero, about `count` of them. */
export function niceScale(values: number[], count = 4) {
  let low = Math.min(0, ...values);
  let high = Math.max(0, ...values);
  if (low === high) high = low + 1;
  const raw = (high - low) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / magnitude;
  const step =
    (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) *
    magnitude;
  low = Math.floor(low / step + 1e-9) * step;
  high = Math.ceil(high / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let tick = low; tick <= high + step / 2; tick += step) {
    ticks.push(Math.abs(tick) < step / 1e6 ? 0 : tick);
  }
  return {
    min: low,
    max: high,
    step,
    ticks,
    at: (value: number) => ((value - low) / (high - low)) * 100,
  };
}

type Scale = ReturnType<typeof niceScale>;

/** The extent each label reaches when its series are stacked: up for positives, down for negatives. */
function stackedExtents(data: ChartData): number[] {
  const extents: number[] = [];
  data.labels.forEach((_, index) => {
    let up = 0;
    let down = 0;
    for (const line of data.series) {
      const value = line.values[index];
      if (!isValue(value)) continue;
      if (value >= 0) up += value;
      else down += value;
    }
    extents.push(up, down);
  });
  return extents;
}

function allValues(data: ChartData): number[] {
  return data.series.flatMap((line) => line.values.filter(isValue));
}

/** Fewer labels than points on a long axis, so they never run into each other. */
function labelEvery(count: number, size: ChartSize): number {
  const room = size === "slide" ? 12 : 10;
  return count <= room ? 1 : Math.ceil(count / room);
}

export function PrintChart({
  data,
  size = "page",
  className,
}: {
  data: ChartData;
  size?: ChartSize;
  className?: string;
}) {
  const empty =
    data.labels.length === 0 ||
    data.series.length === 0 ||
    allValues(data).length === 0;
  return (
    <div
      className={cn("flex h-full min-h-0 flex-col", TEXT[size], className)}
      data-print-chart={data.chart}
    >
      {empty ? (
        <p className="flex flex-1 items-center justify-center text-muted-foreground">
          There is no data to chart.
        </p>
      ) : data.chart === "pie" ? (
        <Donut data={data} size={size} />
      ) : data.chart === "progress" ? (
        <Progress data={data} size={size} />
      ) : data.chart === "bar" && data.horizontal ? (
        <LyingBars data={data} size={size} />
      ) : data.chart === "bar" ? (
        <StandingBars data={data} size={size} />
      ) : (
        <Lines data={data} filled={data.chart === "area"} size={size} />
      )}
      {data.series.length > 1 &&
      data.chart !== "pie" &&
      data.chart !== "progress" ? (
        <Legend names={data.series.map((line) => line.name)} />
      ) : null}
    </div>
  );
}

function Legend({ names }: { names: string[] }) {
  const colour = useSeriesColour();
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
      {names.map((name, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: series are drawn in their given order
        <li className="flex items-center gap-1.5" key={index}>
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ background: colour(index) }}
          />
          <span className="text-muted-foreground">{name}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A tick's label, with as many decimals as the step between ticks needs, so 1.5% and 2% never both
 * read "2%".
 */
export function tickText(value: number, data: ChartData, step: number) {
  const percent = data.format === "percent";
  const unit = percent ? step * 100 : step;
  const digits =
    unit > 0 && unit < 1 ? Math.min(Math.ceil(-Math.log10(unit) - 1e-9), 4) : 0;
  if (percent) {
    return new Intl.NumberFormat("en-US", {
      style: "percent",
      maximumFractionDigits: digits,
    }).format(value);
  }
  if (digits > 0) {
    return new Intl.NumberFormat("en-US", {
      maximumFractionDigits: digits,
    }).format(value);
  }
  return formatCompact(value, data);
}

/** A y axis's width: room for its longest tick. */
function axisWidth(scale: Scale, data: ChartData): CSSProperties {
  const longest = Math.max(
    ...scale.ticks.map((tick) => tickText(tick, data, scale.step).length),
  );
  return { width: `calc(${longest}ch + 0.75rem)` };
}

/** A tick label along a horizontal axis, kept inside the chart at both ends. */
function alongAxis(at: number): CSSProperties {
  const shift = at <= 0.5 ? "0" : at >= 99.5 ? "-100%" : "-50%";
  return { left: `${at}%`, transform: `translateX(${shift})` };
}

/** Dashed guides at each tick, the zero line solid. */
function Guides({
  ticks,
  at,
  across,
}: {
  ticks: number[];
  at: (value: number) => number;
  across: "rows" | "columns";
}) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {ticks.map((tick) =>
        across === "rows" ? (
          <div
            className={cn(
              "absolute inset-x-0 border-t border-border",
              tick === 0 ? "border-solid" : "border-dashed",
            )}
            key={tick}
            style={{ bottom: `${at(tick)}%` }}
          />
        ) : (
          <div
            className={cn(
              "absolute inset-y-0 border-l border-border",
              tick === 0 ? "border-solid" : "border-dashed",
            )}
            key={tick}
            style={{ left: `${at(tick)}%` }}
          />
        ),
      )}
    </div>
  );
}

/** The category labels under a plot, starting where the plot starts (after the y axis). */
function XLabels({
  labels,
  size,
  scale,
  data,
}: {
  labels: string[];
  size: ChartSize;
  scale: Scale;
  data: ChartData;
}) {
  const every = labelEvery(labels.length, size);
  return (
    <div className="mt-2 flex">
      <div
        aria-hidden="true"
        className="shrink-0"
        style={axisWidth(scale, data)}
      />
      {labels.map((label, index) => (
        <span
          className="min-w-0 flex-1 truncate px-0.5 text-center text-muted-foreground"
          // biome-ignore lint/suspicious/noArrayIndexKey: labels are drawn in their given order
          key={index}
        >
          {index % every === 0 ? label : ""}
        </span>
      ))}
    </div>
  );
}

function YAxis({ scale, data }: { scale: Scale; data: ChartData }) {
  return (
    <div
      aria-hidden="true"
      className="relative shrink-0"
      style={axisWidth(scale, data)}
    >
      {scale.ticks.map((tick) => (
        <span
          className="absolute right-2 translate-y-1/2 whitespace-nowrap text-muted-foreground tabular-nums"
          key={tick}
          style={{ bottom: `${scale.at(tick)}%` }}
        >
          {tickText(tick, data, scale.step)}
        </span>
      ))}
    </div>
  );
}

/** Figures on the bars themselves, when there are few enough of them to read. */
function showFigures(data: ChartData, size: ChartSize) {
  return (
    data.series.length === 1 &&
    data.labels.length <= (size === "slide" ? 8 : 12)
  );
}

function StandingBars({ data, size }: { data: ChartData; size: ChartSize }) {
  const colour = useSeriesColour();
  const stacked = Boolean(data.stacked) && data.series.length > 1;
  const scale = niceScale(stacked ? stackedExtents(data) : allValues(data));
  const figures = showFigures(data, size);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <YAxis data={data} scale={scale} />
        <div className="relative min-w-0 flex-1">
          <Guides across="rows" at={scale.at} ticks={scale.ticks} />
          <div className="absolute inset-0 flex">
            {data.labels.map((label, index) => {
              let up = 0;
              let down = 0;
              return (
                <div
                  className={cn(
                    "relative flex min-w-0 flex-1 gap-1",
                    size === "slide" ? "px-3" : "px-1.5",
                  )}
                  // biome-ignore lint/suspicious/noArrayIndexKey: labels are drawn in their given order
                  key={`${index}-${label}`}
                >
                  {stacked ? (
                    <div className="relative flex-1">
                      {data.series.map((line, which) => {
                        const value = line.values[index];
                        if (!isValue(value)) return null;
                        const from = value >= 0 ? up : down + value;
                        if (value >= 0) up += value;
                        else down += value;
                        const top =
                          value >= 0 &&
                          !data.series
                            .slice(which + 1)
                            .some((next) => (next.values[index] ?? 0) > 0);
                        return (
                          <Bar
                            colour={colour(which)}
                            from={scale.at(from)}
                            key={line.name}
                            length={
                              scale.at(from + Math.abs(value)) - scale.at(from)
                            }
                            rounded={top}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    data.series.map((line, which) => {
                      const value = line.values[index];
                      return (
                        <div
                          className="relative min-w-0 flex-1"
                          key={line.name}
                        >
                          {isValue(value) ? (
                            <>
                              <Bar
                                colour={colour(
                                  data.series.length > 1 ? which : index,
                                )}
                                from={scale.at(Math.min(value, 0))}
                                length={Math.abs(scale.at(value) - scale.at(0))}
                                rounded={value >= 0}
                              />
                              {figures ? (
                                <span
                                  className="absolute inset-x-0 whitespace-nowrap text-center text-muted-foreground tabular-nums"
                                  style={{
                                    bottom: `calc(${scale.at(Math.max(value, 0))}% + 0.25rem)`,
                                  }}
                                >
                                  {formatCompact(value, data)}
                                </span>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <XLabels data={data} labels={data.labels} scale={scale} size={size} />
    </div>
  );
}

function Bar({
  colour,
  from,
  length,
  rounded,
  lying = false,
}: {
  colour: string;
  from: number;
  length: number;
  rounded: boolean;
  lying?: boolean;
}) {
  return (
    <div
      className={cn(
        "absolute",
        lying ? "inset-y-0" : "inset-x-0",
        rounded ? (lying ? "rounded-r-md" : "rounded-t-md") : "",
      )}
      data-bar=""
      style={
        lying
          ? {
              left: `${from}%`,
              width: `${Math.max(length, 0.4)}%`,
              background: colour,
            }
          : {
              bottom: `${from}%`,
              height: `${Math.max(length, 0.4)}%`,
              background: colour,
            }
      }
    />
  );
}

/** Bars lying down: names read in full beside their bars, for long names or many of them. */
function LyingBars({ data, size }: { data: ChartData; size: ChartSize }) {
  const colour = useSeriesColour();
  const stacked = Boolean(data.stacked) && data.series.length > 1;
  const scale = niceScale(stacked ? stackedExtents(data) : allValues(data));
  const figures = showFigures(data, size);
  const longest = Math.max(...data.labels.map((label) => label.length), 4);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <div
          className="flex shrink-0 flex-col pr-3"
          style={{ width: `min(40%, calc(${longest}ch + 0.75rem))` }}
        >
          {data.labels.map((label, index) => (
            <span
              className="flex min-h-0 flex-1 items-center justify-end truncate text-right"
              // biome-ignore lint/suspicious/noArrayIndexKey: labels are drawn in their given order
              key={index}
            >
              <span className="truncate">{label}</span>
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <Guides across="columns" at={scale.at} ticks={scale.ticks} />
          <div className="absolute inset-0 flex flex-col">
            {data.labels.map((label, index) => {
              let right = 0;
              let left = 0;
              return (
                <div
                  className={cn(
                    "relative flex min-h-0 flex-1 flex-col gap-0.5",
                    size === "slide" ? "py-2" : "py-1",
                  )}
                  // biome-ignore lint/suspicious/noArrayIndexKey: labels are drawn in their given order
                  key={`${index}-${label}`}
                >
                  {stacked ? (
                    <div className="relative flex-1">
                      {data.series.map((line, which) => {
                        const value = line.values[index];
                        if (!isValue(value)) return null;
                        const from = value >= 0 ? right : left + value;
                        if (value >= 0) right += value;
                        else left += value;
                        const end =
                          value >= 0 &&
                          !data.series
                            .slice(which + 1)
                            .some((next) => (next.values[index] ?? 0) > 0);
                        return (
                          <Bar
                            colour={colour(which)}
                            from={scale.at(from)}
                            key={line.name}
                            length={
                              scale.at(from + Math.abs(value)) - scale.at(from)
                            }
                            lying
                            rounded={end}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    data.series.map((line, which) => {
                      const value = line.values[index];
                      return (
                        <div
                          className="relative min-h-0 flex-1"
                          key={line.name}
                        >
                          {isValue(value) ? (
                            <>
                              <Bar
                                colour={colour(which)}
                                from={scale.at(Math.min(value, 0))}
                                length={Math.abs(scale.at(value) - scale.at(0))}
                                lying
                                rounded={value >= 0}
                              />
                              {figures ? (
                                <span
                                  className="absolute inset-y-0 flex items-center whitespace-nowrap text-muted-foreground tabular-nums"
                                  style={{
                                    left: `calc(${scale.at(Math.max(value, 0))}% + 0.375rem)`,
                                  }}
                                >
                                  {formatCompact(value, data)}
                                </span>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mt-2 flex">
        <div
          className="shrink-0"
          style={{ width: `min(40%, calc(${longest}ch + 0.75rem))` }}
        />
        <div className="relative h-4 min-w-0 flex-1">
          {scale.ticks.map((tick) => (
            <span
              className="absolute whitespace-nowrap text-muted-foreground tabular-nums"
              key={tick}
              style={alongAxis(scale.at(tick))}
            >
              {tickText(tick, data, scale.step)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Line and area: one point per label, at the middle of its band, as the bars stand. */
function Lines({
  data,
  filled,
  size,
}: {
  data: ChartData;
  filled: boolean;
  size: ChartSize;
}) {
  const colour = useSeriesColour();
  const stacked = filled && Boolean(data.stacked) && data.series.length > 1;
  const count = data.labels.length;
  const x = (index: number) => ((index + 0.5) / count) * 100;
  // Stacked areas sit on the ones before them.
  const bases: number[][] = [];
  const tops: (number | null)[][] = [];
  const running = data.labels.map(() => 0);
  for (const line of data.series) {
    bases.push([...running]);
    tops.push(
      line.values.map((value, index) => {
        if (!isValue(value)) return null;
        if (!stacked) return value;
        running[index] = (running[index] ?? 0) + value;
        return running[index] as number;
      }),
    );
  }
  const scale = niceScale(tops.flat().filter(isValue));
  const y = (value: number) => 100 - scale.at(value);
  const dots = count <= 24;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <YAxis data={data} scale={scale} />
        <div className="relative min-w-0 flex-1">
          <Guides across="rows" at={scale.at} ticks={scale.ticks} />
          <svg
            aria-hidden="true"
            className="absolute inset-0 size-full overflow-visible"
            preserveAspectRatio="none"
            viewBox="0 0 100 100"
          >
            {tops.map((values, which) => {
              const line = data.series[which];
              if (!line) return null;
              const segments = runs(values);
              return (
                <g key={line.name}>
                  {filled
                    ? segments.map((run) => (
                        <polygon
                          fill={colour(which)}
                          fillOpacity={stacked ? 0.55 : 0.14}
                          key={`area-${run[0]}`}
                          points={[
                            ...run.map(
                              (index) =>
                                `${x(index)},${y(values[index] as number)}`,
                            ),
                            ...[...run]
                              .reverse()
                              .map(
                                (index) =>
                                  `${x(index)},${y(stacked ? (bases[which]?.[index] ?? 0) : Math.max(scale.min, 0))}`,
                              ),
                          ].join(" ")}
                        />
                      ))
                    : null}
                  {segments.map((run) => (
                    <polyline
                      fill="none"
                      key={`line-${run[0]}`}
                      points={run
                        .map(
                          (index) =>
                            `${x(index)},${y(values[index] as number)}`,
                        )
                        .join(" ")}
                      stroke={colour(which)}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={size === "slide" ? 3 : 2}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </g>
              );
            })}
          </svg>
          {dots
            ? tops.flatMap((values, which) =>
                values.map((value, index) =>
                  isValue(value) ? (
                    <span
                      className={cn(
                        "absolute -translate-x-1/2 translate-y-1/2 rounded-full border-2 bg-card",
                        size === "slide" ? "size-3" : "size-2",
                      )}
                      // biome-ignore lint/suspicious/noArrayIndexKey: points are drawn in their given order
                      key={`${which}-${index}`}
                      style={{
                        left: `${x(index)}%`,
                        bottom: `${scale.at(value)}%`,
                        borderColor: colour(which),
                      }}
                    />
                  ) : null,
                ),
              )
            : null}
        </div>
      </div>
      <XLabels data={data} labels={data.labels} scale={scale} size={size} />
    </div>
  );
}

/** The unbroken runs of a series: a null is a gap in the line. */
function runs(values: (number | null)[]): number[][] {
  const found: number[][] = [];
  let current: number[] = [];
  values.forEach((value, index) => {
    if (isValue(value)) current.push(index);
    else if (current.length > 0) {
      found.push(current);
      current = [];
    }
  });
  if (current.length > 0) found.push(current);
  return found;
}

/** Parts of a whole: a donut with the total in its middle and a legend of shares. */
function Donut({ data, size }: { data: ChartData; size: ChartSize }) {
  const colour = useSeriesColour();
  const first = data.series[0];
  const slices = data.labels.map((label, index) => ({
    label,
    value: Math.max(first?.values[index] ?? 0, 0),
  }));
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const box = 200;
  const stroke = 34;
  const radius = (box - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  let travelled = 0;
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 items-center",
        size === "slide" ? "gap-10" : "gap-6",
      )}
    >
      <div
        className="relative aspect-square max-h-full shrink-0"
        style={{
          width: size === "slide" ? "min(18rem, 45%)" : "min(10rem, 40%)",
        }}
      >
        <svg
          aria-hidden="true"
          className="size-full -rotate-90"
          viewBox={`0 0 ${box} ${box}`}
        >
          {slices.map((slice, index) => {
            const arc = total > 0 ? (slice.value / total) * circumference : 0;
            const offset = -travelled;
            travelled += arc;
            return (
              <circle
                cx={box / 2}
                cy={box / 2}
                fill="none"
                // biome-ignore lint/suspicious/noArrayIndexKey: slices are drawn in their given order
                key={index}
                r={radius}
                stroke={colour(index)}
                strokeDasharray={`${arc} ${circumference - arc}`}
                strokeDashoffset={offset}
                strokeWidth={stroke}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={cn(
              "font-semibold tabular-nums",
              size === "slide" ? "text-3xl" : "text-base",
            )}
          >
            {formatCompact(total, data)}
          </span>
          <span className="text-muted-foreground">Total</span>
        </div>
      </div>
      <ul
        className={cn(
          "min-w-40 flex-1",
          size === "slide" ? "space-y-3" : "space-y-1.5",
        )}
      >
        {slices.map((slice, index) => (
          <li
            className="flex items-center gap-2"
            // biome-ignore lint/suspicious/noArrayIndexKey: slices are drawn in their given order
            key={index}
          >
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: colour(index) }}
            />
            <span className="min-w-0 flex-1 truncate">{slice.label}</span>
            <span className="text-muted-foreground tabular-nums">
              {formatValue(slice.value, data)}
            </span>
            <span className="w-12 text-right font-medium tabular-nums">
              {total > 0 ? `${Math.round((slice.value / total) * 100)}%` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Values against their targets, one bar each, as the gallery's progress card. */
function Progress({ data, size }: { data: ChartData; size: ChartSize }) {
  const colour = useSeriesColour();
  const first = data.series[0];
  return (
    <ul
      className={cn(
        "flex min-h-0 flex-1 flex-col justify-center",
        size === "slide" ? "gap-6" : "gap-3",
      )}
    >
      {data.labels.map((label, index) => {
        const value = first?.values[index];
        const target = data.targets?.[index];
        const share =
          isValue(value) && isValue(target) && target > 0 ? value / target : 0;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are drawn in their given order
          <li key={index}>
            <div className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate">{label}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {formatValue(value ?? null, data)}
                {" of "}
                {formatValue(target ?? null, data)}
                <span className="ml-2 font-medium text-foreground">
                  {Math.round(share * 100)}%
                </span>
              </span>
            </div>
            <div
              className={cn(
                "mt-1.5 w-full overflow-hidden rounded-full bg-muted",
                size === "slide" ? "h-3" : "h-2",
              )}
            >
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.min(share, 1) * 100}%`,
                  background: colour(index),
                }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Where a chart's figures came from, under it. Nothing when nobody said. */
export function ChartSources({
  sources,
  asOf,
}: {
  sources?: Source[];
  asOf?: string;
}): ReactNode {
  const named = (sources ?? []).filter((source) => source.title.trim());
  if (named.length === 0 && !asOf) return null;
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      {named.length > 0 ? (
        <>
          {"Sources: "}
          {named.map((source, index) => (
            <span key={`${source.title}-${source.url ?? ""}`}>
              {index > 0 ? ", " : null}
              {source.url ? (
                <a className="underline underline-offset-2" href={source.url}>
                  {source.title}
                </a>
              ) : (
                source.title
              )}
            </span>
          ))}
        </>
      ) : null}
      {asOf ? `${named.length > 0 ? " · " : ""}As of ${asOf}` : null}
    </p>
  );
}
