import {
  OpenGenerativeUIActivityRenderer,
  OpenGenerativeUIActivityType,
  OpenGenerativeUIContentSchema,
} from "@copilotkit/react-core/v2";
import { type ComponentProps, useMemo } from "react";
import { parseHTMLDocument } from "@/lib/trusted-types";
import {
  cssWithoutOutsideLoads,
  isOwnAddress,
  ownOrigins,
  ownSrcset,
} from "@/lib/web-resources";

/**
 * NOTHING A BOT WROTE LOADS A PICTURE FROM ANOTHER HOST IN ITS FRAME.
 *
 * An interface a Bot generates (`generateSandboxedUi`), and a component published in the Playground,
 * is drawn by CopilotKit in a sandboxed frame (`@jetbrains/websandbox`, `sandbox="allow-scripts"`,
 * `srcdoc`). A picture in it loaded with no click, so a Bot steered by something it read could
 * write one whose address carries what it knows, as in a reply (lib/web-resources.ts says why).
 * Claude's own artifacts load no picture from another host at all: they run under a policy that
 * blocks it and embed pictures as `data:` addresses (code.claude.com/docs/en/artifacts, "Page
 * constraints"). So does this frame, now.
 *
 * THE FRAME'S MARKUP STARTS WITH A POLICY ON PICTURES AND MEDIA ONLY (`framePolicy`): `img-src` and
 * `media-src` allow this OpenBot's own address, `data:` and `blob:`. A picture or a video from
 * another host is refused by the browser, whether the markup, its CSS or its script asks for it.
 * Scripts and stylesheets are untouched, so the CDN libraries the design guide offers still load
 * (shared/html-design-guide.ts). What a policy doesn't stop goes too: a `<meta http-equiv>` (a
 * refresh goes to another address by itself) and a `<link>` that isn't a stylesheet (a prefetch or
 * a DNS prefetch reaches a host with no request a policy sees).
 *
 * WHILE IT IS BEING WRITTEN. The frame CopilotKit draws the half-written interface in has markup of
 * its own, with no room for a policy, and is filled through `innerHTML`. So until the interface is
 * whole, its markup and CSS are handed over without anything that would load from another host:
 * every address that would load by itself is taken off, as the reply's renderer does
 * (`rehypeHoldWebResources`), and every CSS `url()`, `image-set()` and `@import` from another host.
 *
 * NO SHOW IMAGE HERE. A button inside the frame would be the Bot's own page: its script can press
 * it, or call whatever the button calls, so it can't stand for the person's click. Claude's frames
 * offer none either.
 *
 * Every drawing of an interface goes through `SandboxedFrame`: the transcript and the canvas, by the
 * activity renderer the provider registers (`SANDBOXED_FRAME_RENDERERS`, which comes before the
 * SDK's own), and the Playground's preview, its gallery tile and a published component's card,
 * directly. app/tests/sandboxed-frame-only.test.ts fails a file that draws CopilotKit's renderer
 * itself.
 */

type Content = ComponentProps<
  typeof OpenGenerativeUIActivityRenderer
>["content"];

/** The frame's policy: pictures and media from this OpenBot, `data:` and `blob:` only. */
export function framePolicy(origins: readonly string[] = ownOrigins()): string {
  const sources = [...new Set(origins), "data:", "blob:"].join(" ");
  return `img-src ${sources}; media-src ${sources}`;
}

/** Whether a `<link>` is a stylesheet: the one kind kept, as a CDN's stylesheet may be. */
function isStylesheet(link: Element): boolean {
  return (link.getAttribute("rel") ?? "")
    .toLowerCase()
    .split(/\s+/)
    .includes("stylesheet");
}

/** Takes out of a parsed page what a policy doesn't stop. */
function withoutUnpolicedLoads(page: Document): void {
  for (const element of page.querySelectorAll("meta[http-equiv]"))
    element.remove();
  for (const link of page.querySelectorAll("link"))
    if (!isStylesheet(link)) link.remove();
}

/** A page's markup as written out again: its doctype kept, so a page without one stays in quirks mode. */
function serialize(page: Document): string {
  return (
    (page.doctype ? "<!doctype html>" : "") + page.documentElement.outerHTML
  );
}

/**
 * The whole interface's markup as its frame draws it: the policy first in its head. The head is
 * written with no attributes, since the sandbox library finds where to put its own script by the
 * text `<head>`.
 */
export function framedMarkup(
  html: string,
  origins: readonly string[] = ownOrigins(),
): string {
  const page = parseHTMLDocument(html);
  withoutUnpolicedLoads(page);
  for (const attribute of [...page.head.attributes])
    page.head.removeAttribute(attribute.name);
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = framePolicy(origins);
  page.head.prepend(policy);
  return serialize(page);
}

/** Attributes that load the address they hold, whatever element they are on. */
const LOADING = [
  "src",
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

/** The elements an `href` is a link a person follows on; anywhere else (SVG's `<image>`) it loads. */
const LINKS = new Set(["a", "area", "link"]);

/** Text a person reads, never CSS or an address. */
const WORDS = new Set(["alt", "title", "aria-label", "value", "placeholder"]);

const MAY_LOAD_CSS = /(?:url|image|image-set|cross-fade|src)\s*\(|@import|\\/i;

/**
 * Half an interface's markup, as the frame drawing it while it is written gets it: nothing in it
 * loads from another host. Parsed as a page, so a tag cut off at the end is dropped, not drawn.
 */
export function previewMarkup(
  html: string,
  own: (address: string) => boolean = (address) => isOwnAddress(address),
): string {
  const page = parseHTMLDocument(html);
  withoutUnpolicedLoads(page);
  const outside = (value: string) => {
    const trimmed = value.trim();
    return !trimmed.startsWith("#") && !own(trimmed);
  };
  for (const element of page.querySelectorAll("*")) {
    const tag = element.localName;
    for (const name of LOADING) {
      const value = element.getAttribute(name);
      if (value !== null && outside(value)) element.removeAttribute(name);
    }
    for (const name of ["srcset", "imagesrcset"]) {
      const value = element.getAttribute(name);
      if (value === null) continue;
      const kept = ownSrcset(value, own);
      if (kept === undefined) element.removeAttribute(name);
      else element.setAttribute(name, kept);
    }
    if (!LINKS.has(tag))
      for (const name of ["href", "xlink:href"]) {
        const value = element.getAttribute(name);
        if (value !== null && outside(value)) element.removeAttribute(name);
      }
    for (const attribute of [...element.attributes]) {
      if (WORDS.has(attribute.name) || !MAY_LOAD_CSS.test(attribute.value))
        continue;
      const clean = cssWithoutOutsideLoads(attribute.value, own);
      if (clean !== attribute.value)
        element.setAttribute(attribute.name, clean);
    }
    if (tag === "style" && element.textContent) {
      const clean = cssWithoutOutsideLoads(element.textContent, own);
      if (clean !== element.textContent) element.textContent = clean;
    }
  }
  return serialize(page);
}

/**
 * An interface's content as its frame is given it: whole, with the policy at the top of its markup;
 * while it is written, its markup and CSS without anything from another host.
 */
export function framedContent(content: Content): Content {
  const html = content.html?.length ? content.html.join("") : undefined;
  if (html === undefined) return content;
  if (content.htmlComplete) return { ...content, html: [framedMarkup(html)] };
  return {
    ...content,
    html: [previewMarkup(html)],
    css: content.css ? cssWithoutOutsideLoads(content.css) : content.css,
  };
}

/**
 * CopilotKit's frame for an interface, given the content `framedContent` makes of it. The one way
 * OpenBot draws one.
 */
export function SandboxedFrame({ content }: { content: Content }) {
  const framed = useMemo(() => framedContent(content), [content]);
  return (
    <OpenGenerativeUIActivityRenderer
      activityType={OpenGenerativeUIActivityType}
      agent={null}
      content={framed}
      message={null}
    />
  );
}

/**
 * The activity renderer for a generated interface, registered on the provider. CopilotKit looks
 * through the app's renderers before its own, so this one draws every `open-generative-ui`
 * activity, in the transcript and in the canvas alike. A constant, as the provider asks.
 */
export const SANDBOXED_FRAME_RENDERERS = [
  {
    activityType: OpenGenerativeUIActivityType,
    content: OpenGenerativeUIContentSchema,
    render: SandboxedFrame,
  },
];
