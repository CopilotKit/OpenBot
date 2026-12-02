import { formatCompact, formatValue } from "@openbot/shared/artifacts/format";
import type {
  ChartSpec,
  ChartType,
  Source,
  ValueFormat,
} from "@openbot/shared/artifacts/kinds";
import type { ReactNode } from "react";
import useMeasure from "react-use-measure";
import { GalleryFrame, isWebAddress } from "@/components/gallery/frame";
import { seriesColour } from "@/components/gallery/palette";
import { byPosition } from "@/components/gallery/positions";
import { cn } from "@/lib/utils";

/**
 * A chart in an artifact: bar, line, area, pie or progress, with several series, stacking and
 * figures written in the chart's format.
 *
 * Drawn the way the gallery's charts are (the same palette, frame, legend and sources line), and
 * measured to its width so lines stay crisp at any size: a slide, a dashboard tile, a document.
 */

export type ChartInput = Omit<ChartSpec, "chart" | "series"> & {
  chart: ChartType;
  series: { name: string; values: (number | null)[] }[];
};

type Formatter = { format?: ValueFormat; currency?: string; decimals?: number };

function valueText(value: number | null | undefined, options: Formatter) {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "";
  return formatValue(value, { ...options, format: options.format ?? "number" });
}

function axisText(value: number, options: Formatter) {
  return formatCompact(value, {
    ...options,
    format: options.format ?? "number",
  });
}

function isValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Round steps for an axis: 1, 2, 2.5 or 5 times a power of ten, from at or below 0. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const low = Math.min(0, min);
  const high = Math.max(0, max);
  if (high === low) return [low, low + 1];
  const raw = (high - low) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    ([1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= raw) ?? 10) *
    power;
  const start = Math.floor(low / step) * step;
  const ticks: number[] = [];
  for (let tick = start; tick < high + step * 0.999; tick += step) {
    ticks.push(Math.round(tick / step) * step);
  }
  return ticks;
}

/** Text sizes for a chart read up close, and for one on a slide, drawn big and shown small. */
const TEXT = {
  default: { small: "text-xs", body: "text-sm", charWidth: 7, axisRoom: 24 },
  large: { small: "text-base", body: "text-lg", charWidth: 10, axisRoom: 32 },
} as const;
type ChartSize = keyof typeof TEXT;

function Legend({ names, size }: { names: string[]; size: ChartSize }) {
  return (
    <ul
      className="mt-3 flex flex-wrap gap-x-4 gap-y-1"
      data-slot="chart-legend"
    >
      {byPosition(names).map(({ item: name, key }, index) => (
        <li
          className={cn("flex items-center gap-1.5", TEXT[size].small)}
          key={key}
        >
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-md"
            style={{ background: seriesColour(index) }}
          />
          <span className="text-muted-foreground">{name}</span>
        </li>
      ))}
    </ul>
  );
}

function Sources({ sources, asOf }: { sources?: Source[]; asOf?: string }) {
  const named = (sources ?? []).filter((source) => source.title.trim());
  if (named.length === 0 && !asOf) return null;
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      {named.length > 0 ? "Sources: " : null}
      {byPosition(named).map(({ item: source, key }, index) => (
        <span key={key}>
          {index > 0 ? ", " : null}
          {isWebAddress(source.url) ? (
            <a
              className="underline underline-offset-2 hover:text-foreground"
              href={source.url}
              rel="noreferrer"
              target="_blank"
            >
              {source.title}
            </a>
          ) : (
            source.title
          )}
        </span>
      ))}
      {asOf ? `${named.length > 0 ? " · " : ""}As of ${asOf}` : null}
    </p>
  );
}

/** The figures as a table for a screen reader, since the drawing itself is one image. */
function DataTableForReaders({ spec }: { spec: ChartInput }) {
  const options = spec as Formatter;
  return (
    <table className="sr-only">
      <caption>{spec.title ?? "Chart data"}</caption>
      <thead>
        <tr>
          <th scope="col">Label</th>
          {byPosition(spec.series).map(({ item: line, key }) => (
            <th key={key} scope="col">
              {line.name}
            </th>
          ))}
          {spec.targets ? <th scope="col">Target</th> : null}
        </tr>
      </thead>
      <tbody>
        {byPosition(spec.labels).map(({ item: label, key: rowKey }, row) => (
          <tr key={rowKey}>
            <th scope="row">{label}</th>
            {byPosition(spec.series).map(({ item: line, key }) => (
              <td key={key}>{valueText(line.values[row], options)}</td>
            ))}
            {spec.targets ? (
              <td>{valueText(spec.targets[row], options)}</td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const MIN_WIDTH = 160;

/** Bars standing up, lines and areas: one plot with a value axis and a label axis. */
function CartesianPlot({
  spec,
  height,
  size,
}: {
  spec: ChartInput;
  height: number;
  size: ChartSize;
}) {
  const text = TEXT[size];
  // Layout width, not drawn width: a slide is scaled as a whole, and the chart inside it is drawn
  // at the slide's own size.
  const [measure, bounds] = useMeasure({ offsetSize: true });
  const width = Math.max(bounds.width, MIN_WIDTH);
  const options = spec as Formatter;
  const { labels, series } = spec;
  const kind = spec.chart;
  const stacked = !!spec.stacked && kind !== "line";

  // Stacks: each label's running totals, positives up and negatives down.
  const stacks = labels.map((_, row) => {
    let up = 0;
    let down = 0;
    return series.map((line) => {
      const value = line.values[row];
      if (!isValue(value)) return { from: 0, to: 0, value: null };
      if (!stacked) return { from: 0, to: value, value };
      if (value >= 0) {
        const from = up;
        up += value;
        return { from, to: up, value };
      }
      const from = down;
      down += value;
      return { from, to: down, value };
    });
  });
  const all = stacks.flatMap((row) =>
    row.flatMap((part) => [part.from, part.to]),
  );
  const ticks = niceTicks(Math.min(...all, 0), Math.max(...all, 0));
  const low = ticks[0] ?? 0;
  const high = ticks.at(-1) ?? 1;
  const tickLabels = ticks.map((tick) => axisText(tick, options));
  const axis = Math.min(
    72,
    Math.max(
      24,
      Math.max(...tickLabels.map((label) => label.length)) * text.charWidth + 8,
    ),
  );
  const pad = { top: 10, right: 8, bottom: text.axisRoom, left: axis };
  const plotWidth = Math.max(width - pad.left - pad.right, 1);
  const plotHeight = Math.max(height - pad.top - pad.bottom, 1);
  const yAt = (value: number) =>
    pad.top + (1 - (value - low) / (high - low || 1)) * plotHeight;

  const band = plotWidth / Math.max(labels.length, 1);
  const pointX = (row: number) =>
    kind === "bar"
      ? pad.left + band * (row + 0.5)
      : labels.length <= 1
        ? pad.left + plotWidth / 2
        : pad.left + (row / (labels.length - 1)) * plotWidth;

  // Every label when they fit, otherwise every nth, always the first and the last.
  const fits = Math.max(1, Math.floor(plotWidth / 64));
  const every = Math.ceil(labels.length / fits);
  const shown = (row: number) =>
    every <= 1 || row % every === 0 || row === labels.length - 1;

  // Marks are drawn in one fixed order from the figures, so their place in it is their key.
  const marks: ReactNode[] = [];
  let drawn = 0;
  const nextKey = () => `mark-${drawn++}`;
  if (kind === "bar") {
    const inner = band * 0.72;
    const barWidth = stacked ? inner : inner / Math.max(series.length, 1);
    stacks.forEach((row, rowIndex) => {
      row.forEach((part, index) => {
        if (part.value === null) return;
        const x =
          pad.left +
          band * rowIndex +
          (band - inner) / 2 +
          (stacked ? 0 : barWidth * index);
        const top = yAt(Math.max(part.from, part.to));
        const bottom = yAt(Math.min(part.from, part.to));
        marks.push(
          <rect
            data-mark="bar"
            fill={seriesColour(index)}
            height={Math.max(bottom - top, 1)}
            key={nextKey()}
            rx={Math.min(3, barWidth / 4)}
            width={Math.max(barWidth - (stacked ? 0 : 2), 1)}
            x={x + (stacked ? 0 : 1)}
            y={top}
          >
            <title>{`${labels[rowIndex]} · ${series[index]?.name}: ${valueText(part.value, options)}`}</title>
          </rect>,
        );
      });
    });
  } else {
    // Lines and areas, drawn last series first so the first sits on top.
    for (let index = series.length - 1; index >= 0; index -= 1) {
      const colour = seriesColour(index);
      const runs: { x: number; y: number; base: number; row: number }[][] = [];
      let run: { x: number; y: number; base: number; row: number }[] = [];
      stacks.forEach((row, rowIndex) => {
        const part = row[index];
        if (!part || part.value === null) {
          if (run.length) runs.push(run);
          run = [];
          return;
        }
        run.push({
          x: pointX(rowIndex),
          y: yAt(part.to),
          base: yAt(stacked ? part.from : Math.max(low, 0)),
          row: rowIndex,
        });
      });
      if (run.length) runs.push(run);
      runs.forEach((points) => {
        const line = points.map((point) => `${point.x},${point.y}`).join(" ");
        if (kind === "area") {
          const base = [...points]
            .reverse()
            .map((point) => `${point.x},${point.base}`)
            .join(" ");
          marks.push(
            <polygon
              data-mark="area"
              fill={colour}
              fillOpacity={stacked ? 0.55 : 0.16}
              key={nextKey()}
              points={`${line} ${base}`}
            />,
          );
        }
        marks.push(
          <polyline
            data-mark="line"
            fill="none"
            key={nextKey()}
            points={line}
            stroke={colour}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
          />,
        );
        if (labels.length <= 24) {
          for (const point of points) {
            marks.push(
              <circle
                cx={point.x}
                cy={point.y}
                fill={colour}
                key={nextKey()}
                r={3}
              >
                <title>{`${labels[point.row]} · ${series[index]?.name}: ${valueText(series[index]?.values[point.row], options)}`}</title>
              </circle>,
            );
          }
        }
      });
    }
  }

  return (
    <div className="w-full" ref={measure}>
      <svg
        aria-hidden="true"
        className="block overflow-visible"
        height={height}
        width={width}
      >
        {ticks.map((tick, index) => (
          <g key={tick}>
            <line
              className={tick === 0 ? "stroke-foreground/30" : "stroke-border"}
              strokeDasharray={tick === 0 ? undefined : "3 3"}
              x1={pad.left}
              x2={width - pad.right}
              y1={yAt(tick)}
              y2={yAt(tick)}
            />
            <text
              className={cn("fill-muted-foreground tabular-nums", text.small)}
              dominantBaseline="middle"
              textAnchor="end"
              x={pad.left - 6}
              y={yAt(tick)}
            >
              {tickLabels[index]}
            </text>
          </g>
        ))}
        {marks}
        {byPosition(labels).map(({ item: label, key }, row) =>
          shown(row) ? (
            <text
              className={cn("fill-muted-foreground", text.small)}
              key={key}
              textAnchor={
                kind !== "bar" && labels.length > 1
                  ? row === 0
                    ? "start"
                    : row === labels.length - 1
                      ? "end"
                      : "middle"
                  : "middle"
              }
              x={pointX(row)}
              y={height - text.axisRoom / 4}
            >
              {label.length > 14 ? `${label.slice(0, 13)}…` : label}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}

/** Bars lying down, one row per label: for long names, and for rankings. */
function HorizontalBars({ spec, size }: { spec: ChartInput; size: ChartSize }) {
  const text = TEXT[size];
  const options = spec as Formatter;
  const stacked = !!spec.stacked;
  const totals = spec.labels.map((_, row) =>
    spec.series.reduce((sum, line) => {
      const value = line.values[row];
      return sum + (isValue(value) && value > 0 ? value : 0);
    }, 0),
  );
  const max = stacked
    ? Math.max(...totals, 0)
    : Math.max(
        ...spec.series.flatMap((line) =>
          line.values.map((value) => (isValue(value) ? value : 0)),
        ),
        0,
      );
  return (
    <ol className="@container space-y-2.5">
      {byPosition(spec.labels).map(({ item: label, key: rowKey }, row) => (
        <li key={rowKey}>
          <div className="grid gap-1 @md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @md:items-center @md:gap-3">
            <span className={cn("line-clamp-2 leading-snug", text.body)}>
              {label}
            </span>
            <div className="space-y-1">
              {byPosition(
                stacked ? [0] : spec.series.map((_, index) => index),
              ).map(({ item: index, key: barKey }) => {
                const value = stacked
                  ? totals[row]
                  : spec.series[index]?.values[row];
                return (
                  <span
                    className={cn("flex items-center gap-1.5", text.small)}
                    key={barKey}
                  >
                    <span
                      className="flex h-3 overflow-hidden rounded-md"
                      style={{
                        width:
                          max > 0 && isValue(value)
                            ? `${Math.max((value / max) * 85, 1)}%`
                            : "1%",
                      }}
                    >
                      {stacked ? (
                        byPosition(spec.series).map(
                          ({ item: line, key }, part) => {
                            const piece = line.values[row];
                            return isValue(piece) && piece > 0 && value ? (
                              <span
                                data-mark="bar"
                                key={key}
                                style={{
                                  width: `${(piece / value) * 100}%`,
                                  background: seriesColour(part),
                                }}
                                title={`${line.name}: ${valueText(piece, options)}`}
                              />
                            ) : null;
                          },
                        )
                      ) : (
                        <span
                          className="w-full"
                          data-mark="bar"
                          style={{ background: seriesColour(index) }}
                        />
                      )}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {valueText(value, options)}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Donut({
  spec,
  diameter: size,
  text,
}: {
  spec: ChartInput;
  diameter: number;
  text: (typeof TEXT)[ChartSize];
}) {
  const options = spec as Formatter;
  const values = (spec.series[0]?.values ?? []).map((value) =>
    isValue(value) && value > 0 ? value : 0,
  );
  const total = values.reduce((sum, value) => sum + value, 0);
  const stroke = Math.round(size * 0.18);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  let travelled = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg
        aria-hidden="true"
        className="shrink-0 -rotate-90"
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        width={size}
      >
        {byPosition(values).map(({ item: value, key }, index) => {
          const arc = total > 0 ? (value / total) * circumference : 0;
          const offset = -travelled;
          travelled += arc;
          return (
            <circle
              cx={size / 2}
              cy={size / 2}
              data-mark="slice"
              fill="none"
              key={key}
              r={radius}
              stroke={seriesColour(index)}
              strokeDasharray={`${arc} ${circumference - arc}`}
              strokeDashoffset={offset}
              strokeWidth={stroke}
            >
              <title>{`${spec.labels[index]}: ${valueText(value, options)}`}</title>
            </circle>
          );
        })}
      </svg>
      {/* At least wide enough for a name beside its figures; under the ring when it isn't. */}
      <ul className="min-w-56 flex-1 basis-56 space-y-1.5">
        {byPosition(spec.labels).map(({ item: label, key }, index) => (
          <li className={cn("flex items-center gap-2", text.body)} key={key}>
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-md"
              style={{ background: seriesColour(index) }}
            />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="tabular-nums text-muted-foreground">
              {valueText(values[index], options)}
            </span>
            <span className="w-10 text-right tabular-nums text-muted-foreground">
              {total > 0
                ? `${Math.round(((values[index] ?? 0) / total) * 100)}%`
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Progress({ spec, size }: { spec: ChartInput; size: ChartSize }) {
  const text = TEXT[size];
  const options = spec as Formatter;
  const values = spec.series[0]?.values ?? [];
  return (
    <ul className="space-y-3">
      {byPosition(spec.labels).map(({ item: label, key }, index) => {
        const value = values[index];
        const target = spec.targets?.[index];
        const share =
          isValue(value) && isValue(target) && target > 0
            ? Math.min((value / target) * 100, 100)
            : 0;
        return (
          <li key={key}>
            <div
              className={cn(
                "flex items-baseline justify-between gap-4",
                text.body,
              )}
            >
              <span className="min-w-0 truncate">{label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {valueText(value, options)} / {valueText(target, options)}
              </span>
            </div>
            <div
              className={cn(
                "mt-1.5 w-full overflow-hidden rounded-full bg-foreground/5",
                size === "large" ? "h-3" : "h-2",
              )}
            >
              <div
                className="h-full rounded-full"
                data-mark="progress"
                style={{ width: `${share}%`, background: seriesColour(index) }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function hasData(spec: ChartInput): boolean {
  if (spec.labels.length === 0 || spec.series.length === 0) return false;
  return spec.series.some((line) => line.values.some(isValue));
}

/**
 * One chart. `framed` draws it in the gallery's card with its title; unframed it is just the
 * drawing, for a slide that titles it itself.
 */
export function ArtifactChart({
  spec,
  framed = true,
  height = 200,
  className,
  size = "default",
}: {
  spec: ChartInput;
  framed?: boolean;
  height?: number;
  className?: string;
  /** `large` for a slide, which is drawn big and shown small. */
  size?: ChartSize;
}) {
  const body = !hasData(spec) ? (
    <p
      className="flex items-center justify-center text-sm text-muted-foreground"
      style={{ minHeight: Math.min(height, 120) }}
    >
      There is no data to chart.
    </p>
  ) : (
    <>
      {spec.chart === "pie" ? (
        <Donut
          diameter={Math.min(height, size === "large" ? 320 : 200)}
          spec={spec}
          text={TEXT[size]}
        />
      ) : spec.chart === "progress" ? (
        <Progress size={size} spec={spec} />
      ) : spec.chart === "bar" && spec.horizontal ? (
        <HorizontalBars size={size} spec={spec} />
      ) : (
        <CartesianPlot height={height} size={size} spec={spec} />
      )}
      {spec.series.length > 1 &&
      spec.chart !== "pie" &&
      spec.chart !== "progress" ? (
        <Legend names={spec.series.map((line) => line.name)} size={size} />
      ) : null}
      <DataTableForReaders spec={spec} />
    </>
  );
  const content = (
    <figure
      aria-label={spec.title ?? `${spec.chart} chart`}
      className={cn("m-0 w-full", !framed && className)}
      data-chart={spec.chart}
      data-slot="artifact-chart"
    >
      {body}
      <Sources asOf={spec.asOf} sources={spec.sources} />
    </figure>
  );
  if (!framed) return content;
  return (
    <GalleryFrame
      caption={spec.caption}
      className={className}
      title={spec.title}
    >
      {content}
    </GalleryFrame>
  );
}
