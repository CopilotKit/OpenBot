/**
 * WHERE A PAGE A BOT BUILT MAY LOAD FROM, AS CLAUDE'S ARTIFACTS MAY.
 *
 * An interface a Bot writes as HTML (Open Generative UI, a component published in the Playground)
 * runs in a sandboxed frame. Claude's artifacts run under a policy that lets a page load scripts
 * from six public CDNs and fonts from Google Fonts, and from no other host: no picture, no `fetch`,
 * no XHR, no WebSocket (code.claude.com/docs/en/artifacts, "Page constraints", and
 * code.claude.com/docs/en/network-config, "Third-party hosts for artifact fonts and libraries",
 * both read 16 Dec 2026). A Bot's page here keeps to the same hosts. jsDelivr is allowed under
 * `/npm/` only, as Claude allows "selected paths on jsDelivr such as `/npm/`": its `/gh/` serves
 * any file from any GitHub repository.
 *
 * One list, read twice: the frame's policy (app/src/lib/copilot/sandboxed-frame.tsx) and what a
 * Bot is told it may load (html-design-guide.ts). app/tests/bot-page-sources.test.ts holds both to
 * it, so what a Bot is told and what its page may do can't drift apart.
 */

/** Scripts and stylesheets: the six CDNs Claude's artifacts load libraries from. */
export const PAGE_LIBRARY_SOURCES = [
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net/npm/",
  "https://cdn.tailwindcss.com",
  "https://code.jquery.com",
  "https://unpkg.com",
  "https://cdn.plot.ly",
] as const;

/** Google Fonts: its stylesheets, and the font files they name. */
export const PAGE_FONT_STYLESHEETS = ["https://fonts.googleapis.com"] as const;
export const PAGE_FONT_FILES = ["https://fonts.gstatic.com"] as const;

/** A source as a person reads it: no scheme, no trailing slash. */
export function sourceName(source: string): string {
  return source.replace(/^https:\/\//, "").replace(/\/$/, "");
}

/**
 * Whether `address` is from one of `sources`, as a Content Security Policy reads a source: an
 * origin matches any path on it, a source ending in `/` matches the paths under it.
 */
export function isFromSources(
  address: string,
  sources: readonly string[],
  base?: string,
): boolean {
  let url: URL;
  try {
    url = new URL(address, base);
  } catch {
    return false;
  }
  return sources.some((source) =>
    source.endsWith("/")
      ? url.href.startsWith(source)
      : url.origin === new URL(source).origin,
  );
}
