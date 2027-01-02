/**
 * THE WEB APP'S PAGES, opened from the phone. What the phone leaves to OpenBot in a browser (an admin's consoles,
 * billing, a key's secret) opens the web app's own page in the phone's browser, on the OpenBot this phone is signed in
 * to and in the organization the person works in here.
 *
 * On the address people open that OpenBot at, as the server names it (`appUrl` on `deployment`): the phone talks to
 * OpenBot Cloud's address for programs (api.open.bot), which nobody opens in a browser, and people open my.open.bot.
 * A server older than `appUrl`, or one that doesn't know it, leaves the phone's own address, where the web app is
 * served beside the API. The organization goes in the address (`?organization=`, shared/bot-link.ts): the web app
 * works in it when it is one of the person's, as a link from Slack or Linear opens in its own workspace.
 *
 * It imports nothing of the phone's, so it can be tested without one.
 */
import { LINK_ORGANIZATION_PARAM } from "./shared-copy/bot-link";

/** The origin of the server's `appUrl`, or undefined for none or one that isn't a web address. */
export function appOriginOf(appUrl: string | undefined): string | undefined {
  if (!appUrl) return undefined;
  try {
    const url = new URL(appUrl);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/** Where the web app is, for this phone: the server's `appUrl` where it sends one, else the phone's own server. */
export function webAppOrigin(
  appUrl: string | undefined,
  serverUrl: string,
): string {
  return appOriginOf(appUrl) ?? serverUrl.replace(/\/+$/, "");
}

/** The web app's page at `path`, in `organizationId` where one is named. */
export function webAppPage(
  origin: string,
  path: string,
  organizationId?: string,
): string {
  const url = `${origin.replace(/\/+$/, "")}${path}`;
  if (!organizationId) return url;
  const query = new URLSearchParams({
    [LINK_ORGANIZATION_PARAM]: organizationId,
  });
  return `${url}${url.includes("?") ? "&" : "?"}${query.toString()}`;
}
