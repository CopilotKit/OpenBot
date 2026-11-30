import type {
  BulletItem,
  CalloutBlock,
  MetricBlock,
  QuoteBlock,
} from "@openbot/shared/artifacts/kinds";
import {
  IconAlertTriangle,
  IconArrowDownRight,
  IconArrowUpRight,
  IconCircleCheck,
  IconInfoCircle,
  IconQuote,
  IconShieldX,
} from "@tabler/icons-react";
import { Badge, type Tone } from "@/components/gallery/frame";
import { cn } from "@/lib/utils";
import { formatChange, formatValue } from "../format";
import { PrintMarkdown } from "./markdown";

export type BlockSize = "page" | "slide";

type Metric = Omit<MetricBlock, "type">;

/** Good or bad, from the change's sign and whether a fall is good (churn, cost). */
function changeTone(change: number, higherIsBetter = true): Tone {
  if (change === 0) return "neutral";
  return change > 0 === higherIsBetter ? "positive" : "negative";
}

export function metricValue(metric: Metric): string {
  return typeof metric.value === "number"
    ? formatValue(metric.value, metric)
    : metric.value;
}

/**
 * A headline figure: its label, the figure, and how it moved, as the gallery's headline figures
 * draw one. `hero` is the big-number slide's size.
 */
export function PrintMetric({
  metric,
  size = "page",
  hero = false,
}: {
  metric: Metric;
  size?: BlockSize;
  hero?: boolean;
}) {
  const tone =
    metric.change === undefined
      ? "neutral"
      : changeTone(metric.change, metric.higherIsBetter);
  return (
    <div className="min-w-0" data-print-metric="">
      <p
        className={cn(
          "truncate text-muted-foreground",
          hero ? "text-2xl" : size === "slide" ? "text-lg" : "text-xs",
        )}
      >
        {metric.label}
      </p>
      <p
        className={cn(
          "font-semibold tracking-tight tabular-nums",
          hero
            ? "mt-2 text-7xl"
            : size === "slide"
              ? "mt-1 text-5xl"
              : "mt-0.5 text-2xl",
        )}
      >
        {metricValue(metric)}
      </p>
      {metric.change !== undefined ? (
        size === "slide" ? (
          <p
            className={cn(
              "mt-3 flex items-center gap-1.5 font-medium",
              hero ? "text-2xl" : "text-lg",
              tone === "positive"
                ? "text-success"
                : tone === "negative"
                  ? "text-destructive"
                  : "text-muted-foreground",
            )}
          >
            {metric.change > 0 ? (
              <IconArrowUpRight aria-hidden="true" className="size-6" />
            ) : metric.change < 0 ? (
              <IconArrowDownRight aria-hidden="true" className="size-6" />
            ) : null}
            {formatChange(metric.change)}
            {metric.changeLabel ? (
              <span className="font-normal text-muted-foreground">
                {metric.changeLabel}
              </span>
            ) : null}
          </p>
        ) : (
          <p className="mt-1 flex items-center gap-1.5">
            <Badge tone={tone}>{formatChange(metric.change)}</Badge>
            {metric.changeLabel ? (
              <span className="text-xs text-muted-foreground">
                {metric.changeLabel}
              </span>
            ) : null}
          </p>
        )
      ) : null}
    </div>
  );
}

const CALLOUT = {
  neutral: {
    icon: IconInfoCircle,
    box: "bg-muted/60",
    mark: "text-muted-foreground",
  },
  positive: {
    icon: IconCircleCheck,
    box: "bg-success/10",
    mark: "text-success",
  },
  caution: {
    icon: IconAlertTriangle,
    box: "bg-warning/10",
    mark: "text-warning",
  },
  negative: {
    icon: IconShieldX,
    box: "bg-destructive/10",
    mark: "text-destructive",
  },
} as const;

/** A note set apart from the text, tinted by what it means: good news, heads up or a problem. */
export function PrintCallout({
  callout,
  size = "page",
}: {
  callout: Omit<CalloutBlock, "type">;
  size?: BlockSize;
}) {
  const look = CALLOUT[callout.tone ?? "neutral"];
  const Icon = look.icon;
  return (
    <aside
      className={cn(
        "print-avoid-break flex gap-3 rounded-lg",
        look.box,
        size === "slide" ? "gap-4 px-6 py-5 text-xl" : "px-4 py-3 text-sm",
      )}
      data-print-callout={callout.tone ?? "neutral"}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "shrink-0",
          look.mark,
          size === "slide" ? "mt-0.5 size-7" : "mt-px size-4.5",
        )}
      />
      <div className="min-w-0 flex-1">
        {callout.title ? (
          <p className="mb-1 font-semibold">{callout.title}</p>
        ) : null}
        <PrintMarkdown className="print-tight">{callout.text}</PrintMarkdown>
      </div>
    </aside>
  );
}

/** A quotation and who said it. On a slide, the quotation is the slide. */
export function PrintQuote({
  quote,
  size = "page",
  hero = false,
}: {
  quote: Omit<QuoteBlock, "type">;
  size?: BlockSize;
  hero?: boolean;
}) {
  if (size === "slide") {
    return (
      <figure className="print-avoid-break">
        <IconQuote
          aria-hidden="true"
          className={cn("text-primary/30", hero ? "size-16" : "size-10")}
        />
        <blockquote
          className={cn(
            "mt-4 font-medium tracking-tight text-balance",
            hero ? "text-5xl leading-tight" : "text-3xl leading-snug",
          )}
        >
          {quote.text}
        </blockquote>
        {quote.attribution ? (
          <figcaption
            className={cn(
              "mt-6 text-muted-foreground",
              hero ? "text-2xl" : "text-xl",
            )}
          >
            {quote.attribution}
          </figcaption>
        ) : null}
      </figure>
    );
  }
  return (
    <figure className="print-avoid-break my-6 border-l-2 border-primary/30 pl-5">
      <blockquote className="text-lg leading-relaxed italic">
        {quote.text}
      </blockquote>
      {quote.attribution ? (
        <figcaption className="mt-2 text-sm text-muted-foreground">
          {quote.attribution}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** Points on a slide, with sub-points one level down. */
export function PrintBullets({
  items,
  ordered,
  size = "slide",
}: {
  items: BulletItem[];
  ordered?: boolean;
  size?: BlockSize;
}) {
  const List = ordered ? "ol" : "ul";
  const text = size === "slide" ? "text-2xl" : "text-base";
  return (
    <List className={cn("space-y-4", text)}>
      {items.map((item, index) => {
        const words = typeof item === "string" ? item : item.text;
        const subs = typeof item === "string" ? [] : item.items;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: points are drawn in their given order
          <li className="flex gap-4" key={index}>
            {ordered ? (
              <span className="w-8 shrink-0 font-semibold text-primary tabular-nums">
                {index + 1}.
              </span>
            ) : (
              <span
                aria-hidden="true"
                className="mt-3 size-2 shrink-0 rounded-full bg-primary"
              />
            )}
            <div className="min-w-0 flex-1">
              <PrintMarkdown className="print-tight leading-snug">
                {words}
              </PrintMarkdown>
              {subs.length > 0 ? (
                <ul className="mt-2 space-y-1.5 text-xl text-muted-foreground">
                  {subs.map((sub, at) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: points are drawn in their given order
                    <li className="flex gap-3" key={at}>
                      <span
                        aria-hidden="true"
                        className="mt-2.5 h-0.5 w-3 shrink-0 bg-muted-foreground/60"
                      />
                      <PrintMarkdown className="print-tight min-w-0 flex-1 leading-snug">
                        {sub}
                      </PrintMarkdown>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </li>
        );
      })}
    </List>
  );
}
