import type { DiagramContent } from "@openbot/shared/artifacts/kinds";
import { useContext, useRef, useState } from "react";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { renderMermaid, svgDiagram } from "../diagram";
import { PrintFailure, useHeldWork } from "../readiness";
import { PaletteContext } from "../theme";

/**
 * A diagram's SVG in the page, under `[data-print-diagram]`, where the worker reads it for an SVG
 * export. `whenBroken` decides what a diagram that can't be drawn does: fail the export (a diagram
 * artifact, which is nothing else) or say so in its place (one diagram in a document).
 */
export function DiagramSvg({
  diagram,
  whenBroken,
  className,
}: {
  diagram: Pick<DiagramContent, "format" | "source">;
  whenBroken: "fail" | "note";
  className?: string;
}) {
  const palette = useContext(PaletteContext);
  const box = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [broken, setBroken] = useState<PrintFailure | null>(null);
  useHeldWork(async (alive) => {
    try {
      const drawn =
        diagram.format === "mermaid"
          ? await renderMermaid(
              diagram.source,
              box.current ?? document.documentElement,
              palette,
            )
          : svgDiagram(diagram.source);
      if (alive()) setSvg(drawn);
    } catch (error) {
      if (whenBroken === "fail" || !(error instanceof PrintFailure)) {
        throw error;
      }
      if (alive()) setBroken(error);
    }
  }, [diagram.format, diagram.source, whenBroken, palette.join()].join("\n"));
  if (broken) {
    return (
      <p className="rounded-lg bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
        {failureSaid(broken)}
      </p>
    );
  }
  return (
    <div
      className={cn("print-diagram", className)}
      data-print-diagram={diagram.format}
      // Sanitised: Mermaid's own output in strict mode, or DOMPurify's for an SVG (../sanitize.ts).
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised SVG, see above
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
      ref={box}
    />
  );
}

/** A diagram artifact: the diagram alone, on the page's ground, sized to the drawing. */
export function PrintDiagram({ content }: { content: DiagramContent }) {
  return (
    <div className="inline-block bg-background p-8" data-print-page="diagram">
      <DiagramSvg diagram={content} whenBroken="fail" />
    </div>
  );
}
