import type { ReactNode } from "react";
import { MetricsCard } from "@/components/gallery/cards";
import {
  AreaChartCard,
  BarChartCard,
  LineChartCard,
  PieChartCard,
  ProgressChartCard,
} from "@/components/gallery/charts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { BotMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";

/*
 * STAND-INS FOR THE TYPED KINDS' OWN RENDERERS, drawn the way those will be: with OpenBot's own
 * components and tokens, from the kinds' content (shared/artifacts/kinds.ts). The renderers
 * themselves are built beside the viewer (`components/artifacts/kinds/`), and `ArtifactPreview`
 * takes them in place of these when they land. Each reads its content leniently: a field missing or
 * of the wrong type draws as nothing, never as a crash, because a Bot wrote it.
 */

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A cell, a value or `{ value, formula }`, as text. */
const text = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number") return value.toLocaleString();
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value && typeof value === "object" && "value" in value)
    return text((value as { value: unknown }).value);
  return "";
};
const number = (value: unknown): number => {
  if (value && typeof value === "object" && "value" in value)
    return number((value as { value: unknown }).value);
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export function DocumentPreview({ content }: { content: unknown }) {
  return (
    <article
      className="mx-auto w-full max-w-prose px-6 py-6 text-sm leading-relaxed"
      data-slot="artifact-document"
    >
      <BotMarkdown>{text(record(content).markdown)}</BotMarkdown>
    </article>
  );
}

function Bullets({ items }: { items: unknown[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm">
      {items.map((item, index) => {
        const nested = record(item);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: points are read in order and never reordered here.
          <li key={index}>
            {typeof item === "string" ? item : text(nested.text)}
            {list(nested.items).length > 0 ? (
              <Bullets items={list(nested.items)} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function Block({ block }: { block: Json }) {
  switch (block.type) {
    case "title":
      return (
        <p className="font-semibold text-2xl tracking-tight">
          {text(block.text)}
        </p>
      );
    case "bullets":
      return <Bullets items={list(block.items)} />;
    case "quote":
      return (
        <blockquote className="border-border border-l-2 pl-4 text-base italic">
          {text(block.text)}
        </blockquote>
      );
    case "metric":
      return (
        <div>
          <p className="text-muted-foreground text-xs">{text(block.label)}</p>
          <p className="font-semibold text-3xl tabular-nums">
            {text(block.value)}
          </p>
        </div>
      );
    case "text":
    case "callout":
      return <p className="text-sm leading-relaxed">{text(block.text)}</p>;
    default:
      return block.text ? <p className="text-sm">{text(block.text)}</p> : null;
  }
}

/** A deck, one 16:9 slide after another, each on its own surface. */
export function SlidesPreview({ content }: { content: unknown }) {
  const slides = list(record(content).slides).map(record);
  return (
    <ol
      aria-label="Slides"
      className="flex flex-col gap-4 p-4"
      data-slot="artifact-slides"
    >
      {slides.map((slide, index) => (
        <li
          aria-label={`Slide ${index + 1}`}
          className="relative flex aspect-video flex-col justify-center gap-4 overflow-hidden rounded-lg border border-border bg-background p-8"
          // biome-ignore lint/suspicious/noArrayIndexKey: a slide is its place in the deck.
          key={index}
        >
          {list(slide.blocks)
            .map(record)
            .map((block, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are read in order.
              <Block block={block} key={at} />
            ))}
          <span className="absolute right-3 bottom-2 text-muted-foreground text-xs tabular-nums">
            {index + 1}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A dataset's column, by its key: where it is in each row. */
function columnAt(dataset: Json, key: unknown): number {
  return list(dataset.columns).findIndex(
    (column) => record(column).key === key,
  );
}

/** Rows that share a label, added up, in the order the labels first appear. */
function pointsOf(dataset: Json, x: unknown, y: unknown) {
  const labelAt = columnAt(dataset, x);
  const valueAt = columnAt(dataset, y);
  const totals = new Map<string, number>();
  for (const row of list(dataset.rows).map(list)) {
    const label = text(row[labelAt]);
    totals.set(label, (totals.get(label) ?? 0) + number(row[valueAt]));
  }
  return [...totals].map(([label, value]) => ({ label, value }));
}

/** How wide a widget is on the dashboard's 12 columns: metric 3, charts 6, a table or text 12. */
function spanOf(widget: Json): number {
  const given = Number(widget.span);
  if (Number.isInteger(given) && given >= 1 && given <= 12) return given;
  if (widget.type === "metric") return 3;
  if (widget.type === "table" || widget.type === "text") return 12;
  return 6;
}

const SPANS: Record<number, string> = {
  3: "@2xl:col-span-3",
  4: "@2xl:col-span-4",
  6: "@2xl:col-span-6",
  8: "@2xl:col-span-8",
  9: "@2xl:col-span-9",
  12: "@2xl:col-span-12",
};

function Widget({ widget, dataset }: { widget: Json; dataset: Json }) {
  const title = text(widget.title) || undefined;
  const caption = text(widget.caption) || undefined;
  switch (widget.type) {
    case "metric": {
      const at = columnAt(dataset, widget.value);
      const rows = list(dataset.rows).map(list);
      const total = rows.reduce((sum, row) => sum + number(row[at]), 0);
      const label = text(record(list(dataset.columns)[at]).label);
      return (
        <MetricsCard
          caption={caption}
          metrics={[{ label, value: total.toLocaleString() }]}
          title={title}
        />
      );
    }
    case "bar":
    case "pie": {
      const points = pointsOf(dataset, widget.x, list(widget.y)[0]);
      const Chart = widget.type === "bar" ? BarChartCard : PieChartCard;
      return <Chart caption={caption} points={points} title={title} />;
    }
    case "line":
    case "area": {
      const labels = pointsOf(dataset, widget.x, list(widget.y)[0]).map(
        (point) => point.label,
      );
      const series = list(widget.y).map((y) => ({
        name: text(record(list(dataset.columns)[columnAt(dataset, y)]).label),
        values: pointsOf(dataset, widget.x, y).map((point) => point.value),
      }));
      const Chart = widget.type === "line" ? LineChartCard : AreaChartCard;
      return (
        <Chart
          caption={caption}
          labels={labels}
          series={series}
          title={title}
        />
      );
    }
    case "progress": {
      const labelAt = columnAt(dataset, widget.x);
      const valueAt = columnAt(dataset, widget.value);
      const targetAt = columnAt(dataset, widget.target);
      return (
        <ProgressChartCard
          caption={caption}
          points={list(dataset.rows)
            .map(list)
            .map((row) => ({
              label: text(row[labelAt]),
              value: number(row[valueAt]),
              target: number(row[targetAt]) || 1,
            }))}
          title={title}
        />
      );
    }
    case "table":
      return (
        <SheetTable
          dataset={dataset}
          only={list(widget.columns)}
          title={title}
        />
      );
    case "text":
      return (
        <div className="py-2 text-sm leading-relaxed">
          <BotMarkdown>{text(widget.text)}</BotMarkdown>
        </div>
      );
    default:
      return null;
  }
}

export function DashboardPreview({ content }: { content: unknown }) {
  const body = record(content);
  const datasets = record(body.datasets);
  const widgets = list(body.widgets).map(record);
  return (
    // A 12-column grid where the viewer is wide (full screen), one column beside a conversation.
    <div className="@container p-4" data-slot="artifact-dashboard">
      {text(body.description) ? (
        <p className="mb-2 text-muted-foreground text-sm">
          {text(body.description)}
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-x-4 @2xl:grid-cols-12">
        {widgets.map((widget, index) => (
          <div
            className={cn("min-w-0", SPANS[spanOf(widget)] ?? SPANS[6])}
            key={text(widget.id) || index}
          >
            <Widget
              dataset={record(datasets[text(widget.dataset)])}
              widget={widget}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function SheetTable({
  dataset,
  only,
  title,
}: {
  dataset: Json;
  /** The columns to show, by key, in order. Every column when empty. */
  only?: unknown[];
  title?: string;
}): ReactNode {
  const columns = list(dataset.columns).map(record);
  const shown =
    only && only.length > 0
      ? only
          .map((key) => columns.findIndex((column) => column.key === key))
          .filter((at) => at >= 0)
      : columns.map((_, at) => at);
  return (
    <figure className="my-2 min-w-0">
      {title ? (
        <figcaption className="mb-2 font-medium text-sm">{title}</figcaption>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              {shown.map((at) => (
                <TableHead key={at}>{text(columns[at]?.label)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list(dataset.rows)
              .map(list)
              .map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the sheet.
                <TableRow key={index}>
                  {shown.map((at) => (
                    <TableCell className="tabular-nums" key={at}>
                      {text(row[at])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </figure>
  );
}

export function SheetPreview({ content }: { content: unknown }) {
  const sheets = list(record(content).sheets).map(record);
  return (
    <div className="flex flex-col gap-6 p-4" data-slot="artifact-sheet">
      {sheets.map((sheet, index) => (
        <SheetTable
          dataset={sheet}
          // biome-ignore lint/suspicious/noArrayIndexKey: a tab is its place in the workbook.
          key={index}
          title={sheets.length > 1 ? text(sheet.name) : undefined}
        />
      ))}
    </div>
  );
}

/**
 * A diagram, as its source until the diagram renderer draws it: Mermaid and SVG a Bot wrote are
 * never put into this page as markup.
 */
export function DiagramPreview({ content }: { content: unknown }) {
  return (
    <div className="p-4" data-slot="artifact-diagram">
      <pre className="overflow-x-auto rounded-lg bg-muted p-4 font-mono text-xs leading-relaxed">
        {text(record(content).source)}
      </pre>
    </div>
  );
}
