import {
  OpenGenerativeUIActivityRenderer,
  OpenGenerativeUIActivityType,
  OpenGenerativeUIContentSchema,
} from "@copilotkit/react-core/v2";
import {
  isFromSources,
  PAGE_FONT_FILES,
  PAGE_FONT_STYLESHEETS,
  PAGE_LIBRARY_SOURCES,
} from "@openbot/shared/bot-page-sources";
import { type ComponentProps, createContext, useContext, useMemo } from "react";
import { FRAME_FOCUS_SCRIPT } from "@/lib/frame-focus";
import { parseHTMLDocument } from "@/lib/trusted-types";
import {
  cssWithoutOutsideLoads,
  isOwnAddress,
  ownOrigins,
  ownSrcset,
} from "@/lib/web-resources";

/**
 * A PAGE A BOT WROTE LOADS WHAT CLAUDE'S ARTIFACTS LOAD, AND NOTHING ELSE.
 *
 * An interface a Bot generates (`generateSandboxedUi`), and a component published in the Playground,
 * is drawn by CopilotKit in a sandboxed frame (`@jetbrains/websandbox`, `sandbox="allow-scripts"`,
 * `srcdoc`). A picture in it loaded with no click, so a Bot steered by something it read could
 * write one whose address carries what it knows, as in a reply (lib/web-resources.ts says why).
 * Claude's own artifacts load no picture from another host at all: they run under a policy that
 * blocks it and embed pictures as `data:` addresses (code.claude.com/docs/en/artifacts, "Page
 * constraints"). So does this frame, now.
 *
 * THE FRAME'S MARKUP STARTS WITH A POLICY (`framePolicy`). Pictures, video and audio come from this
 * OpenBot's own address, `data:` and `blob:` (`img-src`, `media-src`). Scripts and stylesheets come
 * from the page itself and the CDNs Claude's artifacts load libraries from; fonts from Google Fonts
 * and those CDNs (shared/bot-page-sources.ts, the one list the design guide names to a Bot too). No
 * network call goes anywhere (`connect-src 'none'`): `fetch`, XHR, WebSocket, EventSource and
 * `sendBeacon` all fail, as in Claude's artifacts. Everything else is refused (`default-src 'none'`).
 * The browser refuses what the policy doesn't allow, whether the markup, its CSS or its script asks.
 * Inline scripts and `eval` stay allowed: the sandbox runs the page's code as inline scripts, and
 * neither reaches a host. What a policy doesn't stop goes too: a `<meta http-equiv>` (a refresh goes
 * to another address by itself) and a `<link>` that isn't a stylesheet (a prefetch or a DNS
 * prefetch reaches a host with no request a policy sees).
 *
 * WHILE IT IS BEING WRITTEN. The frame CopilotKit draws the half-written interface in has markup of
 * its own, with no room for a policy, and is filled through `innerHTML`. So until the interface is
 * whole, its markup and CSS are handed over without anything that would load from another host:
 * every address that would load by itself is taken off, as the reply's renderer does
 * (`rehypeHoldWebResources`), and every CSS `url()`, `image-set()` and `@import` from another host;
 * a stylesheet stays only from the CDNs above. Nothing in it can run code that would make a call:
 * no `on…` handler, no `javascript:` link, no frame or plug-in inside it, no `<base>` to move its
 * addresses elsewhere. (`innerHTML` runs no `<script>`.)
 *
 * THEN THE FOCUS RULE (`frame-focus.ts`), before any script of the page: it takes the keyboard only
 * when the person gives it, so it can't take the cursor out of the message box.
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

/** The CDNs a page's scripts and stylesheets may come from: Claude's, unless a test stands in its own. */
export type Libraries = readonly string[];

const LibrariesContext = createContext<Libraries>(PAGE_LIBRARY_SOURCES);

/** Only a test sets it, to stand in a CDN it serves for Claude's. */
export const FrameLibraries = LibrariesContext.Provider;

/**
 * The frame's policy. Pictures and media from this OpenBot, `data:` and `blob:`; scripts and
 * stylesheets from the page and `libraries`; fonts from Google Fonts and `libraries`; no network
 * call; nothing else.
 */
export function framePolicy(
  origins: readonly string[] = ownOrigins(),
  libraries: Libraries = PAGE_LIBRARY_SOURCES,
): string {
  const own = [...new Set(origins), "data:", "blob:"].join(" ");
  const cdns = libraries.join(" ");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${cdns}`,
    `style-src 'unsafe-inline' ${cdns} ${PAGE_FONT_STYLESHEETS.join(" ")}`,
    `font-src data: ${cdns} ${PAGE_FONT_FILES.join(" ")}`,
    `img-src ${own}`,
    `media-src ${own}`,
    "connect-src 'none'",
  ].join("; ");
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
  return doctype(page) + page.documentElement.outerHTML;
}

function doctype(page: Document): string {
  return page.doctype ? "<!doctype html>" : "";
}

/** An element's opening tag, as it is written out. */
function openingTag(element: Element): string {
  const alone = (element.cloneNode(false) as Element).outerHTML;
  return alone.slice(0, alone.lastIndexOf("</"));
}

/**
 * The whole interface's markup as its frame draws it: the policy first in its head, then the focus
 * rule, then the page.
 *
 * THE RULE GOES IN AS TEXT, as the frame's guard does (`withFrameGuard`): a script's text set through
 * the DOM is a string handed to a place that runs code, and Trusted Types refuses it.
 *
 * THE FIRST `<head>` IN IT IS THE HEAD. The sandbox library puts its own script at the first `<head>`
 * it finds in the text, so nothing of the page's may hold one before that: the head has no attributes,
 * a comment ahead of it goes, and an attribute of `<html>` keeps its `<` escaped.
 */
export function framedMarkup(
  html: string,
  origins: readonly string[] = ownOrigins(),
  libraries: Libraries = PAGE_LIBRARY_SOURCES,
): string {
  const page = parseHTMLDocument(html);
  withoutUnpolicedLoads(page);
  for (const attribute of [...page.head.attributes])
    page.head.removeAttribute(attribute.name);
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = framePolicy(origins, libraries);
  page.head.prepend(policy);
  const root = page.documentElement;
  while (root.firstChild && root.firstChild !== page.head)
    root.firstChild.remove();
  // Written out, the page opens with exactly these two; what follows them is its own.
  const tag = openingTag(root);
  const head = `<head>${policy.outerHTML}`;
  const rest = root.outerHTML.slice(tag.length + head.length);
  // A browser may write an attribute's `<` as it is.
  const safeTag = `<${tag.slice(1).replaceAll("<", "&lt;")}`;
  return `${doctype(page)}${safeTag}${head}<script>${FRAME_FOCUS_SCRIPT}</script>${rest}`;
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

/** Elements that draw another document in the frame, with code of its own, or move its addresses. */
const NESTED = "iframe, frame, frameset, object, embed, base";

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
  libraries: Libraries = PAGE_LIBRARY_SOURCES,
): string {
  const page = parseHTMLDocument(html);
  withoutUnpolicedLoads(page);
  for (const element of page.querySelectorAll(NESTED)) element.remove();
  const outside = (value: string) => {
    const trimmed = value.trim();
    return !trimmed.startsWith("#") && !own(trimmed);
  };
  const stylesheets = [...libraries, ...PAGE_FONT_STYLESHEETS];
  for (const element of page.querySelectorAll("*")) {
    const tag = element.localName;
    for (const attribute of [...element.attributes])
      if (attribute.name.startsWith("on"))
        element.removeAttribute(attribute.name);
    for (const name of ["href", "xlink:href", "action", "formaction"]) {
      const value = element.getAttribute(name);
      if (value !== null && /^\s*javascript:/i.test(value))
        element.removeAttribute(name);
    }
    const href = element.getAttribute("href");
    if (
      tag === "link" &&
      href !== null &&
      outside(href) &&
      !isFromSources(href.trim(), stylesheets, location.href)
    )
      element.removeAttribute("href");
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
export function framedContent(
  content: Content,
  libraries: Libraries = PAGE_LIBRARY_SOURCES,
): Content {
  const html = content.html?.length ? content.html.join("") : undefined;
  if (html === undefined) return content;
  if (content.htmlComplete)
    return {
      ...content,
      html: [framedMarkup(html, ownOrigins(), libraries)],
    };
  return {
    ...content,
    html: [previewMarkup(html, (address) => isOwnAddress(address), libraries)],
    css: content.css ? cssWithoutOutsideLoads(content.css) : content.css,
  };
}

/**
 * CopilotKit's frame for an interface, given the content `framedContent` makes of it. The one way
 * OpenBot draws one.
 */
export function SandboxedFrame({ content }: { content: Content }) {
  const libraries = useContext(LibrariesContext);
  const framed = useMemo(
    () => framedContent(content, libraries),
    [content, libraries],
  );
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
