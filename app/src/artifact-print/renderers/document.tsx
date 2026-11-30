import {
  CalloutBlock,
  ChartSpec,
  type DocumentContent,
  type DocumentDirective,
  MetricBlock,
  QuoteBlock,
  splitDocument,
  TableBlock,
} from "@openbot/shared/artifacts/kinds";
import { type ReactNode, useMemo } from "react";
import { z } from "zod";
import { GalleryFrame } from "@/components/gallery/frame";
import { hasMaths, withMathDelimiters } from "@/lib/maths";
import { nextPaint, useHeldWork } from "../readiness";
import { PrintCallout, PrintMetric, PrintQuote } from "./blocks";
import { ChartSources, PrintChart } from "./chart";
import { DiagramSvg } from "./diagram";
import { PrintMarkdown } from "./markdown";
import { PrintTable } from "./table";

/**
 * A document for paper: the Markdown as an article on A4, with each component fence (chart, table,
 * metrics, callout, quote, mermaid) drawn as the component it names. The page's print rules
 * (print.css) keep a heading with what follows it and a figure, table or callout in one piece.
 */
export function PrintDocument({
  title,
  content,
}: {
  title: string;
  content: DocumentContent;
}) {
  const parts = useMemo(() => splitDocument(content.markdown), [content]);
  // The document's own title when it opens with one, else the artifact's.
  const opening = parts[0];
  const ownHeading =
    opening?.kind === "markdown" && /^\s*#\s+\S/.test(opening.text);
  useMathsLoaded(content.markdown);
  return (
    <article
      className="print-document mx-auto max-w-2xl px-6 py-12 text-base leading-relaxed"
      data-print-page="document"
    >
      {ownHeading ? null : (
        <h1 className="mb-6 text-3xl font-semibold tracking-tight">{title}</h1>
      )}
      {parts.map((part, index) =>
        part.kind === "markdown" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are drawn in their given order
          <PrintMarkdown key={index}>{part.text}</PrintMarkdown>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are drawn in their given order
          <div className="my-6" key={index}>
            <Directive body={part.body} name={part.name} />
          </div>
        ),
      )}
    </article>
  );
}

/**
 * Hold the page until the maths renderer is in, when the document has maths. It is fetched (from
 * the page's own files) the first time a formula is drawn, as in a conversation.
 */
function useMathsLoaded(markdown: string) {
  const wants = hasMaths(withMathDelimiters(markdown));
  useHeldWork(async () => {
    if (!wants) return;
    await import("@/lib/math-plugin");
    await nextPaint();
    await nextPaint();
  }, String(wants));
}

/** The body each component fence takes (kinds.ts DIRECTIVE_SCHEMAS), with its types kept. */
const DIRECTIVES = {
  table: TableBlock.omit({ type: true }),
  metrics: z
    .array(MetricBlock.omit({ type: true }))
    .min(1)
    .max(6),
  callout: CalloutBlock.omit({ type: true }),
  quote: QuoteBlock.omit({ type: true }),
};

function Unreadable({ name }: { name: string }) {
  return (
    <p className="rounded-lg bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
      This {name} couldn't be drawn.
    </p>
  );
}

/** One component fence, drawn as the document draws it (also a figure job's whole page). */
export function Directive({
  name,
  body,
}: {
  name: DocumentDirective;
  body: string;
}): ReactNode {
  if (name === "mermaid") {
    return (
      <figure className="print-avoid-break">
        <GalleryFrame>
          <DiagramSvg
            className="flex justify-center [&>svg]:h-auto [&>svg]:max-w-full"
            diagram={{ format: "mermaid", source: body }}
            whenBroken="note"
          />
        </GalleryFrame>
      </figure>
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return <Unreadable name={name} />;
  }
  switch (name) {
    case "chart": {
      const parsed = ChartSpec.safeParse(json);
      if (!parsed.success) return <Unreadable name="chart" />;
      const chart = parsed.data;
      return (
        <div className="print-avoid-break">
          <GalleryFrame caption={chart.caption} title={chart.title}>
            <div className={chart.chart === "progress" ? "" : "h-56"}>
              <PrintChart data={chart} />
            </div>
            <ChartSources asOf={chart.asOf} sources={chart.sources} />
          </GalleryFrame>
        </div>
      );
    }
    case "table": {
      const parsed = DIRECTIVES.table.safeParse(json);
      if (!parsed.success) return <Unreadable name="table" />;
      return <PrintTable {...parsed.data} />;
    }
    case "metrics": {
      const parsed = DIRECTIVES.metrics.safeParse(json);
      if (!parsed.success) return <Unreadable name="set of figures" />;
      const count = parsed.data.length;
      return (
        <div className="print-avoid-break">
          <GalleryFrame>
            <div
              className="grid gap-x-6 gap-y-4 py-1"
              style={{
                gridTemplateColumns: `repeat(${Math.min(count, 3)}, minmax(0, 1fr))`,
              }}
            >
              {parsed.data.map((metric) => (
                <PrintMetric key={metric.label} metric={metric} />
              ))}
            </div>
          </GalleryFrame>
        </div>
      );
    }
    case "callout": {
      const parsed = DIRECTIVES.callout.safeParse(json);
      if (!parsed.success) return <Unreadable name="note" />;
      return <PrintCallout callout={parsed.data} />;
    }
    case "quote": {
      const parsed = DIRECTIVES.quote.safeParse(json);
      if (!parsed.success) return <Unreadable name="quotation" />;
      return <PrintQuote quote={parsed.data} />;
    }
  }
}
