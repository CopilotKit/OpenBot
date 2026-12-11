/**
 * An SVG made a file of its own, for an export: the outermost `<svg>` keeps its `viewBox`, gets a
 * `width` and `height` in px, and loses the `max-width` Mermaid puts in its style, so it opens at
 * its drawn size in any viewer. Its styles are inside it already; nothing in it points outside.
 */
export function selfContained(svg: string): string | null {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (
    root.nodeName.toLowerCase() !== "svg" ||
    parsed.querySelector("parsererror")
  ) {
    // Not well-formed XML (an HTML-ish SVG): parse as HTML and take the svg out of it.
    const html = new DOMParser().parseFromString(svg, "text/html");
    const element = html.querySelector("svg");
    return element ? sized(element) : null;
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
