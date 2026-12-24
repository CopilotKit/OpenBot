/**
 * OPENBOT CLOUD'S STAGING COPY SHOWS ITS ICON IN GREY.
 *
 * The staging copy (`my-staging.open.bot`, where every merge to main runs for CopilotKit's own
 * people to try) and OpenBot Cloud itself (`my.open.bot`) looked the same in a tab, in a phone's
 * Home Screen and in an installed app, so people mixed them up. As Chrome Canary, Edge's channels
 * and VS Code Insiders do, the staging copy shows a variant of the same icon: the orb in grey
 * (app/scripts/web-icons.ts writes it from the same master, color taken out).
 *
 * Decided here, when the page loads, by the name the page is opened at: the same build runs on the
 * staging copy, on OpenBot Cloud and on every self-hosted OpenBot, and the server says nothing
 * about which it is. Only that one name is the staging copy, the name OpenBot Desktop knows it by
 * too (desktop/src-tauri/src/connected/cloud.rs). Anywhere else, OpenBot Cloud and a self-hosted
 * OpenBot included, the page keeps the icons `index.html` names.
 */

/** The name people open OpenBot Cloud's staging copy at. */
export const STAGING_HOST = "my-staging.open.bot";

/** Each icon `index.html` names, by its `rel`, and the staging copy's in its place. */
export const STAGING_ICONS = {
  icon: "/favicon-staging.ico",
  "apple-touch-icon": "/apple-touch-icon-staging.png",
  manifest: "/manifest-staging.webmanifest",
} as const;

/** Whether a page at `host` is OpenBot Cloud's staging copy. */
export function isStagingHost(host: string): boolean {
  return host.toLowerCase() === STAGING_HOST;
}

/** On the staging copy, points the page's icons at the grey ones. Anywhere else, changes nothing. */
export function markStagingIcons(
  page: Document = document,
  host: string = window.location.hostname,
): void {
  if (!isStagingHost(host)) return;
  for (const [rel, href] of Object.entries(STAGING_ICONS))
    for (const link of page.head.querySelectorAll<HTMLLinkElement>(
      `link[rel="${rel}"]`,
    ))
      link.setAttribute("href", href);
}
