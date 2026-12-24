import { formatChange, formatValue } from "@openbot/shared/artifacts/format";
import type { ValueFormat } from "@openbot/shared/artifacts/kinds";
import {
  IconArrowDownRight,
  IconArrowRight,
  IconArrowUpRight,
} from "@/components/icons";
import { Badge, type Tone } from "@/components/gallery/frame";
import { cn } from "@/lib/utils";

export type MetricInput = {
  label: string;
  value: number | string | null;
  format?: ValueFormat;
  currency?: string;
  decimals?: number;
  change?: number | null;
  changeLabel?: string;
  higherIsBetter?: boolean;
};

/** Whether a change is good news: up when higher is better, down when it isn't. */
export function changeTone(
  change: number,
  higherIsBetter = true,
): Exclude<Tone, "caution"> {
  if (change === 0) return "neutral";
  return change > 0 === higherIsBetter ? "positive" : "negative";
}

export function metricText(metric: MetricInput): string {
  if (metric.value === null) return "–";
  if (typeof metric.value === "string") return metric.value;
  return formatValue(metric.value, {
    format: metric.format ?? "number",
    currency: metric.currency,
    decimals: metric.decimals,
  });
}

const SIZES = {
  default: { value: "text-2xl", label: "text-xs", change: "text-xs" },
  large: { value: "text-4xl", label: "text-lg", change: "text-base" },
  hero: { value: "text-7xl", label: "text-xl", change: "text-lg" },
  /** A slide's stat callout: the figure large, its label under it, as a slide states a number. */
  stat: { value: "text-6xl", label: "text-xl", change: "text-lg" },
} as const;

/**
 * One headline figure: its label, the figure, and how it moved, coloured by whether the move is
 * good. The change says so in words too, for anyone who can't tell the colours apart.
 */
export function MetricFigure({
  metric,
  size = "default",
  className,
  valueColor,
}: {
  metric: MetricInput;
  size?: keyof typeof SIZES;
  className?: string;
  /** A stat's figure in a colour of its own, such as the deck's lead colour. */
  valueColor?: string;
}) {
  const text = SIZES[size];
  const change = metric.change;
  const tone =
    typeof change === "number"
      ? changeTone(change, metric.higherIsBetter)
      : null;
  const Arrow =
    typeof change !== "number" || change === 0
      ? IconArrowRight
      : change > 0
        ? IconArrowUpRight
        : IconArrowDownRight;
  const label = (
    <p
      className={cn(
        "text-muted-foreground",
        size === "stat" ? "mt-2 text-pretty" : "truncate",
        text.label,
      )}
    >
      {metric.label}
    </p>
  );
  return (
    <div className={cn("min-w-0", className)} data-slot="artifact-metric">
      {size === "stat" ? null : label}
      <p
        className={cn(
          "font-semibold tracking-tight tabular-nums",
          size === "stat" ? "leading-none" : "mt-1",
          text.value,
        )}
        style={valueColor ? { color: valueColor } : undefined}
      >
        {metricText(metric)}
      </p>
      {size === "stat" ? label : null}
      {typeof change === "number" && tone ? (
        <p
          className={cn(
            "mt-2 flex flex-wrap items-center gap-1.5",
            text.change,
          )}
        >
          <span
            className={size === "default" ? undefined : "[&>span]:text-base"}
          >
            <Badge tone={tone}>
              <Arrow aria-hidden="true" className="mr-0.5 size-3.5" />
              {formatChange(change)}
              <span className="sr-only">
                {tone === "positive"
                  ? " (good)"
                  : tone === "negative"
                    ? " (bad)"
                    : ""}
              </span>
            </Badge>
          </span>
          {metric.changeLabel ? (
            <span className="text-muted-foreground">{metric.changeLabel}</span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
