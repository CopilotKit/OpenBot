import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

/** One bar of the chart: what it is read out as, and its count. */
export type DayBar = { key: string; label: string; value: number };

/** A bar's height, as the design's `--height`, a share of the tallest. */
function barHeight(
  part: number,
): CSSProperties & Record<`--${string}`, string> {
  return { "--height": `${(part * 100).toFixed(2)}%` };
}

/**
 * The design's day chart (`daysGraph`, prototype 17325): one bar a period, the one being read named
 * above the chart, and the range's two ends under it.
 *
 * The chart is one group of buttons, a bar each, reached with one Tab: the arrow keys, Home and End
 * move between them (a roving tabindex, as the WAI-ARIA toolbar pattern moves), and focusing or
 * pointing at one names it above the chart. Only the last one, or the one picked, is in the tab
 * order, as the design's `tabindex` is.
 */
export function DayBars({
  bars,
  chartLabel,
  ends,
  head,
}: {
  bars: readonly DayBar[];
  /** What the group is called, with how to move in it. */
  chartLabel: string;
  /** The first bar's tick and the last's. */
  ends: readonly [string, string];
  /** What sits at the left of the line above the chart, such as the interval's switch. */
  head?: ReactNode;
}) {
  const [picked, setPicked] = useState(bars.length - 1);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const max = Math.max(1, ...bars.map((bar) => bar.value));
  const at = Math.min(Math.max(0, picked), bars.length - 1);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const last = bars.length - 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : Math.max(
              0,
              Math.min(last, at + (event.key === "ArrowRight" ? 1 : -1)),
            );
    setPicked(next);
    buttons.current[next]?.focus();
  };
  return (
    <>
      <div className="org-chart-head" data-head={head ? "" : undefined}>
        {head}
        <div className="org-chart-read" data-slot="usage-read">
          {bars[at]?.label ?? null}
        </div>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, as the design's chart is, not a form's fieldset. */}
      <div
        aria-label={chartLabel}
        className="org-days"
        data-slot="usage-days"
        onKeyDown={move}
        role="group"
      >
        {bars.map((bar, index) => (
          <button
            aria-label={bar.label}
            className="org-day"
            data-picked={index === at ? "" : undefined}
            key={bar.key}
            onFocus={() => setPicked(index)}
            onPointerEnter={() => setPicked(index)}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            style={barHeight(bar.value / max)}
            tabIndex={index === at ? 0 : -1}
            type="button"
          >
            <span />
          </button>
        ))}
      </div>
      <div aria-hidden className="org-range-ends">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </div>
    </>
  );
}
