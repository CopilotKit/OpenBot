/**
 * OPENBOT BY COPILOTKIT'S USAGE PIXEL (Scarf), wherever usage data is on.
 *
 * THE ONLY FILE IN THE APP THAT NAMES SCARF'S HOST OR THE PIXEL'S ID. It is never imported by name:
 * `lib/usage-pixel/index.ts` loads it with a dynamic import, and only once the server has said
 * `usagePixel: true` (wherever usage data is on: OpenBot Cloud, OpenBot Desktop, and an OpenBot a
 * company runs itself unless its admin turned usage data off) and the person's region, Global
 * Privacy Control and, in OpenBot Desktop's window, Desktop's own answer allow it. So an OpenBot with usage data off never loads this file, never runs it,
 * and makes no request to Scarf. tests/usage-pixel-guard.test.ts fails if
 * anything else in the app names the host or the id, or imports this file by name.
 *
 * As Scarf documents its pixel (https://docs.scarf.sh/web-traffic/, read 15 Dec 2026): one image
 * request to `https://static.scarf.sh/a.png?x-pxid=<id>`, cookie-free; Scarf reads the company from
 * the request's address and keeps no address. As open.bot sends it (its `lib/scarf.ts`): from script,
 * with `Page` naming where, a cache-bust, and only the origin as the referrer.
 *
 * ONCE PER LOAD OF THE APP, never per page or message. Scarf asks a single-page site to send again on
 * every change of address, for page views; an app's addresses name conversations and Bots, which never
 * leave this computer, so `Page` is the app's origin alone and the count is loads.
 */

/** Scarf's pixel, as Scarf's docs give it. */
export const SCARF_PIXEL_URL = "https://static.scarf.sh/a.png";

/**
 * The app's own pixel, separate from open.bot's so app use is counted apart from site visits. A
 * pixel's id is public, not a secret: it is in every page that sends it. Made in CopilotKit's Scarf
 * account for the app on 16 Dec 2026.
 */
export const OPENBOT_APP_PIXEL_ID = "deee1e97-ebc9-4171-901b-33a3404521fd";

/**
 * Send this load's one pixel request, for `pixelId` (the app's own unless a test names another).
 * Answers whether one was sent: false when there is no pixel id.
 */
export function sendAppLoad(pixelId: string = OPENBOT_APP_PIXEL_ID): boolean {
  if (!pixelId) return false;
  const url = new URL(SCARF_PIXEL_URL);
  url.searchParams.set("x-pxid", pixelId);
  // Where, without the path: the app's paths name conversations and Bots.
  url.searchParams.set("Page", `${window.location.origin}/`);
  url.searchParams.set("cache-bust", String(Date.now()));
  const image = new Image();
  // As open.bot's: the origin alone, never the page's path.
  image.referrerPolicy = "origin";
  image.alt = "";
  image.src = url.toString();
  return true;
}
