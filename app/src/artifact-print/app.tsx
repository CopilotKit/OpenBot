import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  parseArtifactContent,
  type ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import { Component, type ReactNode, useEffect, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  type ArtifactPrintJob,
  type HtmlBlockPrintJob,
  PRINTABLE_KINDS,
  type PrintableKind,
  type PrintJob,
} from "./contract";
import {
  createReadiness,
  fontsLoaded,
  imagesDecoded,
  markPrint,
  nextPaint,
  PrintFailure,
  type Readiness,
  ReadinessContext,
} from "./readiness";
import { Directive } from "./renderers/document";
import { HtmlBlock } from "./renderers/html";
import { AssetsContext } from "./renderers/image";
import { PRINT_RENDERERS } from "./renderers/registry";
import { chartPalette, PaletteContext, themeStyle } from "./theme";

/** What each kind is called in a sentence about it. */
const NOUN: Record<PrintableKind | "html-block" | "figure", string> = {
  document: "document",
  slides: "deck",
  dashboard: "dashboard",
  diagram: "diagram",
  "html-block": "block",
  figure: "figure",
};

/**
 * Draw one print job into `container` and report on `<html>` when it is done (see contract.ts).
 * Returns the React root, so a test can take it down again.
 */
export function mountPrint(
  container: HTMLElement,
  job: PrintJob | undefined,
): Root {
  const html = document.documentElement;
  // Always light: the export is the light look, whatever the machine drawing it prefers.
  html.classList.remove("dark");
  html.style.colorScheme = "light";
  html.removeAttribute("data-print-ready");
  html.removeAttribute("data-print-error");
  const readiness = createReadiness(html);
  const root = createRoot(container);
  const checked = check(job);
  if (typeof checked === "string") {
    readiness.fail(checked);
    root.render(
      <p className="p-8 text-sm text-muted-foreground">Nothing to print.</p>,
    );
    return root;
  }
  html.dataset.printKind =
    checked.target === "artifact" ? checked.kind : checked.target;
  document.title =
    checked.target === "artifact"
      ? checked.title || "Untitled"
      : checked.target === "figure"
        ? "Figure"
        : "Block";
  // The theme goes on <html> before anything draws, so everything reads it from the first render:
  // the body's ground and what Mermaid is themed from included.
  const style = themeStyle(themeOf(checked)) as Record<string, string>;
  // Paper is the card's white unless the theme names a background of its own.
  if (
    checked.target === "artifact" &&
    checked.kind === "document" &&
    !style["--background"]
  ) {
    style["--background"] = "var(--card)";
  }
  for (const [name, value] of Object.entries(style)) {
    if (name.startsWith("--")) html.style.setProperty(name, value);
  }
  if (style.fontFamily) html.style.fontFamily = style.fontFamily;
  root.render(
    <ReadinessContext.Provider value={readiness}>
      <PrintPage job={checked} readiness={readiness} />
    </ReadinessContext.Provider>,
  );
  return root;
}

/** The job, with its content parsed as the server parses it, or the sentence saying what is wrong. */
function check(job: PrintJob | undefined): PrintJob | string {
  if (!job || typeof job !== "object") return "No artifact was given to print.";
  if (job.target === "html-block") {
    const sized = [job.width, job.height].every(
      (side) => typeof side === "number" && Number.isFinite(side) && side > 0,
    );
    if (!sized) return "The block's width and height must be positive numbers.";
    if (typeof job.html !== "string") return "The block has no HTML to draw.";
    return job;
  }
  if (job.target === "figure") {
    if (job.fence !== "chart" && job.fence !== "mermaid")
      return "A figure is a chart or a Mermaid diagram.";
    if (typeof job.body !== "string" || !job.body.trim())
      return "The figure has nothing to draw.";
    if (!(typeof job.width === "number" && job.width > 0))
      return "The figure's width must be a positive number.";
    return job;
  }
  if (job.target !== "artifact") {
    return "The print job doesn't say what to draw.";
  }
  const kind = job.kind as string;
  if (!(PRINTABLE_KINDS as readonly string[]).includes(kind)) {
    return (ARTIFACT_KINDS as readonly string[]).includes(kind)
      ? `A ${kind} isn't drawn on this page.`
      : `"${kind}" is not an artifact kind.`;
  }
  const parsed = parseArtifactContent(kind as ArtifactKind, job.content);
  if (!parsed.ok) {
    const first = parsed.issues[0];
    return `This ${NOUN[job.kind]}'s content isn't valid: ${first?.path || "content"} ${first?.message ?? ""}`.trim();
  }
  return {
    ...job,
    content: parsed.content,
    assets: job.assets ?? {},
  } as ArtifactPrintJob;
}

function themeOf(job: PrintJob): ThemeOverride | undefined {
  if (job.target === "html-block" || job.target === "figure") return job.theme;
  return "theme" in job.content ? job.content.theme : undefined;
}

function PrintPage({
  job,
  readiness,
}: {
  job: PrintJob;
  readiness: Readiness;
}) {
  const box = useRef<HTMLDivElement>(null);
  const theme = themeOf(job);
  const palette = useMemo(() => chartPalette(theme), [theme]);
  const noun =
    job.target === "artifact"
      ? NOUN[job.kind]
      : job.target === "figure"
        ? NOUN.figure
        : NOUN["html-block"];

  useEffect(() => {
    let alive = true;
    const html = document.documentElement;
    (async () => {
      await nextPaint();
      await readiness.settled();
      await fontsLoaded();
      if (box.current) await imagesDecoded(box.current);
      await nextPaint();
      await readiness.settled();
      if (alive && !readiness.failed()) markPrint(html, "true");
    })().catch((error: unknown) => {
      console.error(error);
      readiness.fail(
        error instanceof PrintFailure
          ? error.message
          : `Couldn't finish drawing this ${noun} for export.`,
      );
    });
    return () => {
      alive = false;
    };
  }, [noun, readiness]);

  return (
    <PaletteContext.Provider value={palette}>
      <AssetsContext.Provider
        value={job.target === "artifact" ? job.assets : {}}
      >
        <div
          className={
            job.target === "artifact" && job.kind === "diagram"
              ? "w-fit"
              : job.target === "html-block"
                ? "w-fit text-base text-foreground"
                : ""
          }
          data-print-root=""
          ref={box}
        >
          <Boundary
            onError={() =>
              readiness.fail(`Couldn't draw this ${noun} for export.`)
            }
          >
            {job.target === "html-block" ? (
              <HtmlBlockJob job={job} />
            ) : job.target === "figure" ? (
              <div data-print-figure="" style={{ width: job.width }}>
                <Directive body={job.body} name={job.fence} />
              </div>
            ) : (
              <ArtifactJob job={job} />
            )}
          </Boundary>
        </div>
      </AssetsContext.Provider>
    </PaletteContext.Provider>
  );
}

function ArtifactJob({ job }: { job: ArtifactPrintJob }) {
  const Renderer = PRINT_RENDERERS[job.kind] as (props: {
    title: string;
    content: ArtifactPrintJob["content"];
  }) => ReactNode;
  return <Renderer content={job.content} title={job.title} />;
}

function HtmlBlockJob({ job }: { job: HtmlBlockPrintJob }) {
  return (
    <HtmlBlock
      html={job.html}
      marker
      style={{ width: job.width, height: job.height }}
    />
  );
}

/** A renderer that throws fails the export with a sentence, instead of leaving a blank page. */
class Boundary extends Component<
  { children: ReactNode; onError: () => void },
  { broken: boolean }
> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
    this.props.onError();
  }

  render() {
    return this.state.broken ? null : this.props.children;
  }
}
