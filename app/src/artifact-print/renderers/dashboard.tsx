import type { DashboardContent, Widget } from "@openbot/shared/artifacts/kinds";
import { IconFilter } from "@tabler/icons-react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Card } from "@/components/ui/card";
import { DASHBOARD_WIDTH } from "../contract";
import {
  chartData,
  dashboardProvenance,
  filteredRows,
  filterLine,
  metricData,
  progressData,
  tableData,
} from "../dashboard-data";
import { PrintMetric } from "./blocks";
import { ChartSources, PrintChart } from "./chart";
import { PrintMarkdown } from "./markdown";
import { PrintTable } from "./table";

/** A widget's width on the 12-column grid when it doesn't say (kinds.ts). */
function spanOf(widget: Widget): number {
  if (widget.span) return widget.span;
  if (widget.type === "metric") return 3;
  if (widget.type === "table" || widget.type === "text") return 12;
  return 6;
}

/**
 * A dashboard on paper: 1280px wide, its widgets on a 12-column grid at their spans, each in the
 * gallery's card. Paper can't be filtered, so the filters' default values are applied and one line
 * under the title says what they are set to.
 */
export function PrintDashboard({
  title,
  content,
}: {
  title: string;
  content: DashboardContent;
}) {
  const filters = filterLine(content.filters);
  const provenance = dashboardProvenance(content);
  return (
    <div
      className="bg-background px-10 py-10"
      data-print-page="dashboard"
      style={{ width: DASHBOARD_WIDTH }}
    >
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {content.description ? (
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {content.description}
          </p>
        ) : null}
        {filters ? (
          <p
            className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground"
            data-print-filters=""
          >
            <IconFilter aria-hidden="true" className="size-3.5" />
            {filters}
          </p>
        ) : null}
      </header>
      <div className="print-dashboard-grid grid grid-cols-12 gap-4">
        {content.widgets.map((widget) => (
          <div
            className="flex min-w-0"
            data-print-widget={widget.type}
            key={widget.id}
            style={{
              gridColumn: `span ${spanOf(widget)} / span ${spanOf(widget)}`,
            }}
          >
            <WidgetView content={content} widget={widget} />
          </div>
        ))}
      </div>
      <ChartSources asOf={provenance.asOf} sources={provenance.sources} />
    </div>
  );
}

function WidgetView({
  widget,
  content,
}: {
  widget: Widget;
  content: DashboardContent;
}) {
  if (widget.type === "text") {
    return (
      <Card className="w-full px-4 py-3 text-sm">
        {widget.title ? (
          <p className="mb-1 font-medium">{widget.title}</p>
        ) : null}
        <PrintMarkdown className="print-tight">{widget.text}</PrintMarkdown>
      </Card>
    );
  }
  const dataset = content.datasets[widget.dataset];
  if (!dataset) return null;
  const rows = filteredRows(dataset, content.filters);
  switch (widget.type) {
    case "metric": {
      const metric = metricData(widget, dataset, rows);
      const column = dataset.columns.find((each) => each.key === widget.value);
      return (
        <Card className="w-full px-4 py-3.5">
          <PrintMetric
            metric={{
              label: metric.label,
              value: metric.value ?? "–",
              format:
                widget.format ??
                (column?.type === "currency" || column?.type === "percent"
                  ? column.type
                  : undefined),
              currency: widget.currency ?? column?.currency,
              decimals: widget.decimals ?? column?.decimals,
              change: metric.change,
              changeLabel:
                metric.change === undefined
                  ? undefined
                  : (widget.changeLabel ??
                    (widget.compare === "previous"
                      ? "vs previous"
                      : undefined)),
              higherIsBetter: widget.higherIsBetter,
            }}
          />
          {widget.caption ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {widget.caption}
            </p>
          ) : null}
        </Card>
      );
    }
    case "table": {
      const table = tableData(widget, dataset, rows);
      return (
        <GalleryFrame
          action={
            <Badge>
              {table.rows.length < table.total
                ? `${table.rows.length} of ${table.total} rows`
                : `${table.total} ${table.total === 1 ? "row" : "rows"}`}
            </Badge>
          }
          caption={widget.caption}
          title={widget.title ?? dataset.title}
        >
          <PrintTable columns={table.columns} rows={table.rows} />
        </GalleryFrame>
      );
    }
    case "progress":
      return (
        <GalleryFrame caption={widget.caption} title={widget.title}>
          <PrintChart data={progressData(widget, dataset, rows)} />
        </GalleryFrame>
      );
    default:
      return (
        <GalleryFrame caption={widget.caption} title={widget.title}>
          <div className="h-56">
            <PrintChart data={chartData(widget, dataset, rows)} />
          </div>
        </GalleryFrame>
      );
  }
}
