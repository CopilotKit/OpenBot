import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import {
  FigureLink,
  GalleryFrame,
  GalleryPlaceholder,
  isWebAddress,
} from "./frame";
import { seriesColour } from "./palette";
import { byPosition } from "./positions";
import { GalleryStreamingContext } from "./streaming";

const point = z.object({
  label: z
    .string()
    .describe("What this point is called, e.g. a month or a team"),
  value: z.number().describe("Its value"),
  link: z
    .string()
    .optional()
    .describe(
      "A web address this opens: the record, search or message it came from. Only one you actually have; never make one up",
    ),
});

const source = z.object({
  title: z
    .string()
    .describe("The page, report or dataset, named the way a person would"),
  url: z.string().optional().describe("Its address, when it has one"),
});

/**
 * Where the figures came from, drawn under every chart.
 *
 * Required of the model, optional for the renderer. A chart is the most confident-looking thing a
 * Bot can produce, and a number recalled from training looks exactly like one read this morning, so
 * the Bot has to say which it is every time it draws one. Older conversations were drawn before the
 * field existed, which is why the card still renders without it.
 */
const provenance = {
  basis: z
    .enum(["read", "given", "own-knowledge"])
    .describe(
      "Where the figures come from. read: you read them with a tool in this conversation, and sources lists what you read. given: the person supplied them, in the conversation or a file. own-knowledge: you recalled them without looking them up; the chart then says they are unchecked. For figures that change over time, look them up before charting if you can",
    ),
  sources: z
    .array(source)
    .optional()
    .describe("What you read the figures from. Required when basis is read"),
  asOf: z
    .string()
    .optional()
    .describe(
      "When the figures are from, e.g. 'Q3 2026' or '24 Oct 2026'. Leave out for figures that do not date",
    ),
};

const common = {
  title: z.string().describe("A short title for the chart"),
  caption: z
    .string()
    .optional()
    .describe(
      "One line under the title saying what the reader should take from it",
    ),
  ...provenance,
};

type Provenance = Partial<{
  basis: "read" | "given" | "own-knowledge";
  sources: { title?: string; url?: string }[];
  asOf: string;
}>;

/**
 * The sources worth naming, once each. The arguments are drawn as the model wrote them, unchecked,
 * so a source that is not a titled object is skipped instead of breaking the card.
 */
function namedSources(sources: unknown): { title: string; url?: string }[] {
  if (!Array.isArray(sources)) return [];
  const seen = new Set<string>();
  const named: { title: string; url?: string }[] = [];
  for (const entry of sources) {
    const title = typeof entry?.title === "string" ? entry.title.trim() : "";
    if (!title) continue;
    const url = isWebAddress(entry.url) ? entry.url : undefined;
    const key = `${title}|${url ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    named.push(url ? { title, url } : { title });
  }
  return named;
}

/** The line under a chart that says where its figures came from. Nothing when nobody said. */
function Sources({ basis, sources, asOf: when }: Provenance) {
  const named = namedSources(sources);
  const unchecked = basis === "own-knowledge";
  const asOf = typeof when === "string" ? when.trim() : "";
  if (!unchecked && named.length === 0 && !asOf) return null;
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      {unchecked ? (
        <span className="text-warning">
          From the Bot's own knowledge. Not checked against a source.
        </span>
      ) : null}
      {named.length > 0 ? (
        <>
          {unchecked ? " · " : null}
          {"Sources: "}
          {byPosition(named).map(({ item: entry, key }, index) => (
            <span key={key}>
              {index > 0 ? ", " : null}
              {entry.url ? (
                <a
                  className="underline underline-offset-2 hover:text-foreground"
                  href={entry.url}
                  rel="noreferrer"
                  target="_blank"
                >
                  {entry.title}
                </a>
              ) : (
                entry.title
              )}
            </span>
          ))}
        </>
      ) : null}
      {asOf ? (
        <>
          {unchecked || named.length > 0 ? " · " : null}
          {`As of ${asOf}`}
        </>
      ) : null}
    </p>
  );
}

/** Charts share a height so several in one answer do not stagger down the page. */
const HEIGHT = 180;

/**
 * A value that has arrived. While a chart streams, a point can be there before its number is, and
 * dividing by it drew a bar `NaN%` tall that collapsed and then popped in.
 */
function isValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function formatNumber(value: unknown, compact = false): string {
  if (!isValue(value)) return "";
  // "14K", never "14,…": a figure cut short is a wrong number, and a shorter one is still right.
  if (compact) return COMPACT.format(value);
  if (Math.abs(value) >= 1000) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
  }
  return String(Math.round(value * 100) / 100);
}

const COMPACT = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumSignificantDigits: 2,
});

function chartScale(values: readonly number[]) {
  const low = values.reduce((min, value) => Math.min(min, value), 0);
  const high = values.reduce((max, value) => Math.max(max, value), 0);
  const max = high === low ? low + 1 : high;
  return {
    ticks:
      max === 1 && low === 0 && high === 0
        ? [0]
        : [max, low < 0 && high > 0 ? 0 : (low + max) / 2, low],
    percent: (value: number) => ((max - value) / (max - low)) * 100,
  };
}

function ChartGuides({
  scale,
  hideLabels,
}: {
  scale: ReturnType<typeof chartScale>;
  hideLabels?: boolean;
}) {
  const guides = hideLabels ? [0, 50, 100] : scale.ticks.map(scale.percent);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {byPosition(guides).map(({ item: position, key }, index) => (
        <div
          className="absolute inset-x-0 border-t border-border"
          key={key}
          style={{ top: `${position}%` }}
        >
          {!hideLabels && (
            <span className="absolute right-full mr-2 -translate-y-1/2 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {formatNumber(
                scale.ticks[index],
                Math.abs(scale.ticks[index] ?? 0) >= 1000,
              )}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Whether any bar's exact figure is wider than its bar, measured from an unseen copy of each one.
 *
 * Ten bars on a phone ran their figures into one line. Every bar switches together, so the figures
 * read as one scale, and back again when there is room. Without layout (a test, a server render)
 * nothing overflows and the exact figures stay.
 */
function useCompactFigures(row: HTMLElement | null): boolean {
  const [compact, setCompact] = useState(false);
  const measure = useCallback(() => {
    const figures = row?.querySelectorAll<HTMLElement>("[data-exact-figure]");
    setCompact(
      [...(figures ?? [])].some(
        // A figure with no width has no layout to overflow: a test, or a chart not on screen.
        (figure) =>
          figure.clientWidth > 0 && figure.scrollWidth > figure.clientWidth,
      ),
    );
  }, [row]);
  // Every render: a figure arriving can be the one that no longer fits.
  useLayoutEffect(measure);
  useEffect(() => {
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [row, measure]);
  return compact;
}

const COLUMN_LAYOUT = "relative mt-5 mb-6 ml-10 flex items-stretch gap-2";
const COLUMN_HEIGHTS = [40, 60, 50] as const;

function PendingColumn({ height }: { height: number }) {
  return (
    <div
      aria-hidden
      className="relative flex min-w-0 flex-1 items-end justify-center"
    >
      <div className="w-3/5 max-w-12" style={{ height: `${height}%` }}>
        <GalleryPlaceholder className="h-full w-full" />
      </div>
      <GalleryPlaceholder className="absolute top-full mt-2 h-2 w-1/2 max-w-10" />
    </div>
  );
}

/** A live chart reserves its plot. An empty, settled chart explains what happened. */
function Empty({ shape = "line" }: { shape?: "line" | "donut" | "progress" }) {
  const arriving = useContext(GalleryStreamingContext);
  if (arriving) {
    return (
      <div role="status" data-slot="chart-placeholder">
        <span className="sr-only">Drawing the chart…</span>
        {shape === "donut" ? (
          <div aria-hidden className="flex flex-wrap items-center gap-6">
            <span className="image-painting size-40 shrink-0 rounded-full border-[28px] border-muted" />
            <div className="min-w-24 flex-1 space-y-3">
              <GalleryPlaceholder className="h-2.5 w-2/3" />
              <GalleryPlaceholder className="h-2.5 w-1/2" />
              <GalleryPlaceholder className="h-2.5 w-3/5" />
            </div>
          </div>
        ) : shape === "progress" ? (
          <div className="space-y-3">
            {COLUMN_HEIGHTS.map((height) => (
              <div key={height} className="space-y-1.5">
                <GalleryPlaceholder className="h-4 w-1/3" />
                <GalleryPlaceholder className="h-2 w-full" />
              </div>
            ))}
          </div>
        ) : (
          <div className="relative mt-4 mb-5 ml-10" style={{ height: HEIGHT }}>
            <div
              aria-hidden
              className="absolute inset-0 flex flex-col justify-between"
            >
              <span className="border-t border-border" />
              <span className="border-t border-border" />
              <span className="border-t border-border" />
            </div>
            <svg
              aria-hidden
              className="image-painting absolute inset-0 h-full w-full text-muted-foreground/20"
              preserveAspectRatio="none"
              viewBox="0 0 100 100"
            >
              <path
                d="M0 74L22 61L46 68L69 39L87 48L100 29"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
        )}
      </div>
    );
  }
  return (
    <p className="py-10 text-center text-sm text-muted-foreground">
      There is no data to chart.
    </p>
  );
}

function Legend({ items }: { items: { label: string; colour: string }[] }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
      {byPosition(items).map(({ item, key }) => (
        <li className="flex items-center gap-1.5 text-xs" key={key}>
          <span
            className="size-2 shrink-0 rounded-[3px]"
            style={{ background: item.colour }}
          />
          <span className="text-muted-foreground">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Longer than this, a label under a standing bar is cut to a few letters.
 *
 * Ten Hacker News stories drew as "2. Car unlo…" and "10. Goldm…", and nobody could tell which bar
 * was which story. Short names (teams, months, quarters) still stand up as columns.
 */
const LONG_LABEL = 12;

function isLongLabel(label: unknown): boolean {
  return typeof label === "string" && label.trim().length > LONG_LABEL;
}

type BarPoint = { label?: string; value?: number; link?: string };

/**
 * Bars lying down, largest first, each named in full beside or above its bar.
 *
 * The name stacks over its bar in a chat column and sits in a column of its own when the card is
 * wide, wrapping to two lines with the whole of it on hover. The figure sits at the end of its bar.
 * One series, so one colour: a colour per bar would say the bars are different kinds of thing.
 */
function RankedBars({ points, max }: { points: BarPoint[]; max: number }) {
  // Keyed by where each point arrived, so a bar keeps its node as it moves into its place.
  const ranked = byPosition(points).sort(
    (a, b) =>
      (isValue(b.item.value) ? b.item.value : Number.NEGATIVE_INFINITY) -
      (isValue(a.item.value) ? a.item.value : Number.NEGATIVE_INFINITY),
  );
  // Room after the longest bar for the longest figure, so the largest bar's figure is never cut.
  const widest = Math.max(
    ...points.map((entry) => formatNumber(entry.value).length),
    1,
  );
  return (
    <ol className="@container space-y-2.5">
      {ranked.map(({ item: entry, key }) => {
        const figure = formatNumber(entry.value);
        return (
          <li
            key={key}
            title={figure ? `${entry.label}: ${figure}` : entry.label}
          >
            <FigureLink
              className="-m-1 grid gap-1 p-1 @md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @md:items-center @md:gap-3"
              href={entry.link}
              name={`${entry.label}: ${figure}`}
            >
              <span className="line-clamp-2 text-sm leading-snug">
                {entry.label}
              </span>
              <span
                className="flex items-center gap-1.5 text-xs"
                style={{ paddingRight: `calc(${widest}ch + 0.375rem)` }}
              >
                <span
                  className={`h-3 shrink-0 rounded-r-[4px] transition-[width] motion-reduce:transition-none ${isValue(entry.value) ? "" : "bg-muted"}`}
                  data-bar=""
                  style={{
                    // A bar whose number has not arrived holds a sliver in a muted tone.
                    width:
                      max > 0 && isValue(entry.value)
                        ? `${Math.max((entry.value / max) * 100, 1)}%`
                        : "2%",
                    ...(isValue(entry.value)
                      ? { background: seriesColour(0) }
                      : {}),
                  }}
                />
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {figure}
                </span>
              </span>
            </FigureLink>
          </li>
        );
      })}
    </ol>
  );
}

export const BarChartProps = z.object({
  ...common,
  points: z
    .array(point)
    .describe("One bar per point, in the order they should appear"),
});

export function BarChartCard({
  title,
  caption,
  points: given,
  ...origin
}: Partial<z.infer<typeof BarChartProps>>) {
  const points = given ?? [];
  const streaming = useContext(GalleryStreamingContext);
  const values = points.map((entry) => entry.value).filter(isValue);
  const scale = chartScale(values);
  const zero = scale.percent(0);
  // State, not a ref: the row appears only once the first point has, and the measuring follows it.
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const compact = useCompactFigures(row);
  return (
    <GalleryFrame caption={caption} pendingTitle={streaming} title={title}>
      {points.length === 0 && !streaming ? (
        <Empty />
      ) : values.every((value) => value >= 0) &&
        points.some((entry) => isLongLabel(entry.label)) ? (
        <RankedBars
          max={values.reduce((max, value) => Math.max(max, value), 0)}
          points={points}
        />
      ) : (
        <div
          aria-busy={streaming || undefined}
          className={COLUMN_LAYOUT}
          ref={setRow}
          style={{ height: HEIGHT }}
        >
          <ChartGuides scale={scale} hideLabels={values.length === 0} />
          {streaming && values.length === 0 && (
            <span role="status" className="sr-only">
              Drawing the chart…
            </span>
          )}
          {byPosition(points).map(({ item: entry, key }, index) => {
            const hasValue = isValue(entry.value);
            const pending = streaming && !hasValue;
            const placeholderHeight =
              COLUMN_HEIGHTS[index % COLUMN_HEIGHTS.length] ?? 40;
            const value = hasValue ? scale.percent(entry.value) : zero;
            const top = Math.min(value, zero);
            return (
              <FigureLink
                className="relative flex min-w-0 flex-1 justify-center"
                href={entry.link}
                key={key}
                name={`${entry.label}: ${formatNumber(entry.value)}`}
              >
                <span
                  className="absolute flex w-full -translate-y-full justify-center pb-1 text-xs tabular-nums text-muted-foreground"
                  style={{ top: `${top}%` }}
                  title={compact ? formatNumber(entry.value) : undefined}
                >
                  {/* The exact figure at its bar's width, unseen, to tell whether it fits. */}
                  <span
                    aria-hidden="true"
                    className="invisible absolute inset-x-0 overflow-hidden whitespace-nowrap"
                    data-exact-figure=""
                  >
                    {formatNumber(entry.value)}
                  </span>
                  <span
                    aria-hidden={compact || undefined}
                    className="whitespace-nowrap"
                  >
                    {formatNumber(entry.value, compact)}
                  </span>
                  {compact ? (
                    <span className="sr-only">{formatNumber(entry.value)}</span>
                  ) : null}
                </span>
                <span
                  aria-hidden
                  data-bar=""
                  className={`absolute w-3/5 max-w-12 rounded-md motion-safe:transition-[top,height] ${pending ? "image-painting bg-muted-foreground/15" : hasValue ? "" : "bg-muted"}`}
                  style={{
                    top: pending
                      ? `${100 - placeholderHeight}%`
                      : Math.abs(value - zero) < 1
                        ? `min(${top}%, calc(100% - 2px))`
                        : `${top}%`,
                    height: pending
                      ? `${placeholderHeight}%`
                      : value === zero
                        ? "2px"
                        : `max(${Math.abs(value - zero)}%, 2px)`,
                    ...(hasValue ? { background: seriesColour(0) } : {}),
                  }}
                />
                <span
                  className="absolute top-full mt-1.5 w-full truncate text-center text-xs text-muted-foreground"
                  title={entry.label}
                >
                  {entry.label ||
                    (streaming ? (
                      <GalleryPlaceholder className="mx-auto mt-0.5 h-2 w-1/2 max-w-10" />
                    ) : null)}
                </span>
              </FigureLink>
            );
          })}
          {streaming &&
            byPosition(COLUMN_HEIGHTS)
              .slice(points.length)
              .map(({ key, item }) => (
                <PendingColumn height={item} key={`pending-${key}`} />
              ))}
        </div>
      )}
      <Sources {...origin} />
    </GalleryFrame>
  );
}

export const PieChartProps = z.object({
  ...common,
  points: z
    .array(point)
    .describe("One slice per point. Values are summed to make the whole"),
});

export function PieChartCard({
  title,
  caption,
  points: given,
  ...origin
}: Partial<z.infer<typeof PieChartProps>>) {
  const points = given ?? [];
  const streaming = useContext(GalleryStreamingContext);
  const size = 160;
  const stroke = 28;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = points.reduce(
    (sum, entry) => sum + (isValue(entry.value) ? entry.value : 0),
    0,
  );

  let travelled = 0;
  const slices = points.map((entry, index) => {
    const arc =
      total > 0 && isValue(entry.value)
        ? (entry.value / total) * circumference
        : 0;
    const slice = {
      ...entry,
      arc,
      offset: -travelled,
      colour: seriesColour(index),
    };
    travelled += arc;
    return slice;
  });

  return (
    <GalleryFrame caption={caption} pendingTitle={streaming} title={title}>
      {points.length === 0 || total <= 0 ? (
        <Empty shape="donut" />
      ) : (
        <div className="flex flex-wrap items-center gap-6">
          {/* One circle per slice: dasharray controls length and dashoffset controls start. */}
          <svg
            aria-hidden="true"
            className="shrink-0 -rotate-90"
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            width={size}
          >
            {byPosition(slices).map(({ item: slice, key }) => (
              <circle
                cx={size / 2}
                cy={size / 2}
                fill="none"
                key={key}
                r={radius}
                stroke={slice.colour}
                strokeDasharray={`${slice.arc} ${circumference - slice.arc}`}
                strokeDashoffset={slice.offset}
                strokeWidth={stroke}
              />
            ))}
          </svg>
          <ul className="min-w-0 flex-1 space-y-1.5">
            {byPosition(slices).map(({ item: slice, key }) => (
              <li className="flex items-center gap-2 text-sm" key={key}>
                <FigureLink
                  className="-mx-1 flex min-w-0 flex-1 items-center gap-2 px-1"
                  href={slice.link}
                  name={`${slice.label}: ${isValue(slice.value) ? `${Math.round((slice.value / total) * 100)}%` : ""}`}
                  wrap={false}
                >
                  <span
                    className="size-2.5 shrink-0 rounded-[3px]"
                    style={{ background: slice.colour }}
                  />
                  <span className="min-w-0 flex-1 truncate">{slice.label}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {isValue(slice.value)
                      ? `${Math.round((slice.value / total) * 100)}%`
                      : ""}
                  </span>
                </FigureLink>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Sources {...origin} />
    </GalleryFrame>
  );
}

/* -------------------------------------------------------------------------- Line and area */

const seriesSchema = z.object({
  name: z.string().describe("What this line is called"),
  values: z
    .array(z.number())
    .describe("One value per label, in the same order"),
});

export const LineChartProps = z.object({
  ...common,
  labels: z.array(z.string()).describe("The x axis, e.g. months"),
  series: z.array(seriesSchema).describe("One line per series"),
});

type LineArgs = z.infer<typeof LineChartProps>;

/**
 * Keep both ends of the scale and as many complete ticks as fit between them. A year's
 * months on a phone used to shrink to "J… F… M…". Measure the rendered type, including
 * after the font loads or the conversation narrows. Hidden ticks still take a measurement.
 */
function PlotLabels({ labels }: { labels: string[] }) {
  const axis = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = axis.current;
    if (!row || labels.length < 2) return;
    const ticks = Array.from(row.querySelectorAll("span"));
    const fit = () => {
      const bounds = ticks.map((tick) => tick.getBoundingClientRect());
      const end = bounds.at(-1);
      if (!end?.width) return;
      const gap = 5;
      let right = -Infinity;
      ticks.forEach((tick, i) => {
        const box = bounds[i];
        if (!box) return;
        const show =
          i === 0 ||
          box === end ||
          (box.left >= right + gap && box.right + gap <= end.left);
        tick.style.visibility = show ? "visible" : "hidden";
        if (show) right = box.right;
      });
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    for (const tick of ticks) observer.observe(tick);
    return () => observer.disconnect();
  }, [labels]);
  return (
    <div aria-hidden className="relative mt-1.5 ml-10 h-4" ref={axis}>
      {byPosition(labels).map(({ item: label, key }, i) => {
        const position = `${(100 * i) / Math.max(labels.length - 1, 1)}%`;
        return (
          <span
            className="absolute w-max max-w-[45%] truncate text-xs text-muted-foreground"
            key={key}
            style={{ left: position, translate: `-${position}` }}
          >
            {label}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Line and area are the same geometry, so they are the same function.
 *
 * Sharing the scaler keeps line and area charts aligned.
 */
function Plot({
  labels,
  series,
  filled,
}: { labels: string[]; series: { name: string; values: number[] }[] } & {
  filled: boolean;
}) {
  const redesign = useRedesignDrawn();
  const width = 520;
  const height = HEIGHT;
  const scale = chartScale(
    series.flatMap((line) => line.values).filter(isValue),
  );
  const steps = Math.max(labels.length - 1, 1);

  const xAt = (index: number) => (index / steps) * width;
  const yAt = (value: number) => (scale.percent(value) / 100) * height;

  return (
    <>
      <div className="relative mt-4 ml-10">
        <ChartGuides scale={scale} />
        <svg
          aria-hidden="true"
          className="relative block w-full overflow-visible"
          height={height}
          preserveAspectRatio="none"
          viewBox={`0 0 ${width} ${height}`}
        >
          {byPosition(series).map(({ item: line, key }, index) => {
            const points = line.values.map(
              (value, i) => `${xAt(i)},${yAt(value)}`,
            );
            const colour = seriesColour(index);
            return (
              <g key={key}>
                {filled ? (
                  <polygon
                    fill={colour}
                    fillOpacity={0.14}
                    points={`${xAt(0)},${yAt(0)} ${points.join(" ")} ${xAt(line.values.length - 1)},${yAt(0)}`}
                  />
                ) : null}
                <polyline
                  fill="none"
                  points={points.join(" ")}
                  stroke={colour}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                />
              </g>
            );
          })}
        </svg>
      </div>
      {redesign ? (
        <>
          <PlotLabels labels={labels} />
          <div className="sr-only">
            {byPosition(series).map(({ item: line, key }) => (
              <p key={key}>
                {line.name}.{" "}
                {labels
                  .map((label, i) => `${label} ${line.values[i] ?? "—"}`)
                  .join(", ")}
              </p>
            ))}
          </div>
        </>
      ) : (
        <div className="mt-1.5 ml-10 flex justify-between gap-2">
          {byPosition(labels).map(({ item: label, key }) => (
            <span className="truncate text-xs text-muted-foreground" key={key}>
              {label}
            </span>
          ))}
        </div>
      )}
      {series.length > 1 ? (
        <Legend
          items={series.map((line, index) => ({
            label: line.name,
            colour: seriesColour(index),
          }))}
        />
      ) : null}
    </>
  );
}

export function LineChartCard(args: Partial<LineArgs>) {
  const streaming = useContext(GalleryStreamingContext);
  const labels = args.labels ?? [];
  const series = (args.series ?? []).map((line) => ({
    name: line.name ?? "",
    values: line.values ?? [],
  }));
  return (
    <GalleryFrame
      caption={args.caption}
      pendingTitle={streaming}
      title={args.title}
    >
      {!series.some((line) => line.values.some(isValue)) ||
      labels.length === 0 ? (
        <Empty />
      ) : (
        <Plot filled={false} labels={labels} series={series} />
      )}
      <Sources {...args} />
    </GalleryFrame>
  );
}

export const AreaChartProps = LineChartProps;

export function AreaChartCard(args: Partial<LineArgs>) {
  const streaming = useContext(GalleryStreamingContext);
  const labels = args.labels ?? [];
  const series = (args.series ?? []).map((line) => ({
    name: line.name ?? "",
    values: line.values ?? [],
  }));
  return (
    <GalleryFrame
      caption={args.caption}
      pendingTitle={streaming}
      title={args.title}
    >
      {!series.some((line) => line.values.some(isValue)) ||
      labels.length === 0 ? (
        <Empty />
      ) : (
        <Plot filled labels={labels} series={series} />
      )}
      <Sources {...args} />
    </GalleryFrame>
  );
}

/* -------------------------------------------------------------------------- Progress */

export const ProgressChartProps = z.object({
  ...common,
  points: z
    .array(
      point.extend({
        target: z.number().describe("What the value is measured against"),
      }),
    )
    .describe("One row per thing being tracked"),
});

/**
 * Progress against a target, distinct from comparing independent bars.
 */
export function ProgressChartCard({
  title,
  caption,
  points: given,
  ...origin
}: Partial<z.infer<typeof ProgressChartProps>>) {
  const points = given ?? [];
  const streaming = useContext(GalleryStreamingContext);
  return (
    <GalleryFrame caption={caption} pendingTitle={streaming} title={title}>
      {points.length === 0 ? (
        <Empty shape="progress" />
      ) : (
        <ul className="space-y-3">
          {byPosition(points).map(({ item: entry, key }, index) => {
            const share =
              isValue(entry.value) && isValue(entry.target) && entry.target > 0
                ? Math.min((entry.value / entry.target) * 100, 100)
                : 0;
            return (
              <li key={key}>
                <FigureLink
                  className="-m-1 block p-1"
                  href={entry.link}
                  name={`${entry.label}: ${formatNumber(entry.value)} of ${formatNumber(entry.target)}`}
                  wrap={false}
                >
                  <div className="flex items-baseline justify-between gap-4 text-sm">
                    <span className="min-w-0 truncate">{entry.label}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {formatNumber(entry.value)} / {formatNumber(entry.target)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-foreground/5">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${share}%`,
                        background: seriesColour(index),
                      }}
                    />
                  </div>
                </FigureLink>
              </li>
            );
          })}
        </ul>
      )}
      <Sources {...origin} />
    </GalleryFrame>
  );
}

/** Gallery component registration kept beside the chart implementations. */
export const GALLERY: GalleryComponent[] = [
  {
    name: "showBarChart",
    title: "Bar chart",
    kind: "chart",
    summary: "Compares a few named things, such as teams or months, as bars.",
    description:
      "Show values as a bar chart. Use when comparing a handful of named things, teams, months, categories. Not for a trend over time, which is showLineChart. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
    parameters: BarChartProps,
    Component: BarChartCard as GalleryComponent["Component"],
    preview: {
      basis: "given",
      title: "Revenue by team",
      caption: "Sales leads, and Engineering is closing the gap.",
      points: [
        { label: "Sales", value: 120 },
        { label: "Engineering", value: 80 },
        { label: "Support", value: 45 },
      ],
    },
    confirmation: "The bar chart is now on screen for the person.",
  },
  {
    name: "showPieChart",
    title: "Donut chart",
    kind: "chart",
    summary: "Shows how a whole splits into parts, as a donut with a legend.",
    description:
      "Show how a whole is divided, as a donut with a legend. Use only when the parts sum to something meaningful, and prefer a bar chart above about six slices. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
    parameters: PieChartProps,
    Component: PieChartCard as GalleryComponent["Component"],
    preview: {
      basis: "given",
      title: "Where the month went",
      points: [
        { label: "Build", value: 48 },
        { label: "Support", value: 26 },
        { label: "Meetings", value: 26 },
      ],
    },
    confirmation: "The donut chart is now on screen for the person.",
  },
  {
    name: "showLineChart",
    title: "Line chart",
    kind: "chart",
    summary: "Shows how one or more values change over time.",
    description:
      "Show one or more series over an ordered axis, usually time. Every series must have one value per label.",
    parameters: LineChartProps,
    Component: LineChartCard as GalleryComponent["Component"],
    preview: {
      basis: "given",
      title: "Signups",
      caption: "Six weeks, one release.",
      labels: ["W1", "W2", "W3", "W4", "W5", "W6"],
      series: [{ name: "Signups", values: [120, 180, 160, 240, 300, 420] }],
    },
    confirmation: "The line chart is now on screen for the person.",
  },
  {
    name: "showAreaChart",
    title: "Area chart",
    kind: "chart",
    summary:
      "Shows how totals build up over time, with the area under each line filled.",
    description:
      "The same as showLineChart with the area under each line filled. Use for volume or accumulation rather than for a rate.",
    parameters: AreaChartProps,
    Component: AreaChartCard as GalleryComponent["Component"],
    preview: {
      basis: "given",
      title: "Storage used",
      caption: "Growing steadily since the migration.",
      labels: ["Jan", "Feb", "Mar", "Apr", "May"],
      series: [{ name: "TB", values: [12, 19, 26, 31, 44] }],
    },
    confirmation: "The area chart is now on screen for the person.",
  },
  {
    name: "showProgress",
    title: "Progress against target",
    kind: "chart",
    summary:
      "Shows how close each value is to its target, such as budget spent or work done.",
    description:
      "Show values against their targets as progress bars. Use for 'are we there yet' questions, budget spent against budget, done against planned. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
    parameters: ProgressChartProps,
    Component: ProgressChartCard as GalleryComponent["Component"],
    preview: {
      basis: "given",
      title: "Migration to the new runtime",
      caption: "Two services left.",
      points: [
        { label: "Services moved", value: 18, target: 20 },
        { label: "Tests ported", value: 240, target: 240 },
      ],
    },
    confirmation: "The progress chart is now on screen for the person.",
  },
];
