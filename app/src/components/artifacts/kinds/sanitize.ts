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

/**
 * Set for the length of one sanitise on paper (the export's print page): a web address may be a
 * link a reader follows, but nothing is loaded from one.
 */
let offline = false;

export type SanitizeOptions = { offline?: boolean };

function sanitizing<T>(options: SanitizeOptions | undefined, run: () => T): T {
  offline = options?.offline ?? false;
  try {
    return run();
  } finally {
    offline = false;
  }
}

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
  purifier.addHook("uponSanitizeAttribute", (node, data) => {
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
      // On paper a web address stays only as a link to follow; a picture from it is not loaded.
      const web =
        /^https:\/\//i.test(value) &&
        (!offline || (name === "href" && node.nodeName.toLowerCase() === "a"));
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

/**
 * Parse through the page's `default` Trusted Types policy (lib/trusted-types.ts), never a policy of
 * this instance's own. Left to itself DOMPurify makes one named `dompurify`, and the diagram
 * library's copy of DOMPurify makes the same one, so whichever came second was a refused duplicate
 * (a Trusted Types violation on every page with a diagram and an html block or SVG). `default`
 * cleans the markup with the app's own rules first; the rules here then apply on top.
 */
function parsing(): Pick<
  Config,
  "TRUSTED_TYPES_POLICY" | "RETURN_TRUSTED_TYPE"
> {
  const policy = (
    window as unknown as {
      trustedTypes?: { defaultPolicy: Config["TRUSTED_TYPES_POLICY"] | null };
    }
  ).trustedTypes?.defaultPolicy;
  return policy
    ? { TRUSTED_TYPES_POLICY: policy, RETURN_TRUSTED_TYPE: false }
    : {};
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
export function sanitizeHtml(html: string, options?: SanitizeOptions): string {
  const config: Config = {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: [...FORBID_TAGS, "style"],
    FORBID_ATTR: ["style", "class", "id"],
    ...parsing(),
  };
  return sanitizing(options, () => instance().sanitize(html, config) as string);
}

/**
 * An SVG document, for a diagram. Keeps an SVG's own `<style>` (Mermaid draws with one) with any
 * address in it removed.
 */
export function sanitizeSvg(svg: string, options?: SanitizeOptions): string {
  const config: Config = {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["style"],
    FORBID_TAGS,
    FORBID_ATTR: ["style"],
    ...parsing(),
  };
  return sanitizing(options, () => instance().sanitize(svg, config) as string);
}

/** Mermaid's output: its inline `style` attributes carry its colours, so they stay. */
export function sanitizeMermaidSvg(svg: string): string {
  const config: Config = {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["style"],
    FORBID_TAGS,
    ...parsing(),
  };
  return instance().sanitize(svg, config) as string;
}
