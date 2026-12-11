import { formatChange } from "@openbot/shared/artifacts/format";
import {
  DIRECTIVE_SCHEMAS,
  type DocumentContent,
  type DocumentDirective,
  splitDocument,
} from "@openbot/shared/artifacts/kinds";
import type { ReactNode } from "react";
import { MetricsCard, NoticeCard } from "@/components/gallery/cards";
import { UnboxedFrames } from "@/components/gallery/frame";
import { QuoteCard } from "@/components/gallery/quote";
import { IconAlertTriangle } from "@/components/icons";
import { statusFill } from "@/components/ui/status-tint";
import { cn } from "@/lib/utils";
import { ArtifactChart } from "./chart";
import { artifactTheme, designAttribute } from "./designs";
import { MermaidDiagram } from "./diagram";
import { ArtifactMarkdown } from "./markdown";
import { useArtifactMedium } from "./medium";
import { changeTone, metricText } from "./metric";
import { ArtifactTable } from "./table";
import { ArtifactThemeScope } from "./theme";
import { ScaledThumbnail } from "./thumbnail";
import type { KindViewProps } from "./types";

/**
 * A document: Markdown drawn by the same renderer as a Bot's reply (so links, code, tables and
 * maths look and behave the same, and raw HTML is dropped by the same sanitising), with the
 * gallery's cards in place of the fences that ask for them: ```chart, ```table, ```metrics,
 * ```callout, ```quote and ```mermaid.
 */

function Prose({ children }: { children: string }) {
  return <ArtifactMarkdown page>{children}</ArtifactMarkdown>;
}

function Unreadable({ name, line }: { name: string; line: number }) {
  return (
    <p
      className={cn(
        "my-2 flex items-center gap-2 rounded-md px-3 py-2 text-sm",
        statusFill.warning,
      )}
      role="note"
    >
      <IconAlertTriangle
        aria-hidden="true"
        className="size-4 shrink-0 text-warning"
      />
      The {name} on line {line} couldn't be drawn.
    </p>
  );
}

/** A component fence drawn as its card, or a note saying it couldn't be. */
export function DirectiveView({
  name,
  body,
  line,
}: {
  name: DocumentDirective;
  body: string;
  line: number;
}): ReactNode {
  if (name === "mermaid") {
    return (
      <div className="print-avoid-break my-4 rounded-lg border border-border p-4">
        <MermaidDiagram source={body} />
      </div>
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return <Unreadable line={line} name={name} />;
  }
  switch (name) {
    case "chart": {
      const parsed = DIRECTIVE_SCHEMAS.chart.safeParse(json);
      if (!parsed.success) return <Unreadable line={line} name="chart" />;
      return <ArtifactChart className="max-w-none" spec={parsed.data} />;
    }
    case "table": {
      const parsed = DIRECTIVE_SCHEMAS.table.safeParse(json);
      if (!parsed.success) return <Unreadable line={line} name="table" />;
      const table = parsed.data;
      return (
        <ArtifactTable
          caption={table.caption}
          className="max-w-none"
          columns={table.columns}
          rows={table.rows}
        />
      );
    }
    case "metrics": {
      const parsed = DIRECTIVE_SCHEMAS.metrics.safeParse(json);
      if (!parsed.success) return <Unreadable line={line} name="figures" />;
      const metrics = parsed.data;
      return (
        <MetricsCard
          metrics={metrics.map((metric) => ({
            label: metric.label,
            value: metricText(metric),
            ...(typeof metric.change === "number"
              ? {
                  change: `${formatChange(metric.change)}${metric.changeLabel ? ` ${metric.changeLabel}` : ""}`,
                  changeTone: changeTone(metric.change, metric.higherIsBetter),
                }
              : {}),
          }))}
        />
      );
    }
    case "callout": {
      const parsed = DIRECTIVE_SCHEMAS.callout.safeParse(json);
      if (!parsed.success) return <Unreadable line={line} name="callout" />;
      const callout = parsed.data;
      return (
        <NoticeCard
          body={callout.text}
          title={callout.title}
          tone={callout.tone}
        />
      );
    }
    case "quote": {
      const parsed = DIRECTIVE_SCHEMAS.quote.safeParse(json);
      if (!parsed.success) return <Unreadable line={line} name="quote" />;
      const quote = parsed.data;
      return <QuoteCard attribution={quote.attribution} quote={quote.text} />;
    }
    default:
      return null;
  }
}

function DocumentBody({ content }: { content: DocumentContent }) {
  const parts = splitDocument(content.markdown);
  return (
    <>
      {parts.map((part, index) =>
        part.kind === "markdown" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are the document in order, redrawn whole.
          <Prose key={index}>{part.text}</Prose>
        ) : (
          <DirectiveView
            body={part.body}
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are the document in order, redrawn whole.
            key={index}
            line={part.line}
            name={part.name}
          />
        ),
      )}
    </>
  );
}

export function DocumentView({
  content,
  theme,
  mode,
}: KindViewProps<DocumentContent>) {
  const { theme: merged, inDefault } = artifactTheme(content.theme, theme);
  const design = designAttribute(inDefault);
  const onPaper = useArtifactMedium() === "print";
  if (mode === "thumbnail") {
    return (
      <ArtifactThemeScope design={design} theme={merged}>
        <ScaledThumbnail kind="document" width={720}>
          <article className="text-sm">
            <UnboxedFrames.Provider value>
              <DocumentBody content={content} />
            </UnboxedFrames.Provider>
          </article>
        </ScaledThumbnail>
      </ArtifactThemeScope>
    );
  }
  return (
    <ArtifactThemeScope
      design={design}
      // Drawn straight on the viewer's page, with no edge of its own; a theme with a background of its
      // own gives it that ground. On paper the print page sets the margins.
      className={
        onPaper
          ? undefined
          : "mx-auto w-full max-w-4xl px-2 py-4 sm:px-8 sm:py-8"
      }
      surfaceClassName="rounded-xl bg-background"
      theme={merged}
    >
      <article
        className={cn(
          "mx-auto w-full max-w-3xl",
          "[&_[data-slot=gallery-frame]]:max-w-none",
        )}
        data-kind="document"
        data-mode="view"
      >
        <UnboxedFrames.Provider value>
          <DocumentBody content={content} />
        </UnboxedFrames.Provider>
      </article>
    </ArtifactThemeScope>
  );
}
