import type { DiagramContent } from "@openbot/shared/artifacts/kinds";
import {
  type CSSProperties,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconAlertTriangle, IconPhoto } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { mermaidWithoutOutsideLoads } from "@/lib/web-resources";
import { useArtifactMedium, usePrintFailure, usePrintHold } from "./medium";
import { sanitizeMermaidSvgHolding, sanitizeSvgHolding } from "./sanitize";
import { selfContained } from "./svg-file";
import { useDarkMode } from "./theme";

/**
 * A diagram: Mermaid drawn in OpenBot's colours, or an SVG made safe.
 *
 * Mermaid works out shades from the colours it is given and can't read a CSS variable, so the
 * scheme's tokens are read from the page (as the browser resolves them, theme override included)
 * and handed to it as plain colours. It draws again when light and dark switch. Mermaid loads with
 * the first diagram, not with the app.
 */

type MermaidApi = typeof import("mermaid").default;
let loading: Promise<MermaidApi> | undefined;
function loadMermaid(): Promise<MermaidApi> {
  loading ??= import("mermaid").then((module) => module.default);
  return loading;
}

/** One render at a time: Mermaid's configuration is global, and each render sets its own. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

/**
 * A token as `#rrggbb`, read from an element: the browser resolves oklch() and the rest for us.
 * `fallback` where it can't be read, a failed pixel read included: WebKit throws `InvalidStateError`
 * from `getImageData` when it can't read the pixel back (low on memory, say), and the diagram was
 * left on "Drawing the diagram…" for good.
 */
function tokenColour(element: Element, name: string, fallback: string): string {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  if (!value) return fallback;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return fallback;
  context.fillStyle = "#000";
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  let pixel: Uint8ClampedArray;
  try {
    pixel = context.getImageData(0, 0, 1, 1).data;
  } catch {
    return fallback;
  }
  const [r = 0, g = 0, b = 0, a = 255] = pixel;
  if (a === 0) return fallback;
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

/** The colours Mermaid's `base` theme takes, from OpenBot's tokens. */
export function mermaidTheme(element: Element) {
  const read = (name: string, fallback: string) =>
    tokenColour(element, name, fallback);
  const card = read("--card", "#ffffff");
  const foreground = read("--foreground", "#0f172a");
  const muted = read("--muted", "#f1f5f9");
  const mutedForeground = read("--muted-foreground", "#64748b");
  const border = read("--border", "#cbd5e1");
  const primary = read("--primary", "#0f172a");
  const accent = read("--accent", "#e2e8f0");
  const fontFamily =
    getComputedStyle(element).fontFamily || "Inter, sans-serif";
  return {
    background: card,
    // Flat, as everything in the page is.
    dropShadow: "none",
    useGradient: false,
    fontFamily,
    fontSize: "14px",
    primaryColor: muted,
    primaryTextColor: foreground,
    primaryBorderColor: mutedForeground,
    secondaryColor: accent,
    secondaryTextColor: foreground,
    secondaryBorderColor: mutedForeground,
    tertiaryColor: card,
    tertiaryTextColor: foreground,
    tertiaryBorderColor: border,
    lineColor: mutedForeground,
    textColor: foreground,
    mainBkg: muted,
    nodeBorder: mutedForeground,
    nodeTextColor: foreground,
    clusterBkg: card,
    clusterBorder: border,
    edgeLabelBackground: card,
    titleColor: foreground,
    noteBkgColor: accent,
    noteTextColor: foreground,
    noteBorderColor: border,
    actorBkg: muted,
    actorBorder: mutedForeground,
    actorTextColor: foreground,
    signalColor: foreground,
    signalTextColor: foreground,
    labelBoxBkgColor: muted,
    labelTextColor: foreground,
    sectionBkgColor: muted,
    altSectionBkgColor: card,
    taskBkgColor: primary,
    taskTextColor: read("--primary-foreground", "#ffffff"),
    taskBorderColor: primary,
    activeTaskBkgColor: accent,
    gridColor: border,
    pie1: read("--chart-1", "#cbd5e1"),
    pie2: read("--chart-2", "#64748b"),
    pie3: read("--chart-3", "#475569"),
    pie4: read("--chart-4", "#334155"),
    pie5: read("--chart-5", "#1e293b"),
    pieStrokeColor: card,
    pieTitleTextColor: foreground,
    pieSectionTextColor: read("--primary-foreground", "#ffffff"),
    pieLegendTextColor: foreground,
  };
}

type Drawn =
  | { state: "drawing" }
  /** Mermaid's SVG as it drew it, made safe when it is shown (`sanitizeMermaidSvgHolding`). */
  | { state: "drawn"; svg: string }
  | { state: "failed"; message: string };

/**
 * Under a diagram whose pictures come from another host: they are not drawn until the person asks
 * (lib/web-resources.ts), and Show images draws them. Outside the diagram's `img` role, so the
 * button is one a screen reader reaches.
 */
function HeldPictures({ onShow }: { onShow: () => void }) {
  return (
    <div
      className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground"
      data-slot="held-web-media"
    >
      <IconPhoto aria-hidden="true" className="size-4" />
      <span>Pictures from the web are hidden.</span>
      <Button onClick={onShow} size="xs" type="button" variant="outline">
        Show images
      </Button>
    </div>
  );
}

/** `width`: as wide as the room, as tall as that makes it. `contain`: all of it in the room's box. */
const FIT = {
  width: "[&_svg]:h-auto [&_svg]:max-w-full",
  contain: "h-full [&_svg]:h-full [&_svg]:max-w-full",
} as const;
type Fit = keyof typeof FIT;

/**
 * The box a diagram's `<svg>` is drawn in, which its own styles can't leave.
 *
 * The diagram's stylesheet can style its `<svg>` (sanitize.ts), and an `<svg>` is a CSS box: `position:
 * fixed`, a `z-index`, a negative margin, a `transform` or a shadow would draw it over the app, where
 * it could look like the app or take its clicks. Layout and paint containment make this box the
 * containing block for anything positioned inside it, fixed included, give it its own stacking
 * context, and clip everything drawn inside it to it, whatever the property. So no property needs
 * listing, and none added to CSS later gets past it. It is set here, on the element, because the
 * diagram's rules match only its `<svg>` and what is inside, never this box.
 */
const CONTAINED: CSSProperties = { contain: "layout paint" };

export function MermaidDiagram({
  source,
  className,
  label,
  fit = "width",
  failExport = false,
}: {
  source: string;
  className?: string;
  label?: string;
  fit?: Fit;
  /**
   * On paper, a diagram that can't be drawn fails the export (a diagram artifact, which is nothing
   * else) rather than saying so in its place (one diagram in a document).
   */
  failExport?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const dark = useDarkMode();
  const onPaper = useArtifactMedium() === "print";
  const failPrint = usePrintFailure();
  const host = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>({ state: "drawing" });
  usePrintHold(drawn.state === "drawing");
  // Show images: drawn from the source as written. Until then, and always on paper, from a source
  // with every address on another host taken out, since Mermaid lays it out in the live page.
  const [web, setWeb] = useState(false);
  const prepared = useMemo(() => mermaidWithoutOutsideLoads(source), [source]);
  const drawnFrom = web && !onPaper ? source : prepared.source;

  useEffect(() => {
    let current = true;
    const element = host.current;
    if (!element) return;
    setDrawn({ state: "drawing" });
    void serial(async () => {
      const mermaid = await loadMermaid();
      // Inside the try: a throw here was a rejection nobody heard, and "Drawing the diagram…" for good.
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          // Flat, as everything in the page is: no shadows under the shapes.
          look: "classic",
          themeVariables: mermaidTheme(element),
          htmlLabels: false,
          // On paper the drawing is its own size, a file of its own (svg-file.ts).
          flowchart: { useMaxWidth: !onPaper },
          ...(onPaper ? { suppressErrorRendering: true } : {}),
        });
        await mermaid.parse(drawnFrom);
        // Named for the mode too: a switch between light and dark draws a new diagram.
        const { svg } = await mermaid.render(
          `artifact-mermaid-${id}-${dark ? "dark" : "light"}`,
          drawnFrom,
        );
        if (current) setDrawn({ state: "drawn", svg });
      } catch (error) {
        // Mermaid leaves its error drawing in the page; it isn't ours to show.
        document
          .getElementById(`dartifact-mermaid-${id}-${dark ? "dark" : "light"}`)
          ?.remove();
        const message = error instanceof Error ? error.message : String(error);
        if (current && onPaper && failExport) {
          const reason = (message.split("\n")[0] ?? "").replace(/\.$/, "");
          failPrint(
            `Couldn't draw this Mermaid diagram${reason ? `: ${reason}` : ""}.`,
          );
        }
        if (current) setDrawn({ state: "failed", message });
      }
    });
    return () => {
      current = false;
    };
  }, [drawnFrom, id, dark, onPaper, failExport, failPrint]);

  const raw = drawn.state === "drawn" ? drawn.svg : "";
  const clean = useMemo(() => {
    if (!raw) return { svg: "", held: 0 };
    const made = sanitizeMermaidSvgHolding(raw, { offline: onPaper, web });
    return {
      svg: onPaper ? (selfContained(made.svg) ?? made.svg) : made.svg,
      held: made.held + (web ? 0 : prepared.held),
    };
  }, [raw, onPaper, web, prepared.held]);

  return (
    <>
      <div
        aria-busy={drawn.state === "drawing"}
        aria-label={label ?? "Diagram"}
        className={cn("w-full", className)}
        data-slot="artifact-diagram"
        data-state={drawn.state}
        ref={host}
        role="img"
      >
        {drawn.state === "drawn" ? (
          <div
            className={cn("flex justify-center", FIT[fit])}
            // Where the export reads the diagram's SVG file (artifact-print/contract.ts).
            data-print-diagram={onPaper ? "mermaid" : undefined}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid's SVG, drawn in strict mode and sanitised again with DOMPurify.
            dangerouslySetInnerHTML={{ __html: clean.svg }}
            style={CONTAINED}
          />
        ) : drawn.state === "failed" ? (
          <DiagramError message={drawn.message} source={source} />
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">
            <span className="tool-line-running">Drawing the diagram…</span>
          </p>
        )}
      </div>
      {clean.held > 0 && !web && !onPaper ? (
        <HeldPictures onShow={() => setWeb(true)} />
      ) : null}
    </>
  );
}

function DiagramError({
  message,
  source,
}: {
  message: string;
  source: string;
}) {
  return (
    <div className="space-y-2 text-sm" role="alert">
      <p className="flex items-center gap-2 font-medium">
        <IconAlertTriangle aria-hidden="true" className="size-4 text-warning" />
        This diagram couldn't be drawn.
      </p>
      <p className="text-xs text-muted-foreground">{message.split("\n")[0]}</p>
      <pre className="max-h-48 overflow-auto rounded-md bg-muted p-3 text-xs">
        {source}
      </pre>
    </div>
  );
}

export function SvgDiagram({
  source,
  className,
  label,
  fit = "width",
  failExport = false,
}: {
  source: string;
  className?: string;
  label?: string;
  fit?: Fit;
  /** On paper, an SVG with nothing to draw fails the export. */
  failExport?: boolean;
}) {
  const onPaper = useArtifactMedium() === "print";
  const failPrint = usePrintFailure();
  const [web, setWeb] = useState(false);
  const { svg: sanitized, held } = useMemo(
    () => sanitizeSvgHolding(source, { offline: onPaper, web }),
    [source, onPaper, web],
  );
  // On paper, a file of its own: sized, with nothing tying it to the page (svg-file.ts).
  const clean = onPaper ? selfContained(sanitized) : sanitized;
  const empty = !clean || !/<svg[\s>]/i.test(clean);
  useEffect(() => {
    if (onPaper && failExport && empty)
      failPrint("This SVG diagram has nothing to draw.");
  }, [onPaper, failExport, empty, failPrint]);
  return (
    <>
      <div
        aria-label={label ?? "Diagram"}
        className={cn(
          "flex w-full justify-center text-foreground",
          FIT[fit],
          className,
        )}
        // Where the export reads the diagram's SVG file (artifact-print/contract.ts).
        data-print-diagram={onPaper ? "svg" : undefined}
        data-slot="artifact-diagram"
        data-state="drawn"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised with DOMPurify's SVG profile.
        dangerouslySetInnerHTML={{ __html: clean ?? "" }}
        role="img"
        style={CONTAINED}
      />
      {held > 0 && !web && !onPaper ? (
        <HeldPictures onShow={() => setWeb(true)} />
      ) : null}
    </>
  );
}

export function Diagram({
  content,
  className,
  fit,
  failExport,
}: {
  content: DiagramContent;
  className?: string;
  fit?: Fit;
  failExport?: boolean;
}) {
  return content.format === "mermaid" ? (
    <MermaidDiagram
      className={className}
      failExport={failExport}
      fit={fit}
      source={content.source}
    />
  ) : (
    <SvgDiagram
      className={className}
      failExport={failExport}
      fit={fit}
      source={content.source}
    />
  );
}
