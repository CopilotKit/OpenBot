/**
 * The Content-Security-Policy an MCP Apps widget is drawn under.
 *
 * The MCP Apps spec (2026-01-26, "Content Security Policy") says a host MUST build the widget's
 * policy from what its resource declares in `_meta.ui.csp`, and MUST NOT let it reach a domain it
 * did not declare. CopilotKit's sandbox proxy, the frame the widget is drawn inside, allows far
 * more than that (`connect-src *`, any image, any frame), and a widget drawn from `srcdoc` takes its
 * proxy's policy with it. So the widget's own page gets a `<meta>` policy of its own, written here,
 * as the first thing in its `<head>`: a document under two policies is held to both, so this one
 * narrows the proxy's to exactly what the widget declared.
 *
 * Declared nothing, a widget gets the spec's default: its own inline scripts and styles, images
 * and media from `data:`, and no network, no frames and no other base address.
 */

/** What a widget's resource declares it needs (`_meta.ui.csp`), as the spec names it. */
export type WidgetCsp = {
  connectDomains?: unknown;
  resourceDomains?: unknown;
  frameDomains?: unknown;
  baseUriDomains?: unknown;
};

/**
 * One CSP host source: an optional scheme, a host (a leading `*.` allowed), an optional port and
 * path. The domains come from the app's server, so anything else (a space, a quote, `;`, `,` or
 * `<`) could end the policy, or the `<meta>` tag, early and is dropped. The same shape CopilotKit's
 * sandbox proxy accepts for the domains it adds to its own policy.
 */
const HOST_SOURCE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::(?:\d+|\*))?(?:\/[\w.~%/!$()*+=:@-]*)?$/i;

/** The declared domains that are host sources, each once, in the order given. */
function sources(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept = value.filter(
    (domain): domain is string =>
      typeof domain === "string" && HOST_SOURCE.test(domain),
  );
  return [...new Set(kept)];
}

/** A directive's sources, or `fallback` when the widget declared none. */
function list(declared: string[], fallback: string): string {
  return declared.length > 0 ? declared.join(" ") : fallback;
}

/** The policy for a widget that declared `csp` (nothing declared is the spec's default). */
export function widgetPolicy(csp?: WidgetCsp | null): string {
  const connect = sources(csp?.connectDomains);
  const resource = sources(csp?.resourceDomains);
  const frame = sources(csp?.frameDomains);
  const base = sources(csp?.baseUriDomains);
  const plus = resource.length > 0 ? ` ${resource.join(" ")}` : "";
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline'${plus}`,
    `style-src 'self' 'unsafe-inline'${plus}`,
    `img-src 'self' data:${plus}`,
    `font-src 'self'${plus}`,
    `media-src 'self' data:${plus}`,
    `connect-src ${list(connect, "'none'")}`,
    `frame-src ${list(frame, "'none'")}`,
    `base-uri ${list(base, "'self'")}`,
  ].join("; ");
}

/** A color as CSS reads it, with nothing that could end the rule or the `<style>` it is in. */
const SAFE_COLOR = /^[a-z0-9#%.,()\s/-]+$/i;

/**
 * The widget's page with its policy as the first thing in its `<head>`, before any of its own
 * markup can load something. A page with no `<head>` gets the policy right after its doctype, or at
 * its very start, where the parser puts it in the `<head>` it makes.
 *
 * `backdrop` is the surface the widget is drawn on. A widget that follows the host into dark mode
 * (`color-scheme: dark`) inside CopilotKit's proxy, which declares no scheme, is given an opaque
 * canvas by the browser (CSS Color Adjust, "the used color scheme of an iframe"): the near-black
 * of the browser's own dark mode, a hole in OpenBot's card. The widget's root takes the card's
 * own color instead, under any background the widget sets itself.
 */
export function withWidgetPolicy(
  html: string,
  csp?: WidgetCsp | null,
  backdrop?: string,
): string {
  const style =
    backdrop && SAFE_COLOR.test(backdrop)
      ? `<style>html{background-color:${backdrop}}</style>`
      : "";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${widgetPolicy(csp)}">${style}`;
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + meta + html.slice(at);
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) {
    const at = doctype[0].length;
    return `${html.slice(0, at)}<head>${meta}</head>${html.slice(at)}`;
  }
  return meta + html;
}
