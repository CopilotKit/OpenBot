import DOMPurify, { type Config } from "dompurify";
import {
  cssWithoutOutsideLoads,
  isOwnAddress,
  namesOutsideAddress,
  ownSrcset,
} from "@/lib/web-resources";

/**
 * HTML and SVG a Bot wrote, made safe to draw inside the app.
 *
 * Typed artifacts render in the app's own page, not in the sandbox, so anything that could run,
 * load or submit is removed: scripts, event handlers, `javascript:` addresses, frames, forms,
 * stylesheets and inline styles that could load an address. Links open in a new tab with no
 * referrer. One DOMPurify instance with its own hooks, so nothing here changes how the rest of the
 * app sanitises.
 *
 * NOTHING LOADS FROM ANOTHER HOST BEFORE A CLICK (lib/web-resources.ts). A picture keeps https, a
 * raster `data:` address or this OpenBot's own; one from another host is held. In an html block
 * an `<img>` keeps its place with its address moved to `data-web-image`, and the block draws Show
 * image there (slide-blocks.tsx). In an SVG every address from another host is taken off and
 * counted, and the diagram offers Show images, which draws it again with them (`web`). Everything
 * else that would load by itself goes: a `srcset` candidate, a poster, a `background`, an `<object
 * data>`, and every CSS `url()`, `image-set()` and `@import`, in a `style` attribute, a `<style>` or
 * an SVG paint (`fill="url(…)"`).
 */

let purifier: ReturnType<typeof DOMPurify> | undefined;

export type SanitizeOptions = {
  /**
   * On paper (the export's print page): a web address may be a link a reader follows, but nothing
   * is loaded from one.
   */
  offline?: boolean;
  /** The person pressed Show images: a picture from another host in an SVG is drawn. */
  web?: boolean;
};

/** What one sanitise was asked for, and how many addresses from another host it held. */
let current: {
  offline: boolean;
  web: boolean;
  held: number;
  mode: "html" | "svg";
} = {
  offline: false,
  web: false,
  held: 0,
  mode: "html",
};

function sanitizing<T>(
  options: SanitizeOptions | undefined,
  mode: "html" | "svg",
  run: () => T,
): { value: T; held: number } {
  current = {
    offline: options?.offline ?? false,
    web: options?.web ?? false,
    held: 0,
    mode,
  };
  try {
    const value = run();
    return { value, held: current.held };
  } finally {
    current = { offline: false, web: false, held: 0, mode: "html" };
  }
}

/** Attributes that load the address they hold, whatever element they are on. */
const LOADING = [
  "poster",
  "background",
  "data",
  "lowsrc",
  "dynsrc",
  "codebase",
  "archive",
  "manifest",
  "icon",
];

/** A link is followed on a click; these are the elements an `href` is a link on. */
const LINKS = new Set(["a", "area"]);

/** Text a person reads, never CSS or an address. */
const WORDS = new Set(["alt", "title", "aria-label", "data-web-image"]);

const MAY_LOAD_CSS = /(?:url|image|image-set|cross-fade|src)\s*\(|@import|\\/i;

/** A picture's address this sanitise keeps: a reference, a raster `data:`, https or our own. */
function keepsAddress(name: string, node: Element, value: string): boolean {
  const local = value.startsWith("#");
  const raster = /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value);
  // On paper a web address stays only as a link to follow; a picture from it is not loaded.
  const web =
    /^https:\/\//i.test(value) &&
    (!current.offline ||
      (name === "href" && LINKS.has(node.nodeName.toLowerCase())));
  return local || raster || web;
}

/**
 * A `style` attribute checked again as the browser reads it: its declarations as the browser's own
 * CSS parser keeps them, written out the browser's way (every address quoted, every string closed).
 * If one of those still loads from another host, the attribute becomes that text with it taken out;
 * otherwise it stays as it was, so Mermaid's own styles are not rewritten.
 */
function asDeclared(css: string): string {
  const declared = document.createElement("div").style;
  declared.cssText = css;
  const read = declared.cssText;
  const clean = cssWithoutOutsideLoads(read);
  return clean === read ? css : clean;
}

/** Every block of declarations in a stylesheet, at any depth. */
function* declarationBlocks(
  rules: CSSRuleList,
): Generator<CSSStyleDeclaration> {
  for (const rule of rules) {
    if ("style" in rule) yield (rule as CSSStyleRule).style;
    if ("cssRules" in rule)
      yield* declarationBlocks((rule as CSSGroupingRule).cssRules);
  }
}

function instance() {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook("uponSanitizeElement", (node, data) => {
    // An SVG's own stylesheet (Mermaid draws with one): kept, with anything that could load taken out.
    if (data.tagName === "style" && node.textContent) {
      const clean = cssWithoutOutsideLoads(node.textContent);
      if (clean !== node.textContent) node.textContent = clean;
    }
  });
  purifier.addHook("uponSanitizeAttribute", (node, data) => {
    const name = data.attrName;
    if (name === "href" || name === "xlink:href" || name === "src") {
      if (!keepsAddress(name, node, data.attrValue.trim()))
        data.keepAttr = false;
    }
  });
  purifier.addHook("afterSanitizeAttributes", (node) => {
    const tag = node.nodeName.toLowerCase();
    const outside = (value: string) => {
      const trimmed = value.trim();
      return !trimmed.startsWith("#") && !isOwnAddress(trimmed);
    };
    // A picture in an html block: held in its place, drawn as Show image.
    const src = node.getAttribute("src");
    if (src !== null && outside(src)) {
      if (tag === "img" && current.mode === "html") {
        node.setAttribute("data-web-image", src.trim());
        node.removeAttribute("src");
        node.removeAttribute("srcset");
        current.held += 1;
      } else if (!(current.web && current.mode === "svg")) {
        node.removeAttribute("src");
        current.held += 1;
      }
    }
    for (const name of ["href", "xlink:href"]) {
      const value = node.getAttribute(name);
      if (value === null || LINKS.has(tag) || !outside(value)) continue;
      // SVG's `<image>`, `<use>`, `<feImage>`: drawn only once Show images is pressed.
      if (current.web && current.mode === "svg") continue;
      node.removeAttribute(name);
      current.held += 1;
    }
    for (const name of ["srcset", "imagesrcset"]) {
      const value = node.getAttribute(name);
      if (value === null) continue;
      const kept = ownSrcset(value);
      if (kept === undefined) node.removeAttribute(name);
      else node.setAttribute(name, kept);
    }
    for (const name of LOADING) {
      const value = node.getAttribute(name);
      if (value !== null && outside(value)) node.removeAttribute(name);
    }
    for (const attribute of [...node.attributes]) {
      if (WORDS.has(attribute.name) || !MAY_LOAD_CSS.test(attribute.value))
        continue;
      let clean = cssWithoutOutsideLoads(attribute.value);
      if (attribute.name === "style") clean = asDeclared(clean);
      if (clean !== attribute.value) node.setAttribute(attribute.name, clean);
    }
    if (tag === "a" && node.getAttribute("href")) {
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

/**
 * Static HTML (and inline SVG) for an html block. No styles of its own. A picture from another host
 * is an `<img data-web-image>` with no `src`, for the block to draw as Show image.
 */
export function sanitizeHtml(html: string, options?: SanitizeOptions): string {
  const config: Config = {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: [...FORBID_TAGS, "style"],
    FORBID_ATTR: ["style", "class", "id"],
    ...parsing(),
  };
  return sanitizing(
    options,
    "html",
    () => instance().sanitize(html, config) as string,
  ).value;
}

/** An SVG made safe, and how many addresses from another host it held back. */
export type SanitizedSvg = { svg: string; held: number };

/**
 * The rules a diagram's own stylesheet may keep, at any depth: style rules (and the declarations
 * nested in them), and the conditions around them. Every other rule names something the whole page
 * shares, or reaches past the diagram: a font (`@font-face`), an animation (`@keyframes`), a
 * property, a layer, a counter style, a fallback position, a page, or a scope of its own.
 */
function keptRule(rule: CSSRule): boolean {
  return (
    rule instanceof CSSStyleRule ||
    rule instanceof CSSMediaRule ||
    rule instanceof CSSSupportsRule ||
    // Only where the browser nests CSS.
    (typeof CSSNestedDeclarations !== "undefined" &&
      rule instanceof CSSNestedDeclarations)
  );
}

/** A list of rules with only the kept ones left, inside every condition and style rule too. */
function keepOnly(owner: CSSStyleSheet | CSSGroupingRule): void {
  for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = owner.cssRules[index] as CSSRule;
    if (!keptRule(rule)) owner.deleteRule(index);
    else if ("cssRules" in rule) keepOnly(rule as CSSGroupingRule);
  }
}

/**
 * Each style rule's selector, made to keep its meaning inside `@scope`.
 *
 * In `@scope` a selector without `:scope` is read from the scope's root down, so one that names the
 * `<svg>` itself (Mermaid's `#<diagram id> .node rect`) would match nothing. Wrapped as
 * `:where(:scope):is(S), :where(:scope) :is(S)`, the selector is read as written and what it styles
 * must still be the `<svg>` or inside it. The selector list is the browser's own, set back through
 * the CSSOM, so no selector is split by hand. One the browser refuses to wrap (a pseudo-element can't
 * go in `:is()`) keeps its own selector, still confined, read from the root down.
 */
function rootInclusive(rules: CSSRuleList): void {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const selector = rule.selectorText;
      rule.selectorText = `:where(:scope):is(${selector}), :where(:scope) :is(${selector})`;
    } else if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule)
      rootInclusive(rule.cssRules);
  }
}

/**
 * A diagram's own stylesheet, confined to the diagram.
 *
 * A diagram is drawn in the app's own page, and a `<style>` there styles the whole page: a Bot's
 * rule could hide, relabel or restyle anything around it. So the browser reads the stylesheet, its
 * style rules are written back out as the browser serialises them (so nothing in them can close the
 * block they are put in), and they go inside one `@scope` with no start, which the browser limits
 * to the `<style>`'s parent: the diagram's `<svg>`, where the `<style>` is moved. Anything else in
 * it (`@font-face`, `@keyframes`, `@property`, `@layer`), at any depth, names things the whole page
 * shares, and goes (`keptRule`).
 */
function confined(css: string): string {
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css);
  } catch {
    return "";
  }
  keepOnly(sheet);
  rootInclusive(sheet.cssRules);
  // Checked again as the browser read it: a declaration the text filter could have misread is now
  // written out the browser's way, and one that still loads from another host is taken out.
  for (const block of declarationBlocks(sheet.cssRules)) {
    const read = block.cssText;
    const clean = cssWithoutOutsideLoads(read);
    if (clean !== read) block.cssText = clean;
  }
  // The last pass again over each rule as it is written out, its selector and conditions included. A
  // rule goes whole: taking out a part could take a brace with it and end the `@scope` early.
  const rules = [...sheet.cssRules]
    .map((rule) => rule.cssText)
    .filter((rule) => !namesOutsideAddress(rule));
  return rules.length > 0 ? `@scope {\n${rules.join("\n")}\n}` : "";
}

/**
 * Every `<style>` in a sanitised SVG made its outermost `<svg>`'s first child, with its rules
 * confined to that `<svg>`. One outside any `<svg>` has nothing to style and goes.
 */
function confineStyles(body: Element): string {
  for (const style of [...body.querySelectorAll("style")]) {
    let root: Element | null = null;
    for (let at = style.parentElement; at && at !== body; at = at.parentElement)
      if (at.localName === "svg") root = at;
    const css = confined(style.textContent ?? "");
    if (!root || !css) {
      style.remove();
      continue;
    }
    style.textContent = css;
    root.prepend(style);
  }
  return body.innerHTML;
}

function sanitizedSvg(
  svg: string,
  config: Config,
  options: SanitizeOptions | undefined,
): SanitizedSvg {
  const { value, held } = sanitizing(options, "svg", () =>
    confineStyles(
      instance().sanitize(svg, { ...config, RETURN_DOM: true }) as Element,
    ),
  );
  return { svg: value, held };
}

/**
 * An SVG document, for a diagram. Keeps an SVG's own `<style>` (Mermaid draws with one) with any
 * address in it removed, and its rules confined to the diagram.
 */
export function sanitizeSvgHolding(
  svg: string,
  options?: SanitizeOptions,
): SanitizedSvg {
  return sanitizedSvg(
    svg,
    {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ["style"],
      FORBID_TAGS,
      FORBID_ATTR: ["style"],
      ...parsing(),
    },
    options,
  );
}

export function sanitizeSvg(svg: string, options?: SanitizeOptions): string {
  return sanitizeSvgHolding(svg, options).svg;
}

/** Mermaid's output: its inline `style` attributes carry its colours, so they stay. */
export function sanitizeMermaidSvgHolding(
  svg: string,
  options?: SanitizeOptions,
): SanitizedSvg {
  return sanitizedSvg(
    svg,
    {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ["style"],
      FORBID_TAGS,
      ...parsing(),
    },
    options,
  );
}

export function sanitizeMermaidSvg(svg: string): string {
  return sanitizeMermaidSvgHolding(svg).svg;
}
