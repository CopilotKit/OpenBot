import DOMPurify, { type Config } from "dompurify";

/**
 * A slide's html block, for its picture in a PowerPoint file (the `html-block` print job), made safe
 * and self-contained. (On a slide drawn whole, the app's own renderer sanitises it.)
 *
 * DOMPurify (cure53, the sanitiser browsers' own Sanitizer API grew out of) removes scripts, event
 * handlers and `javascript:` addresses. On top of that, nothing in an export may load anything:
 * forms, frames, media and links to stylesheets go, an address is kept only when it points inside
 * the document (`#id`) or is an inline raster image (`data:image/...`), and `url()` and `@import`
 * in styles keep only the same. An `<img>` whose source was dropped becomes its alt text.
 */
const FORBID_TAGS = [
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "script",
  "noscript",
  "audio",
  "video",
  "source",
  "track",
  "portal",
  "foreignObject",
];

const FORBID_ATTR = [
  "srcset",
  "action",
  "formaction",
  "ping",
  "background",
  "poster",
  "lowsrc",
  "dynsrc",
];

const ADDRESS_ATTRIBUTES = new Set(["src", "href", "xlink:href"]);
const INLINE_IMAGE =
  /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

function keptAddress(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("#") || INLINE_IMAGE.test(trimmed);
}

/** `url(...)` that points inside the document or at an inline image stays; any other is dropped. */
export function inertCss(css: string): string {
  return css
    .replace(/@import[^;]*;?/gi, "")
    .replace(
      /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
      (whole, _quote, address: string) =>
        keptAddress(address) ? whole : "none",
    )
    .replace(/image-set\([^)]*\)/gi, "none");
}

let purifier: ReturnType<typeof DOMPurify> | undefined;

/** A sanitiser of our own, so these rules never reach the one Mermaid uses inside. */
function ours(): ReturnType<typeof DOMPurify> {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook("uponSanitizeAttribute", (_node, data) => {
    const name = data.attrName.toLowerCase();
    if (ADDRESS_ATTRIBUTES.has(name)) {
      // A link a person can follow in a PDF is not a load; anything else must stay inside.
      const isLink =
        name === "href" &&
        _node.nodeName.toLowerCase() === "a" &&
        /^https?:\/\//i.test(data.attrValue.trim());
      if (!isLink && !keptAddress(data.attrValue)) data.keepAttr = false;
    }
    if (name === "style") data.attrValue = inertCss(data.attrValue);
  });
  purifier.addHook("uponSanitizeElement", (node) => {
    if (node.nodeName.toLowerCase() === "style" && node.textContent) {
      node.textContent = inertCss(node.textContent);
    }
  });
  purifier.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName.toLowerCase() === "img" && !node.getAttribute("src")) {
      const words = node.ownerDocument.createElement("span");
      words.textContent = node.getAttribute("alt") ?? "";
      words.setAttribute("data-print-image-placeholder", "");
      node.replaceWith(words);
    }
  });
  return purifier;
}

const HTML_CONFIG: Config = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  // Keep a leading <style>: parsed as a fragment, it would otherwise be dropped.
  FORCE_BODY: true,
  FORBID_TAGS,
  FORBID_ATTR,
  ALLOW_DATA_ATTR: false,
};

/** Controls, frames and media go with what is inside them: a form's "Send" means nothing on paper. */
const GONE_WITH_CONTENT =
  "form, button, select, textarea, iframe, object, embed, audio, video, script, noscript";

/**
 * A slide's `html` block, safe and self-contained, as nodes to put on the page: DOMPurify builds
 * them, so no string is ever handed to `innerHTML` (biome-plugins/no-markup-sinks.grit).
 */
export function sanitizedHtmlFragment(html: string): DocumentFragment {
  return ours().sanitize(sanitizeHtml(html), {
    ...HTML_CONFIG,
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;
}

/** A slide's `html` block, safe and self-contained. */
export function sanitizeHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  for (const element of parsed.querySelectorAll(GONE_WITH_CONTENT)) {
    element.remove();
  }
  // A leading <style> is parsed into the head; it belongs to the block too.
  const styles = [...parsed.head.querySelectorAll("style")]
    .map((style) => style.outerHTML)
    .join("");
  return ours().sanitize(
    styles + parsed.body.innerHTML,
    HTML_CONFIG,
  ) as unknown as string;
}
