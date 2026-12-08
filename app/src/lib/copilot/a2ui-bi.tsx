import {
  formatChange,
  formatCompact,
  formatValue,
} from "@openbot/shared/artifacts/format";
import { type ReactNode, useEffect, useState } from "react";
import { z } from "zod";
import { changeTone } from "@/components/artifacts/kinds/metric";
import {
  Badge as GalleryBadge,
  isWebAddress,
} from "@/components/gallery/frame";
import { byPosition } from "@/components/gallery/positions";
import {
  IconArrowDownRight,
  IconArrowRight,
  IconArrowUpRight,
  IconCalendarTime,
  IconDatabase,
  IconFilter,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/*
 * The business-intelligence components of OpenBot's catalog: a KPI card, the filters of an answer and
 * the line that says where its figures came from. With the catalog's Chart and Table they make the
 * shape Power BI, Tableau and Looker give a question about the business: the number, the bars that
 * compare it, the exact values, and the source, dates, units and filters beside them.
 *
 * Offered to every Bot that draws with the catalog, over AG-UI, built in or connected alike. The
 * descriptions are prompts, written for a model.
 */

const format = z
  .enum(["number", "currency", "percent"])
  .optional()
  .describe(
    'How the figure reads. "percent" takes a fraction: 0.42 reads 42%. Default "number"',
  );
const currency = z
  .string()
  .optional()
  .describe('For "currency", the ISO 4217 code. Default "USD"');

/* ------------------------------------------------------------------------------------ KpiCard */

export const kpiCardProps = z.object({
  label: z.string().describe('What is measured, e.g. "Bookings"'),
  value: z
    .number()
    .optional()
    .describe(
      "The figure, a raw number (10200000, not 10.2M). Leave out when you give numerator and denominator",
    ),
  numerator: z
    .number()
    .optional()
    .describe(
      "For a rate, the count it is of, e.g. deals won. The card divides it by denominator itself",
    ),
  denominator: z
    .number()
    .optional()
    .describe("For a rate, the count it is out of, e.g. deals closed"),
  format,
  currency,
  unit: z
    .string()
    .optional()
    .describe('For a count that is not money, its unit, e.g. "deals"'),
  period: z
    .string()
    .optional()
    .describe('What the figure covers, e.g. "Q3 2026"'),
  previous: z
    .number()
    .optional()
    .describe(
      "The same measure for the period it is compared with, a raw number. The card works out the change itself; never pass a change you worked out",
    ),
  previousLabel: z
    .string()
    .optional()
    .describe('The period compared with, e.g. "vs Q2 2026"'),
  goodWhen: z
    .enum(["up", "down"])
    .optional()
    .describe(
      'Which way is good news, for the colour of the change: "down" for costs, churn or time taken. Default "up"',
    ),
  caption: z
    .string()
    .optional()
    .describe("One line under the figure: what to take from it"),
});

export const KPI_CARD_DESCRIPTION =
  "One headline figure: what's the number? Its label and period, the figure written short ($10.2M), and, given previous, the change as a green or red badge (+9.8% vs Q2) with the amount. Pass raw numbers and let the card work out the change, or for a rate pass numerator and denominator and let it work out the percent: never a figure you computed yourself. Put several side by side in a Grid. Put it first, above the Chart that breaks it down.";

type KpiCardProps = Partial<z.infer<typeof kpiCardProps>>;

function isFigure(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A change in a percent, in percentage points: 24% to 27% is "+3 pts", not "+12.5%". */
function points(change: number): string {
  const amount = Math.round(Math.abs(change) * 1000) / 10;
  if (amount === 0) return "0 pts";
  return `${change > 0 ? "+" : "−"}${amount} pts`;
}

/**
 * The figures of a KPI card, worked out from what the Bot gave: the value, or the rate from its
 * counts; and the change from the previous value, relative for an amount and in points for a rate.
 */
export function kpiFigures(props: KpiCardProps) {
  const fromCounts =
    !isFigure(props.value) &&
    isFigure(props.numerator) &&
    isFigure(props.denominator) &&
    props.denominator !== 0;
  const value = fromCounts
    ? (props.numerator as number) / (props.denominator as number)
    : isFigure(props.value)
      ? props.value
      : undefined;
  const kind = props.format ?? (fromCounts ? "percent" : "number");
  const options = { format: kind, currency: props.currency };
  const unit =
    props.unit?.trim() && kind === "number" ? ` ${props.unit.trim()}` : "";
  const short =
    value === undefined
      ? undefined
      : `${Math.abs(value) >= 10_000 ? formatCompact(value, options) : formatValue(value, options)}${unit}`;
  const exact =
    value === undefined ? undefined : `${formatValue(value, options)}${unit}`;
  const previous = isFigure(props.previous) ? props.previous : undefined;
  const difference =
    value !== undefined && previous !== undefined
      ? value - previous
      : undefined;
  // Relative for an amount, in points for a rate; nothing when there is nothing to divide by.
  const change =
    difference === undefined
      ? undefined
      : kind === "percent"
        ? difference
        : previous !== 0
          ? difference / Math.abs(previous as number)
          : undefined;
  const changeText =
    change === undefined
      ? undefined
      : kind === "percent"
        ? points(change)
        : formatChange(change);
  const amount =
    difference === undefined || kind === "percent" || difference === 0
      ? undefined
      : `${difference > 0 ? "+" : "−"}${formatCompact(Math.abs(difference), options)}${unit}`;
  return {
    value,
    short,
    exact,
    change,
    changeText,
    amount,
    counts: fromCounts
      ? `${formatValue(props.numerator as number)} of ${formatValue(props.denominator as number)}`
      : undefined,
  };
}

/**
 * A KPI card: the figure, its label and period, and how it moved against the period it is compared
 * with. Drawn as a dashboard artifact's metric figure is (artifacts/kinds/metric.tsx), the same badge
 * and arrows, so a KPI reads the same in either: the badge says good or bad in colour and in words.
 * A rate's change is in percentage points (24% to 27% is "+3 pts"), never a percent of a percent.
 *
 * The change is worked out here, never taken from the Bot. Looker's single value leaves the change
 * to a calculation the analyst writes; a model writing it is a model doing arithmetic, which is the
 * figure most often wrong. Atai's V1.5: the model gives the inputs, the component does the maths.
 */
export function A2UIKpiCard(props: KpiCardProps) {
  const figures = kpiFigures(props);
  const tone =
    figures.change === undefined
      ? undefined
      : changeTone(figures.change, props.goodWhen !== "down");
  const Arrow =
    figures.change === undefined || figures.change === 0
      ? IconArrowRight
      : figures.change > 0
        ? IconArrowUpRight
        : IconArrowDownRight;
  const comparison = [props.previousLabel?.trim(), figures.amount]
    .filter(Boolean)
    .join(" · ");
  const period = props.period?.trim();
  return (
    <div className="flex w-full min-w-0 flex-col" data-slot="kpi-card">
      <p className="flex min-w-0 items-baseline gap-1.5 text-sm text-muted-foreground">
        <span className="truncate" data-slot="kpi-label">
          {props.label}
        </span>
        {period ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="shrink-0" data-slot="kpi-period">
              {period}
            </span>
          </>
        ) : null}
      </p>
      <p
        className="mt-1 text-3xl leading-tight font-semibold tracking-tight tabular-nums"
        data-slot="kpi-value"
        title={figures.exact}
      >
        <span aria-hidden={figures.exact !== figures.short || undefined}>
          {figures.short ?? "–"}
        </span>
        {figures.exact && figures.exact !== figures.short ? (
          <span className="sr-only">{figures.exact}</span>
        ) : null}
      </p>
      {figures.changeText && tone ? (
        <p
          className="mt-2 flex flex-wrap items-center gap-1.5 text-xs"
          data-slot="kpi-change"
        >
          <GalleryBadge tone={tone}>
            <Arrow aria-hidden="true" className="mr-0.5 size-3.5" />
            {figures.changeText}
            <span className="sr-only">
              {tone === "positive"
                ? " (good)"
                : tone === "negative"
                  ? " (bad)"
                  : ""}
            </span>
          </GalleryBadge>
          {comparison ? (
            <span className="text-muted-foreground">{comparison}</span>
          ) : null}
        </p>
      ) : null}
      {figures.counts ? (
        <p className="mt-1 text-xs text-muted-foreground tabular-nums">
          {figures.counts}
        </p>
      ) : null}
      {props.caption?.trim() ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {props.caption.trim()}
        </p>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------------------------- FilterBar */

const filterOption = z.object({
  label: z.string().describe('What the person reads, e.g. "EMEA"'),
  value: z.string().describe("What is sent back to you when it is picked"),
});

const filterSchema = z.object({
  id: z.string().describe('The key sent back to you, e.g. "region"'),
  label: z.string().describe('What it filters, e.g. "Region"'),
  kind: z
    .enum(["date", "category"])
    .optional()
    .describe(
      '"date" for a period, "category" for anything else. Default "category"',
    ),
  value: z.string().describe("The option in effect now"),
  options: z
    .array(filterOption)
    .describe('The choices. Give a category an "All" option'),
});

export const filterBarProps = z.object({
  filters: z
    .array(filterSchema)
    .describe(
      "The filters of the answer, one to four, each always showing what it is set to",
    ),
});

export const FILTER_BAR_DESCRIPTION =
  'The date and category filters of an answer, always showing what each is set to. Put it at the top. Bind onChange to an event, e.g. "onChange": {"event": {"name": "filter", "userMessage": "Apply the new filters"}}: when the person picks another option you get its context { filter, value, label, filters }, then fetch the data again and update every component of the surface in place, the FilterBar\'s values included.';

type Filter = z.infer<typeof filterSchema>;
type FilterBarProps = Partial<z.infer<typeof filterBarProps>> & {
  onChange?: (args: {
    filter: string;
    value: string;
    label: string;
    filters: Record<string, string>;
  }) => unknown;
};

/** The current values of the filters, by id, as the Bot set them. */
function valuesOf(filters: readonly Partial<Filter>[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const filter of filters)
    if (typeof filter?.id === "string" && typeof filter.value === "string")
      values[filter.id] = filter.value;
  return values;
}

/**
 * The filters of an answer, each a small select that always says what it is set to, as Power BI's
 * slicers and Looker's filter bar do. Picking an option sends the event the Bot bound, with every
 * filter's value, and the Bot fetches again and redraws; until it does, the pick shows as made.
 * The values the Bot sends back win over a pick, so the bar always agrees with the answer.
 */
export function A2UIFilterBar({ filters: given, onChange }: FilterBarProps) {
  const filters = Array.isArray(given) ? given : [];
  const fromBot = valuesOf(filters);
  const botKey = JSON.stringify(fromBot);
  const [picked, setPicked] = useState<Record<string, string>>({});
  // The Bot's new values replace the person's picks.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the Bot's values change, by their content.
  useEffect(() => setPicked({}), [botKey]);
  const current = { ...fromBot, ...picked };
  return (
    <fieldset
      aria-label="Filters"
      className="m-0 flex w-full min-w-0 flex-wrap items-center gap-2 border-0 p-0"
      data-slot="filter-bar"
    >
      {byPosition(filters).map(({ item: filter, key }) => {
        if (!filter?.id) return null;
        const options = Array.isArray(filter.options) ? filter.options : [];
        const value = current[filter.id] ?? "";
        const chosen = options.find((option) => option?.value === value);
        const Icon = filter.kind === "date" ? IconCalendarTime : IconFilter;
        return (
          <Select
            key={key}
            onValueChange={(next) => {
              if (typeof next !== "string" || !filter.id) return;
              const option = options.find((entry) => entry?.value === next);
              const filtersNow = { ...current, [filter.id]: next };
              setPicked((was) => ({ ...was, [filter.id as string]: next }));
              void onChange?.({
                filter: filter.id,
                value: next,
                label: option?.label ?? next,
                filters: filtersNow,
              });
            }}
            value={value}
          >
            <SelectTrigger
              aria-label={filter.label ?? filter.id}
              className="max-w-full"
              data-filter={filter.id}
              size="sm"
            >
              <SelectValue>
                <Icon
                  aria-hidden="true"
                  className="inline size-3.5 align-[-2px] text-muted-foreground"
                />
                <span className="text-muted-foreground">{filter.label}</span>
                {chosen?.label ?? value}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {byPosition(options).map(({ item: option, key: at }) =>
                option?.value !== undefined ? (
                  <SelectItem key={at} value={option.value}>
                    {option.label ?? option.value}
                  </SelectItem>
                ) : null,
              )}
            </SelectContent>
          </Select>
        );
      })}
    </fieldset>
  );
}

/* --------------------------------------------------------------------------------- SourceNote */

export const sourceNoteProps = z.object({
  source: z
    .string()
    .describe(
      'Where the figures were read, named as a person would, e.g. "revops_gold.bookings (Databricks)"',
    ),
  url: z
    .string()
    .optional()
    .describe("A web address for the source, only one you actually have"),
  dateRange: z
    .string()
    .optional()
    .describe('The dates the figures cover, e.g. "1 Jul – 30 Sep 2026"'),
  units: z.string().optional().describe('e.g. "USD" or "deals"'),
  filters: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .optional()
    .describe(
      'The filters in effect, e.g. [{ "label": "Region", "value": "All" }]',
    ),
  asOf: z
    .string()
    .optional()
    .describe("When the data was read or last refreshed"),
  sample: z
    .boolean()
    .optional()
    .describe(
      "True for sample or made-up data, so it is never taken for real figures",
    ),
});

export const SOURCE_NOTE_DESCRIPTION =
  "Where the figures of an answer came from: the source, the dates they cover, the units and the filters in effect, in one quiet line. Put one at the foot of every answer drawn from data, and keep it in step when a filter changes. Set sample for sample data.";

type SourceNoteProps = Partial<z.infer<typeof sourceNoteProps>>;

/**
 * The line under an answer that says where its figures came from, what dates and units they are in
 * and what they are filtered to, as the gallery's charts say their sources. Every BI answer carries
 * it: a figure without its source and period is a figure nobody can check.
 */
export function A2UISourceNote({
  source,
  url,
  dateRange,
  units,
  filters,
  asOf,
  sample,
}: SourceNoteProps) {
  const named = source?.trim();
  const parts: { key: string; node: ReactNode }[] = [];
  if (dateRange?.trim()) parts.push({ key: "dates", node: dateRange.trim() });
  if (units?.trim()) parts.push({ key: "units", node: units.trim() });
  for (const [index, filter] of (Array.isArray(filters)
    ? filters
    : []
  ).entries())
    if (filter?.label && filter.value)
      parts.push({
        key: `filter-${index}`,
        node: `${filter.label}: ${filter.value}`,
      });
  if (asOf?.trim()) parts.push({ key: "as-of", node: `As of ${asOf.trim()}` });
  /*
   * Each item carries the separator before it, and the line is drawn a separator's width to the
   * left of its box, which clips what lies past its left edge. Whichever item starts a line, the
   * first or one that wrapped, has its separator out of sight, so no line begins "· USD". Before,
   * the separators sat between items and a wrapped line began with one (staging, 2026-12-07).
   */
  const SPACER = "inline-block w-3 shrink-0 text-center";
  return (
    <p
      className="w-full min-w-0 overflow-hidden text-xs text-muted-foreground"
      data-slot="source-note"
    >
      <span className="-ml-3 flex flex-wrap items-center gap-y-1">
        <span className="flex min-w-0 items-center">
          <span aria-hidden="true" className={SPACER} />
          <IconDatabase
            aria-hidden="true"
            className="mr-1.5 size-3.5 shrink-0"
          />
          <span>
            {"Source: "}
            {named && isWebAddress(url) ? (
              <a
                className="underline underline-offset-2 hover:text-foreground"
                href={url}
                rel="noreferrer noopener"
                target="_blank"
              >
                {named}
              </a>
            ) : (
              (named ?? "")
            )}
          </span>
        </span>
        {parts.map((part) => (
          <span className="flex min-w-0 items-center" key={part.key}>
            <span aria-hidden="true" className={SPACER}>
              {"· "}
            </span>
            <span>{part.node}</span>
          </span>
        ))}
        {sample ? (
          <span className="flex items-center">
            <span aria-hidden="true" className={SPACER} />
            <Badge data-slot="sample-data" variant="warning">
              Sample data
            </Badge>
          </span>
        ) : null}
      </span>
    </p>
  );
}
