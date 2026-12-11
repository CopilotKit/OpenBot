import type { DashboardFilter } from "@openbot/shared/artifacts/kinds";
import type { ComponentType } from "react";
import {
  ArtifactThemeScope,
  DashboardView,
  DiagramView,
  DocumentView,
  SLIDE_HEIGHT as IN_APP_SLIDE_HEIGHT,
  SLIDE_WIDTH as IN_APP_SLIDE_WIDTH,
  SlideCanvas,
} from "@/components/artifacts/kinds";
import {
  artifactTheme,
  DefaultDesignContext,
} from "@/components/artifacts/kinds/designs";
import { HEADING_FONT } from "@/components/artifacts/kinds/theme";
import { IconFilter } from "@/components/icons";
import {
  DASHBOARD_WIDTH,
  type PrintableContentByKind,
  type PrintableKind,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
} from "../contract";

/**
 * THE SEAM between the print page and the renderers that draw each kind.
 *
 * Every kind is drawn by the app's own renderer (components/artifacts/kinds), the one the viewer
 * draws with, so an exported file looks exactly like the artifact in the app. The page renders them
 * on paper (`ArtifactMediumContext` is "print", set in app.tsx): no controls, nothing fetched, every
 * table row, a long slide drawn smaller, and the page held open until each has drawn. What is here
 * is only what paper needs around them: a slide per printed page at 1280 x 720, a dashboard's title
 * and the line saying what its filters are set to, a document's title when it has none of its own.
 */
export type PrintRendererProps<K extends PrintableKind> = {
  title: string;
  content: PrintableContentByKind[K];
};

/** A deck: every slide the app's own slide, scaled to a 1280 x 720 section, one per printed page. */
function PrintSlides({ content }: PrintRendererProps<"slides">) {
  const scale = SLIDE_WIDTH / IN_APP_SLIDE_WIDTH;
  const { theme, inDefault } = artifactTheme(content.theme);
  return (
    <DefaultDesignContext.Provider value={inDefault}>
      <div className="print-slides" data-print-page="slides">
        {content.slides.map((slide, index) => (
          <section
            className="print-slide relative overflow-hidden"
            data-layout={slide.layout}
            data-print-slide={index}
            key={slide.id ?? index}
            style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT }}
          >
            <div
              style={{
                width: IN_APP_SLIDE_WIDTH,
                height: IN_APP_SLIDE_HEIGHT,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            >
              <SlideCanvas
                content={content}
                index={index}
                slide={slide}
                theme={theme}
              />
            </div>
          </section>
        ))}
      </div>
    </DefaultDesignContext.Provider>
  );
}

/** What the filters are set to, said in a line for paper: "Region: EMEA · Stage: All". */
export function filterLine(
  filters: DashboardFilter[] | undefined,
): string | null {
  if (!filters || filters.length === 0) return null;
  return filters
    .map((filter) => {
      if (filter.default === undefined || filter.default === "") {
        return `${filter.label}: All`;
      }
      return filter.type === "search"
        ? `${filter.label}: contains "${filter.default}"`
        : `${filter.label}: ${filter.default}`;
    })
    .join(" · ");
}

/**
 * A dashboard on paper: the app's dashboard at 1280px, under its title. Paper can't be filtered, so
 * the filters' default values apply and one line says what they are.
 */
function PrintDashboard({ title, content }: PrintRendererProps<"dashboard">) {
  const filters = filterLine(content.filters);
  return (
    <ArtifactThemeScope
      className="bg-card px-10 py-10 data-own-surface:bg-background"
      theme={artifactTheme(content.theme).theme}
    >
      <div data-print-page="dashboard" style={{ width: DASHBOARD_WIDTH - 80 }}>
        <header className="mb-6">
          <h1
            className="text-2xl font-semibold tracking-tight"
            style={HEADING_FONT}
          >
            {title}
          </h1>
          {filters ? (
            <p
              className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"
              data-print-filters=""
            >
              <IconFilter aria-hidden="true" className="size-3.5" />
              {filters}
            </p>
          ) : null}
        </header>
        <DashboardView content={content} mode="view" />
      </div>
    </ArtifactThemeScope>
  );
}

/**
 * The width of an A4 page inside its margins (print.css `@page document`: 210mm less 18mm a side).
 * A document is laid out at this width before it is printed, so a chart, drawn to the width it
 * measures, fits the paper it is printed on.
 */
const A4_TEXT_WIDTH = "174mm";

/** A document on A4: the app's document, under its title when it doesn't open with one. */
function PrintDocument({ title, content }: PrintRendererProps<"document">) {
  const ownHeading = /^\s*#\s+\S/.test(content.markdown);
  return (
    <div
      className="print-document mx-auto py-12"
      data-print-page="document"
      style={{ width: A4_TEXT_WIDTH }}
    >
      {ownHeading ? null : (
        <ArtifactThemeScope theme={artifactTheme(content.theme).theme}>
          <h1
            className="mb-6 text-3xl font-semibold tracking-tight"
            style={HEADING_FONT}
          >
            {title}
          </h1>
        </ArtifactThemeScope>
      )}
      <DocumentView content={content} mode="view" />
    </div>
  );
}

/** A diagram: the app's diagram, sized to the drawing. */
function PrintDiagram({ content }: PrintRendererProps<"diagram">) {
  return (
    <div className="inline-block" data-print-page="diagram">
      <DiagramView content={content} mode="view" />
    </div>
  );
}

export const PRINT_RENDERERS: {
  [K in PrintableKind]: ComponentType<PrintRendererProps<K>>;
} = {
  document: PrintDocument,
  slides: PrintSlides,
  dashboard: PrintDashboard,
  diagram: PrintDiagram,
};
