/**
 * How a page artifact is framed (`PageFrame`), apart so the browser test frames a page exactly so.
 */

/** Scripts and nothing else: never `allow-same-origin`, so the page has an opaque origin. */
export const PAGE_FRAME_SANDBOX = "allow-scripts";

/**
 * What the page may use beyond the sandbox: full screen, and nothing else. A page's own Full screen
 * (a dashboard's, a table's) works as it does on any site. Without it the browser refused
 * `requestFullscreen` by policy and the button did nothing, in Chrome, Safari and OpenBot Desktop
 * alike. `*`, not the default, which names the frame's own origin: a sandboxed page has none, and
 * WebKit refused it all the same (measured, Playwright WebKit and Chromium, 2026-12-10). It is what
 * the older `allowfullscreen` attribute means.
 */
export const PAGE_FRAME_ALLOW = "fullscreen *";
