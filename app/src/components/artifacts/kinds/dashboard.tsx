import {
  chartData,
  type FilterState,
  filteredRows,
  filterOptions,
  initialFilterState,
  metricData,
  progressData,
  tableData,
} from "@openbot/shared/artifacts/dashboard-data";
import type {
  DashboardContent,
  DashboardFilter,
  Widget,
} from "@openbot/shared/artifacts/kinds";
import { useState } from "react";
import { GalleryFrame, UnboxedFrames } from "@/components/gallery/frame";
import { IconFilterOff, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ArtifactChart } from "./chart";
import { artifactTheme, designAttribute } from "./designs";
import { ArtifactMarkdown } from "./markdown";
import { useArtifactMedium } from "./medium";
import { MetricFigure } from "./metric";
import { ArtifactTable } from "./table";
import { ArtifactThemeScope } from "./theme";
import { ScaledThumbnail } from "./thumbnail";
import type { KindViewProps } from "./types";

/**
 * A dashboard: its widgets in a 12-column grid, each in the gallery's card, reading the datasets
 * through the viewer's filters. Filters are this viewer's state and never change the content. In
 * a narrow panel figures sit two to a row and everything else takes the full width.
 */

const DEFAULT_SPAN: Record<Widget["type"], number> = {
  metric: 3,
  bar: 6,
  line: 6,
  area: 6,
  pie: 6,
  progress: 6,
  table: 12,
  text: 12,
};

/** Written out whole so Tailwind sees every class. */
const SPAN_CLASS: Record<number, string> = {
  1: "@3xl:col-span-1",
  2: "@3xl:col-span-2",
  3: "@3xl:col-span-3",
  4: "@3xl:col-span-4",
  5: "@3xl:col-span-5",
  6: "@3xl:col-span-6",
  7: "@3xl:col-span-7",
  8: "@3xl:col-span-8",
  9: "@3xl:col-span-9",
  10: "@3xl:col-span-10",
  11: "@3xl:col-span-11",
  12: "@3xl:col-span-12",
};

const ALL = "";

function FilterControl({
  content,
  filter,
  value,
  onChange,
}: {
  content: DashboardContent;
  filter: DashboardFilter;
  value: string;
  onChange: (value: string) => void;
}) {
  if (filter.type === "search") {
    return (
      <SearchInput
        aria-label={filter.label}
        className="w-full @xl:w-56"
        onChange={(event) => onChange(event.target.value)}
        placeholder={filter.label}
        value={value}
      >
        <InputGroupAddon>
          <IconSearch aria-hidden="true" />
        </InputGroupAddon>
      </SearchInput>
    );
  }
  const options = filterOptions(content, filter);
  const items = [
    { value: ALL, label: "All" },
    ...options.map((option) => ({ value: option, label: option })),
  ];
  return (
    <Select
      onValueChange={(next) => onChange(typeof next === "string" ? next : ALL)}
      value={value}
    >
      <SelectTrigger aria-label={filter.label} className="min-w-40" size="sm">
        <SelectValue>
          <span className="text-muted-foreground">{filter.label}</span>
          {items.find((item) => item.value === value)?.label ?? value}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value || "all"} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function WidgetView({
  widget,
  content,
  state,
}: {
  widget: Widget;
  content: DashboardContent;
  state: FilterState;
}) {
  const onPaper = useArtifactMedium() === "print";
  const frame = "my-0 h-full max-w-none";
  if (widget.type === "text") {
    return (
      <GalleryFrame
        caption={widget.caption}
        className={frame}
        title={widget.title}
      >
        <ArtifactMarkdown className="text-sm">{widget.text}</ArtifactMarkdown>
      </GalleryFrame>
    );
  }
  const dataset = content.datasets[widget.dataset];
  if (!dataset) return null;
  const rows = filteredRows(dataset, content.filters, state);
  const sources = { sources: dataset.sources, asOf: dataset.asOf };
  switch (widget.type) {
    case "metric": {
      const data = metricData(widget, dataset, rows);
      const column = dataset.columns.find(
        (entry) => entry.key === widget.value,
      );
      return (
        <GalleryFrame className={frame}>
          <MetricFigure
            metric={{
              label: widget.title ?? column?.label ?? widget.value,
              value: data.value,
              format:
                widget.format ??
                (column?.type === "currency" || column?.type === "percent"
                  ? column.type
                  : "number"),
              currency: widget.currency ?? column?.currency,
              decimals: widget.decimals,
              change: data.change,
              changeLabel: widget.changeLabel,
              higherIsBetter: widget.higherIsBetter,
            }}
          />
          {widget.caption ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {widget.caption}
            </p>
          ) : null}
        </GalleryFrame>
      );
    }
    case "progress": {
      const data = progressData(widget, dataset, rows);
      return (
        <ArtifactChart
          className={frame}
          spec={{
            chart: "progress",
            title: widget.title,
            caption: widget.caption,
            labels: data.labels,
            series: [{ name: widget.value, values: data.values }],
            targets: data.targets,
            format: widget.format,
            currency: widget.currency,
            decimals: widget.decimals,
            ...sources,
          }}
        />
      );
    }
    case "table": {
      const data = tableData(widget, dataset, rows);
      return (
        <ArtifactTable
          caption={widget.caption}
          className={frame}
          columns={data.columns}
          maxHeight={onPaper ? undefined : 420}
          rows={data.rows}
          title={widget.title}
        />
      );
    }
    default: {
      const data = chartData(widget, dataset, rows);
      const value = dataset.columns.find((entry) => entry.key === widget.y[0]);
      return (
        <ArtifactChart
          className={frame}
          spec={{
            chart: widget.type,
            title: widget.title,
            caption: widget.caption,
            labels: data.labels,
            series: data.series,
            stacked: widget.stacked,
            horizontal: widget.horizontal,
            format:
              widget.format ??
              (value?.type === "currency" || value?.type === "percent"
                ? value.type
                : undefined),
            currency: widget.currency ?? value?.currency,
            decimals: widget.decimals,
            ...sources,
          }}
        />
      );
    }
  }
}

export function DashboardView({
  content,
  theme,
  mode,
}: KindViewProps<DashboardContent>) {
  const { theme: merged, inDefault } = artifactTheme(content.theme, theme);
  // Paper can't be filtered: the filters' defaults apply, and the print page says what they are.
  const onPaper = useArtifactMedium() === "print";
  const [state, setState] = useState<FilterState>(() =>
    initialFilterState(content),
  );
  const filters = content.filters ?? [];
  const filtered = Object.values(state).some((value) => value !== "");
  const thumbnail = mode === "thumbnail";
  const widgets = thumbnail ? content.widgets.slice(0, 6) : content.widgets;

  const grid = (
    <div
      className="grid grid-cols-12 gap-x-4 gap-y-8 @3xl:gap-x-10 @3xl:gap-y-12"
      data-slot="dashboard-grid"
    >
      {widgets.map((widget) => {
        const span = widget.span ?? DEFAULT_SPAN[widget.type];
        return (
          <div
            className={cn(
              "min-w-0",
              widget.type === "metric" ? "col-span-6" : "col-span-12",
              SPAN_CLASS[span],
            )}
            data-widget={widget.type}
            data-widget-id={widget.id}
            key={widget.id}
          >
            <WidgetView content={content} state={state} widget={widget} />
          </div>
        );
      })}
    </div>
  );

  if (thumbnail) {
    return (
      <UnboxedFrames.Provider value>
        <ArtifactThemeScope design={designAttribute(inDefault)} theme={merged}>
          <ScaledThumbnail kind="dashboard">
            <div className="@container">{grid}</div>
          </ScaledThumbnail>
        </ArtifactThemeScope>
      </UnboxedFrames.Provider>
    );
  }

  return (
    <UnboxedFrames.Provider value>
      <ArtifactThemeScope
        className={onPaper ? undefined : "px-2 py-4 sm:px-6"}
        design={designAttribute(inDefault)}
        surfaceClassName="rounded-xl bg-background"
        theme={merged}
      >
        <section
          aria-label="Dashboard"
          className="@container flex w-full flex-col gap-10"
          data-kind="dashboard"
          data-mode="view"
        >
          {content.description || (filters.length > 0 && !onPaper) ? (
            <div className="flex flex-col gap-3 @3xl:flex-row @3xl:items-center @3xl:justify-between">
              {content.description ? (
                <p className="text-sm text-muted-foreground">
                  {content.description}
                </p>
              ) : (
                <span />
              )}
              {filters.length > 0 && !onPaper ? (
                <div className="flex flex-wrap items-center gap-2">
                  {filters.map((filter) => (
                    <FilterControl
                      content={content}
                      filter={filter}
                      key={filter.id}
                      onChange={(value) =>
                        setState((current) => ({
                          ...current,
                          [filter.id]: value,
                        }))
                      }
                      value={state[filter.id] ?? ALL}
                    />
                  ))}
                  {filtered ? (
                    <Button
                      onClick={() => setState({})}
                      size="sm"
                      variant="ghost"
                    >
                      <IconFilterOff />
                      Clear filters
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {grid}
        </section>
      </ArtifactThemeScope>
    </UnboxedFrames.Provider>
  );
}
