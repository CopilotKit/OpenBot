import { PrintFailure } from "./readiness";
import { sanitizeSvg } from "./sanitize";

/**
 * Diagrams for export: Mermaid drawn to SVG, and SVG a Bot wrote made safe, both self-contained.
 *
 * MERMAID. The `mermaid` package (v12), loaded the first time a diagram is drawn. `securityLevel:
 * "strict"` encodes the HTML in labels and turns off click handlers, and Mermaid sanitises its own
 * output with DOMPurify. Labels are drawn as SVG text, not HTML in a `foreignObject`, so the SVG
 * opens the same in any viewer and in PowerPoint. It is themed from OpenBot's tokens (or the
 * artifact's theme) as they stand on the page, read once per diagram.
 *
 * SELF-CONTAINED. The `<svg>` keeps its `viewBox`, gets a `width` and `height` in px, and loses the
 * `max-width` Mermaid puts in its style, so the exported file opens at its drawn size. Its styles are
 * inside it; nothing in it points outside.
 */
type MermaidApi = typeof import("mermaid").default;

let mermaidModule: Promise<MermaidApi> | undefined;

function loadMermaid(): Promise<MermaidApi> {
  mermaidModule ??= import("mermaid").then((module) => module.default);
  return mermaidModule;
}

let diagrams = 0;

export const DIAGRAM_FONT =
  '"Figtree Variable", Inter, ui-sans-serif, system-ui, sans-serif';

/** A token (or any CSS colour) as `#rrggbb`, flattened onto `backdrop`, which Mermaid can read. */
export function hexColour(
  colour: string,
  backdrop = "#ffffff",
): string | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext?.("2d", { willReadFrequently: true });
  if (!context) return undefined;
  context.fillStyle = backdrop;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return `#${[red, green, blue]
    .map((part) => (part ?? 0).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The value of a token where the diagram is drawn: the artifact's theme, else OpenBot's. */
function token(element: Element, name: string): string {
  return getComputedStyle(element).getPropertyValue(name).trim();
}

function themeVariables(element: Element, palette: string[]) {
  const background = hexColour(token(element, "--background")) ?? "#ffffff";
  const read = (name: string) =>
    hexColour(token(element, name), background) ?? undefined;
  const foreground = read("--foreground");
  const muted = read("--muted");
  const mutedForeground = read("--muted-foreground");
  const border = read("--border");
  const card = read("--card");
  const series = palette.map((colour) => hexColour(colour, background));
  const pies: Record<string, string> = {};
  series.forEach((colour, index) => {
    if (colour) pies[`pie${index + 1}`] = colour;
  });
  return {
    fontFamily: DIAGRAM_FONT,
    fontSize: "14px",
    background,
    primaryColor: muted,
    primaryTextColor: foreground,
    primaryBorderColor: border,
    secondaryColor: card,
    secondaryTextColor: foreground,
    secondaryBorderColor: border,
    tertiaryColor: card,
    tertiaryTextColor: foreground,
    tertiaryBorderColor: border,
    lineColor: mutedForeground,
    textColor: foreground,
    mainBkg: muted,
    nodeBorder: border,
    clusterBkg: card,
    clusterBorder: border,
    titleColor: foreground,
    edgeLabelBackground: background,
    noteBkgColor: card,
    noteBorderColor: border,
    noteTextColor: foreground,
    actorBkg: muted,
    actorBorder: border,
    actorTextColor: foreground,
    signalColor: mutedForeground,
    signalTextColor: foreground,
    labelBoxBkgColor: muted,
    labelBoxBorderColor: border,
    pieStrokeColor: background,
    pieOuterStrokeColor: border,
    pieTitleTextColor: foreground,
    pieLegendTextColor: foreground,
    pieSectionTextColor: "#ffffff",
    ...pies,
  };
}

/**
 * Mermaid source drawn to a self-contained SVG string, themed from `themeFrom`'s tokens. A source
 * Mermaid can't read fails with a sentence that says so.
 */
export async function renderMermaid(
  source: string,
  themeFrom: Element,
  palette: string[],
): Promise<string> {
  const mermaid = await loadMermaid();
  diagrams += 1;
  const id = `print-diagram-${diagrams}`;
  try {
    configure(mermaid, themeFrom, palette);
    const { svg } = await mermaid.render(id, source);
    return selfContained(svg);
  } catch (error) {
    // Mermaid leaves its error drawing in the page when it fails; the page has no use for it.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    const reason =
      error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";
    throw new PrintFailure(
      `Couldn't draw this Mermaid diagram${reason ? `: ${reason.replace(/\.$/, "")}` : ""}.`,
    );
  }
}

function configure(mermaid: MermaidApi, themeFrom: Element, palette: string[]) {
  // A colour that couldn't be read is left to Mermaid's base theme, never handed over as undefined.
  const variables = Object.fromEntries(
    Object.entries(themeVariables(themeFrom, palette)).filter(
      ([, value]) => value !== undefined,
    ),
  );
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    look: "classic",
    htmlLabels: false,
    deterministicIds: true,
    fontFamily: DIAGRAM_FONT,
    themeVariables: variables,
    // Boxes take OpenBot's control corner (6px at the default radius), as its cards and rows do.
    themeCSS: ".node rect, .cluster rect { rx: 6px; ry: 6px; }",
    flowchart: { htmlLabels: false, padding: 14 },
  });
}

/** An SVG a Bot wrote, sanitised and self-contained. */
export function svgDiagram(source: string): string {
  const clean = sanitizeSvg(source);
  if (!/<svg[\s>]/i.test(clean)) {
    throw new PrintFailure("This SVG diagram has nothing to draw.");
  }
  return selfContained(clean);
}

/** Size the outermost `<svg>` from its viewBox, and take off what ties it to a page. */
export function selfContained(svg: string): string {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (
    root.nodeName.toLowerCase() !== "svg" ||
    parsed.querySelector("parsererror")
  ) {
    // Not well-formed XML (an HTML-ish SVG): parse as HTML and take the svg out of it.
    const html = new DOMParser().parseFromString(svg, "text/html");
    const element = html.querySelector("svg");
    if (!element)
      throw new PrintFailure("This SVG diagram has nothing to draw.");
    return sized(element);
  }
  return sized(root);
}

function sized(svg: Element): string {
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const box = (svg.getAttribute("viewBox") ?? "")
    .split(/[\s,]+/)
    .map(Number)
    .filter((part) => Number.isFinite(part));
  const [, , boxWidth, boxHeight] = box;
  const width = pixels(svg.getAttribute("width"));
  const height = pixels(svg.getAttribute("height"));
  if (box.length === 4 && boxWidth && boxHeight) {
    const w = width ?? boxWidth;
    const h = height ?? (width ? (width * boxHeight) / boxWidth : boxHeight);
    svg.setAttribute("width", String(Math.round(w)));
    svg.setAttribute("height", String(Math.round(h)));
  } else if (width && height) {
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
  }
  const style = svg.getAttribute("style");
  if (style) {
    const kept = style
      .split(";")
      .filter((rule) => rule.trim() && !/^\s*max-width\s*:/i.test(rule))
      .join(";");
    if (kept) svg.setAttribute("style", kept);
    else svg.removeAttribute("style");
  }
  return new XMLSerializer().serializeToString(svg);
}

/** A length in px, when it is one (`640`, `640px`). A percentage or nothing is not. */
function pixels(value: string | null): number | undefined {
  if (!value) return undefined;
  const match = /^\s*([\d.]+)\s*(px)?\s*$/.exec(value);
  return match ? Number(match[1]) : undefined;
}
