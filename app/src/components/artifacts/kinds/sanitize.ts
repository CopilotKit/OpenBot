import DOMPurify, { type Config } from "dompurify";

/**
 * HTML and SVG a Bot wrote, made safe to draw inside the app.
 *
 * Typed artifacts render in the app's own page, not in the sandbox, so anything that could run,
 * load or submit is removed: scripts, event handlers, `javascript:` addresses, frames, forms,
 * stylesheets and inline styles that could load an address. Links open in a new tab with no
 * referrer. Images keep only https and raster data addresses. One DOMPurify instance with its own
 * hooks, so nothing here changes how the rest of the app sanitises.
 */

let purifier: ReturnType<typeof DOMPurify> | undefined;

/** A CSS `url()` that isn't a reference inside the same SVG, and `@import`. */
const OUTSIDE_URL = /url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi;
const IMPORT = /@import[^;]*;?/gi;

function instance() {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook("uponSanitizeElement", (node, data) => {
    // Mermaid's own stylesheet: kept, with anything that could load an address taken out.
    if (data.tagName === "style" && node.textContent) {
      node.textContent = node.textContent
        .replace(IMPORT, "")
        .replace(OUTSIDE_URL, "none");
    }
  });
  purifier.addHook("uponSanitizeAttribute", (_node, data) => {
    const name = data.attrName;
    if (name === "style") {
      data.attrValue = data.attrValue
        .replace(IMPORT, "")
        .replace(OUTSIDE_URL, "none");
      return;
    }
    if (name === "href" || name === "xlink:href" || name === "src") {
      const value = data.attrValue.trim();
      const local = value.startsWith("#");
      const web = /^https:\/\//i.test(value);
      const raster = /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value);
      if (!local && !web && !raster) data.keepAttr = false;
    }
  });
  purifier.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A" && node.getAttribute("href")) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noreferrer noopener");
    }
  });
  return purifier;
}

const FORBID_TAGS = [
  "script",
  "iframe",
  "frame",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "link",
  "meta",
  "base",
  "foreignObject",
];

/** Static HTML (and inline SVG) for an html block. No styles of its own. */
export function sanitizeHtml(html: string): string {
  const config: Config = {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: [...FORBID_TAGS, "style"],
    FORBID_ATTR: ["style", "class", "id"],
  };
  return instance().sanitize(html, config) as string;
}

/**
 * An SVG document, for a diagram. Keeps an SVG's own `<style>` (Mermaid draws with one) with any
 * address in it removed.
 */
export function sanitizeSvg(svg: string): string {
  const config: Config = {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["style"],
    FORBID_TAGS,
    FORBID_ATTR: ["style"],
  };
  return instance().sanitize(svg, config) as string;
}

/** Mermaid's output: its inline `style` attributes carry its colours, so they stay. */
export function sanitizeMermaidSvg(svg: string): string {
  const config: Config = {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["style"],
    FORBID_TAGS,
  };
  return instance().sanitize(svg, config) as string;
}
