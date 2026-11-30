import type { DiagramContent } from "@openbot/shared/artifacts/kinds";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { sanitizeMermaidSvg, sanitizeSvg } from "./sanitize";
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

/** A token as `#rrggbb`, read from an element: the browser resolves oklch() and the rest for us. */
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
  const [r = 0, g = 0, b = 0, a = 255] = context.getImageData(0, 0, 1, 1).data;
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
    getComputedStyle(element).fontFamily || "Figtree, sans-serif";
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
  | { state: "drawn"; svg: string }
  | { state: "failed"; message: string };

/** `width`: as wide as the room, as tall as that makes it. `contain`: all of it in the room's box. */
const FIT = {
  width: "[&_svg]:h-auto [&_svg]:max-w-full",
  contain: "h-full [&_svg]:h-full [&_svg]:max-w-full",
} as const;
type Fit = keyof typeof FIT;

export function MermaidDiagram({
  source,
  className,
  label,
  fit = "width",
}: {
  source: string;
  className?: string;
  label?: string;
  fit?: Fit;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const dark = useDarkMode();
  const host = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>({ state: "drawing" });

  useEffect(() => {
    let current = true;
    const element = host.current;
    if (!element) return;
    void serial(async () => {
      const mermaid = await loadMermaid();
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "base",
        // Flat, as everything in the page is: no shadows under the shapes.
        look: "classic",
        themeVariables: mermaidTheme(element),
        htmlLabels: false,
        flowchart: { useMaxWidth: true },
      });
      try {
        await mermaid.parse(source);
        // Named for the mode too: a switch between light and dark draws a new diagram.
        const { svg } = await mermaid.render(
          `artifact-mermaid-${id}-${dark ? "dark" : "light"}`,
          source,
        );
        if (current) setDrawn({ state: "drawn", svg: sanitizeMermaidSvg(svg) });
      } catch (error) {
        // Mermaid leaves its error drawing in the page; it isn't ours to show.
        document
          .getElementById(`dartifact-mermaid-${id}-${dark ? "dark" : "light"}`)
          ?.remove();
        if (current)
          setDrawn({
            state: "failed",
            message: error instanceof Error ? error.message : String(error),
          });
      }
    });
    return () => {
      current = false;
    };
  }, [source, id, dark]);

  return (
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
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid's SVG, drawn in strict mode and sanitised again with DOMPurify.
          dangerouslySetInnerHTML={{ __html: drawn.svg }}
        />
      ) : drawn.state === "failed" ? (
        <DiagramError message={drawn.message} source={source} />
      ) : (
        <p className="py-10 text-center text-sm text-muted-foreground">
          <span className="tool-line-running">Drawing the diagram…</span>
        </p>
      )}
    </div>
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
}: {
  source: string;
  className?: string;
  label?: string;
  fit?: Fit;
}) {
  const clean = sanitizeSvg(source);
  return (
    <div
      aria-label={label ?? "Diagram"}
      className={cn(
        "flex w-full justify-center text-foreground",
        FIT[fit],
        className,
      )}
      data-slot="artifact-diagram"
      data-state="drawn"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised with DOMPurify's SVG profile.
      dangerouslySetInnerHTML={{ __html: clean }}
      role="img"
    />
  );
}

export function Diagram({
  content,
  className,
  fit,
}: {
  content: DiagramContent;
  className?: string;
  fit?: Fit;
}) {
  return content.format === "mermaid" ? (
    <MermaidDiagram className={className} fit={fit} source={content.source} />
  ) : (
    <SvgDiagram className={className} fit={fit} source={content.source} />
  );
}
