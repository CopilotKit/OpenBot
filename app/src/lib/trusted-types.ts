import createDOMPurify, { type Config } from "dompurify";

/**
 * TRUSTED TYPES: NO STRING REACHES A PLACE THAT RUNS CODE.
 *
 * `index.html` turns Trusted Types on (`require-trusted-types-for 'script'`), so the browser throws
 * when a plain string is handed to a place that turns it into markup or code: `innerHTML`, an
 * iframe's `srcdoc`, `DOMParser`, a script's text or its URL, `eval`. A page that a Bot made can
 * only ever be drawn inside a sandboxed frame, and this is what stops a handler in OpenBot itself
 * from writing a message's data into OpenBot's own page, which is how one assistant's preview was
 * taken over in October 2026.
 *
 * These policies, and only these, may exist (the `trusted-types` list in `index.html`):
 *
 * - `openbot`, held here and never handed out. OpenBot's own code goes through the helpers below,
 *   each of which can only do one safe thing: parse markup into a document that never runs
 *   (`parseHTMLDocument`) and name a script on OpenBot's own address (`scriptURL`).
 * - `default`, for the libraries OpenBot draws with and cannot change. Markup is cleaned by
 *   DOMPurify before it is drawn (KaTeX's formulas, a diagram's SVG and the like keep their
 *   structure; a script or an `on…` handler does not survive). An iframe's `srcdoc` is drawn as
 *   written, but only into a sandboxed frame: the frame checks for itself before anything else in
 *   it runs (`FRAME_GUARD`). Code from a string is refused, and a script URL is allowed only on
 *   OpenBot's own address. Every refusal is logged.
 * - `dompurify`, the one DOMPurify makes for itself inside the diagram library (Mermaid), which has
 *   its own copy.
 * - `lit-html`, Lit's, inside the generative UI's A2UI renderer: it marks Lit's own templates, and a
 *   value bound into one is set as text, never as markup. A library that may not make its policy
 *   throws as it loads, and everything bundled with it goes too.
 *
 * Zod is told not to compile its parsers (`jitless`). It would only find out by trying `new
 * Function("")`, which is refused here, and each refusal is a reported violation. Zod asks the
 * moment a module makes an object schema, so the setting has to be in place before any module that
 * makes one has run (`stopZodCompiling`). AG-UI's older copy of Zod (the `zod/v4` in Zod 3.25) kept
 * its setting to itself and tried once anyway; the build makes it read the shared setting too
 * (`shareZodSettings` in vite.config.ts). A bundle made without that step still sees its one try.
 *
 * FIRST, IN A CHUNK OF ITS OWN. `main.tsx` imports this before anything else, but the build runs a
 * chunk an entry imports before the entry's own code, and this module once sat in the entry with
 * every Zod schema in the shared chunk ahead of it: each page load made a schema before the setting
 * and the policies existed, and the console showed the refusal under a chunk the build happened to
 * name after Mermaid. So the build puts this module and DOMPurify, its only import, in a chunk of
 * their own that imports nothing (`selectOpenBotManualChunk` in vite.config.ts), which the entry
 * imports first. This module must keep importing nothing else; Zod's setting is written where every
 * Zod 4 copy reads it, not through Zod.
 *
 * A browser without Trusted Types (an older WebKit) has none of this and draws everything as before.
 */

/** The policy names `index.html` allows, in its `trusted-types` directive. */
export const TRUSTED_TYPES_POLICY_NAMES = [
  "openbot",
  "default",
  "dompurify",
  "lit-html",
] as const;

/**
 * Whether this is `new Function("")`, a function with nothing in it: Zod's test of whether it may
 * compile parsers, which an older copy of Zod makes even when told not to. Refused like any other
 * code, but not logged. Chromium hands the policy `(function anonymous(\n) {\n\n})`, WebKit
 * words it its own way, so only what is left once the wrapping is taken away is looked at.
 */
export function isEmptyFunction(sink: string, input: string): boolean {
  return (
    sink === "Function" &&
    input.replace(/\bfunction\b|\banonymous\b|[\s(){}]/g, "") === ""
  );
}

/**
 * Zod's `jitless`, set without importing Zod. Since 4.4 every copy of Zod 4 keeps its global settings
 * in one object on `globalThis` (`__zod_globalConfig`), made only if nobody made it first, so the
 * object made here is the one each copy reads (what `z.config({ jitless: true })` would write). Not
 * through `z.config`: importing Zod would put it, and every schema made beside it, ahead of this.
 */
export function stopZodCompiling(
  scope: { __zod_globalConfig?: Record<string, unknown> } = globalThis as {
    __zod_globalConfig?: Record<string, unknown>;
  },
): void {
  scope.__zod_globalConfig ??= {};
  scope.__zod_globalConfig.jitless = true;
}

/** The parts of the Trusted Types API used here, which TypeScript's DOM types don't have yet. */
type TrustedValue = { toString(): string };
type PolicyOptions = {
  createHTML?: (input: string, type: string, sink: string) => string | null;
  createScript?: (input: string, type: string, sink: string) => string | null;
  createScriptURL?: (
    input: string,
    type: string,
    sink: string,
  ) => string | null;
};
type Policy = {
  readonly name: string;
  createHTML(input: string): TrustedValue;
  createScriptURL(input: string): TrustedValue;
};
type PolicyFactory = {
  createPolicy(name: string, options: PolicyOptions): Policy;
  readonly defaultPolicy: Policy | null;
};

function factory(): PolicyFactory | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { trustedTypes?: PolicyFactory }).trustedTypes;
}

/** The policy the browser hands every plain string a guarded place is given. */
const DEFAULT_POLICY = "default";

/** Where the policies are kept between two runs of this module in development (hot reload). */
const KEPT = Symbol.for("openbot.trusted-types");

const sink = (what: string) => `OpenBot's Trusted Types policy refused ${what}`;

/** A script on OpenBot's own address, as a URL; anything else is null. */
function sameOriginScript(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input, document.baseURI);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin === window.location.origin ? url.href : null;
}

/**
 * The first thing in every `srcdoc` frame, before any of the frame's own markup.
 *
 * A frame drawn from `srcdoc` shares the page's origin unless it is sandboxed without
 * `allow-same-origin`, and then it could reach into OpenBot itself. So the frame looks at its own
 * origin first: anything but the opaque "null" means it is not sandboxed, and it stops loading and
 * empties itself before any of its markup is read. (A frame that is sandboxed without scripts never
 * runs this, and never runs anything else either.)
 *
 * A sandboxed frame takes OpenBot's policy with it (a `srcdoc` document keeps its parent's), but not
 * the policies, so a page in it that writes `innerHTML` would throw. The page in it is somebody
 * else's, and the sandbox is what keeps it away from OpenBot, so the frame's own `default` policy
 * lets the page do what it would do anywhere else, and passes this guard on to any frame the page
 * draws in turn.
 */
const FRAME_GUARD =
  "<script>(function(){" +
  "var me=document.currentScript,guard=me.outerHTML;" +
  'if(self.origin!=="null"){window.stop();document.documentElement.replaceChildren();' +
  'throw new Error("OpenBot draws a frame of markup only when it is sandboxed.")}' +
  "me.remove();var tt=self.trustedTypes;if(!tt||tt.defaultPolicy)return;" +
  "function guarded(s){var m=/^\\s*<!doctype[^>]*>/i.exec(s);" +
  "return m?m[0]+guard+s.slice(m[0].length):guard+s}" +
  'tt.createPolicy("default",{' +
  'createHTML:function(s,t,sink){return sink==="HTMLIFrameElement srcdoc"?guarded(s):s},' +
  "createScript:function(s){return s},createScriptURL:function(s){return s}})" +
  "})()</script>";

/** `html` with the frame guard put first, after its doctype if it has one. */
export function withFrameGuard(html: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype
    ? doctype[0] + FRAME_GUARD + html.slice(doctype[0].length)
    : FRAME_GUARD + html;
}

/**
 * How the libraries' markup is cleaned. DOMPurify's own defaults, plus what the libraries OpenBot
 * draws with put in on purpose: KaTeX's MathML keeps the TeX it was drawn from (`semantics`,
 * `annotation`), and a Mermaid diagram keeps the labels it draws as HTML inside its SVG, as Mermaid's
 * own DOMPurify settings allow (`foreignObject`, which HTML itself makes a place for HTML in SVG,
 * and `dominant-baseline`). What is inside is cleaned like any other markup. A leading `<style>`
 * stays where it was rather than moving to a head that isn't returned (`FORCE_BODY`).
 */
const SANITIZE: Config = {
  ADD_TAGS: ["semantics", "annotation", "foreignobject"],
  ADD_ATTR: ["dominant-baseline"],
  HTML_INTEGRATION_POINTS: { "annotation-xml": true, foreignobject: true },
  FORCE_BODY: true,
};

type Installed = {
  policy: Policy | null;
};

function install(): Installed {
  const trustedTypes = factory();
  if (!trustedTypes) return { policy: null };

  // The app's Zod and CopilotKit's newer copy share this setting (Zod keeps it on `globalThis`).
  stopZodCompiling();

  const kept = (window as unknown as Record<symbol, Installed | undefined>)[
    KEPT
  ];
  if (kept) return kept;

  const policy = trustedTypes.createPolicy("openbot", {
    // Only `parseHTMLDocument` and DOMPurify's own parsing reach this: markup parsed into a
    // document that never runs or draws. Nothing here hands a TrustedHTML back to the app.
    createHTML: (input) => input,
    createScriptURL: (input) => sameOriginScript(input),
  });

  const purify = createDOMPurify(window);
  purify.setConfig({
    ...SANITIZE,
    RETURN_TRUSTED_TYPE: false,
    // Parses with `openbot`, never through `default` (which would call DOMPurify again).
    TRUSTED_TYPES_POLICY: policy as unknown as NonNullable<
      Config["TRUSTED_TYPES_POLICY"]
    >,
  });

  trustedTypes.createPolicy(DEFAULT_POLICY, {
    createHTML(input, _type, where) {
      if (where === "HTMLIFrameElement srcdoc") return withFrameGuard(input);
      // No `<`, no element: text, an entity, a stylesheet's rules for a `<style>`.
      if (!input.includes("<")) return input;
      const clean = purify.sanitize(input) as string;
      // What was taken out, by name only (never the markup, which can be somebody's words).
      // `<remove>` is DOMPurify's own marker for FORCE_BODY.
      const removed = purify.removed
        .map((entry) =>
          "element" in entry
            ? `<${entry.element.nodeName.toLowerCase()}>`
            : `${entry.attribute?.name ?? "?"}=`,
        )
        .filter((name) => name !== "<remove>");
      if (removed.length > 0)
        console.warn(`${sink("part of the markup")} for ${where}:`, removed);
      return clean;
    },
    createScript(input, _type, where) {
      if (!isEmptyFunction(where, input))
        console.error(`${sink("code from a string")} for ${where}.`);
      return null;
    },
    createScriptURL(input, _type, where) {
      const allowed = sameOriginScript(input);
      if (allowed === null)
        console.error(
          `${sink("a script that is not on OpenBot's own address")} for ${where}.`,
        );
      return allowed;
    },
  });

  const installed = { policy };
  if (import.meta.env?.DEV)
    (window as unknown as Record<symbol, Installed>)[KEPT] = installed;
  return installed;
}

const { policy } = install();

/**
 * Markup parsed into a document that never runs: its scripts don't run and its images don't load.
 * For reading markup (a page's heading, the script a build names), never for drawing it.
 */
export function parseHTMLDocument(html: string): Document {
  const markup = policy ? (policy.createHTML(html) as unknown as string) : html;
  return new DOMParser().parseFromString(markup, "text/html");
}

/** A script on OpenBot's own address, for a sink that takes a script URL. Throws for any other. */
export function scriptURL(url: string): string {
  if (!policy) return url;
  const trusted = sameOriginScript(url);
  if (trusted === null) throw new TypeError(sink(`the script ${url}`));
  return policy.createScriptURL(trusted) as unknown as string;
}
