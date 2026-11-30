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
 * components and tokens. The renderers themselves are built beside the viewer
 * (`components/artifacts/kinds/`), and `ArtifactPreview` takes them in place of these when they land.
 * Each reads its content leniently: a field missing or of the wrong type draws as nothing, never as
 * a crash, because a Bot wrote it.
 */

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "number"
      ? String(value)
      : "";

export function DocumentPreview({ content }: { content: unknown }) {
  const markdown = text(record(content).markdown);
  return (
    <article
      className="mx-auto w-full max-w-prose px-6 py-6 text-sm leading-relaxed"
      data-slot="artifact-document"
    >
      <BotMarkdown>{markdown}</BotMarkdown>
    </article>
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
      return (
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          {list(block.items).map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: bullets are read in order and never reordered here.
            <li key={index}>{text(item)}</li>
          ))}
        </ul>
      );
    case "quote":
      return (
        <blockquote className="border-border border-l-2 pl-4 text-base italic">
          {text(block.text)}
        </blockquote>
      );
    case "text":
      return <p className="text-sm leading-relaxed">{text(block.text)}</p>;
    default:
      return block.text ? <p className="text-sm">{text(block.text)}</p> : null;
  }
}

/** A deck, one 16:9 slide after another, each a card on the panel. */
export function SlidesPreview({ content }: { content: unknown }) {
  const slides = list(record(content).slides).map(record);
  return (
    <ol className="flex flex-col gap-4 p-4" aria-label="Slides">
      {slides.map((slide, index) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: a slide is its place in the deck.
          key={index}
          aria-label={`Slide ${index + 1}`}
          className="relative flex aspect-video flex-col justify-center gap-4 overflow-hidden rounded-lg border border-border bg-background p-8"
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

/** A dataset's rows as points: the first field names the point, the second is its value. */
function pointsOf(dataset: Json, fields: string[]) {
  const columns = list(dataset.columns).map((column) =>
    text(record(column).name),
  );
  const rows = list(dataset.rows).map(list);
  const labelAt = Math.max(columns.indexOf(fields[0] ?? ""), 0);
  const valueAt = Math.max(columns.indexOf(fields[1] ?? ""), 1);
  return rows.map((row) => ({
    label: text(row[labelAt]),
    value: Number(row[valueAt]) || 0,
  }));
}

export function DashboardPreview({ content }: { content: unknown }) {
  const body = record(content);
  const datasets = record(body.datasets);
  const widgets = list(body.widgets).map(record);
  return (
    // Two columns where the viewer is wide (full screen), one in the panel beside a conversation.
    <div className="@container p-4">
      <div className="grid grid-cols-1 gap-x-4 @2xl:grid-cols-2">
        {widgets.map((widget, index) => {
          const dataset = record(datasets[text(widget.dataset)]);
          const fields = list(widget.fields).map(text);
          const points = pointsOf(dataset, fields);
          const title = text(widget.title) || undefined;
          const wide = Number(widget.span) >= 2 || widget.type === "table";
          let drawn: ReactNode = null;
          switch (widget.type) {
            case "metric":
              drawn = (
                <MetricsCard
                  metrics={points.slice(0, 6).map((point) => ({
                    label: point.label,
                    value: point.value.toLocaleString(),
                  }))}
                  title={title}
                />
              );
              break;
            case "bar":
              drawn = <BarChartCard points={points} title={title} />;
              break;
            case "pie":
              drawn = <PieChartCard points={points} title={title} />;
              break;
            case "line":
            case "area": {
              const Chart =
                widget.type === "line" ? LineChartCard : AreaChartCard;
              drawn = (
                <Chart
                  labels={points.map((point) => point.label)}
                  series={[
                    {
                      name: fields[1] ?? "",
                      values: points.map((point) => point.value),
                    },
                  ]}
                  title={title}
                />
              );
              break;
            }
            case "progress":
              drawn = (
                <ProgressChartCard
                  points={points.map((point) => ({ ...point, target: 100 }))}
                  title={title}
                />
              );
              break;
            case "table":
              drawn = (
                <SheetTable
                  columns={list(dataset.columns)}
                  rows={list(dataset.rows)}
                  title={title}
                />
              );
              break;
            default:
              drawn = text(widget.text) ? (
                <p className="py-2 text-sm leading-relaxed">
                  {text(widget.text)}
                </p>
              ) : null;
          }
          return (
            <div
              className={cn("min-w-0", wide && "@2xl:col-span-2")}
              key={text(widget.id) || index}
            >
              {drawn}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SheetTable({
  columns,
  rows,
  title,
}: {
  columns: unknown[];
  rows: unknown[];
  title?: string;
}) {
  return (
    <figure className="my-2 min-w-0">
      {title ? (
        <figcaption className="mb-2 font-medium text-sm">{title}</figcaption>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map(record).map((column, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a column is its place in the sheet.
                <TableHead key={index}>{text(column.name)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(list).map((row, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the sheet.
              <TableRow key={index}>
                {row.map((cell, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its place in the row.
                  <TableCell className="tabular-nums" key={at}>
                    {text(cell)}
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
    <div className="flex flex-col gap-6 p-4">
      {sheets.map((sheet, index) => (
        <SheetTable
          columns={list(sheet.columns)}
          // biome-ignore lint/suspicious/noArrayIndexKey: a sheet is its place in the workbook.
          key={index}
          rows={list(sheet.rows)}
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
  const body = record(content);
  return (
    <div className="p-4">
      <pre className="overflow-x-auto rounded-lg bg-muted p-4 font-mono text-xs leading-relaxed">
        {text(body.source)}
      </pre>
    </div>
  );
}
